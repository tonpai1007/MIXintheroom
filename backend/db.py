"""SQLite-backed library and job store.

Replaces the per-track JSON metadata files with a real, indexed database so the
library can be queried and sorted by BPM/key without scanning files. Audio and
the raw analysis cache stay on disk; only the index lives here.
"""
import json
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "library" / "dj.db"

_init_lock = threading.Lock()
_initialized = False

_SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
  id TEXT PRIMARY KEY,
  title TEXT DEFAULT '',
  uploader TEXT DEFAULT '',
  artist TEXT DEFAULT '',
  album TEXT DEFAULT '',
  year TEXT DEFAULT '',
  mbid TEXT DEFAULT '',
  duration REAL DEFAULT 0,
  file TEXT DEFAULT '',
  bpm REAL,
  key TEXT DEFAULT '',
  camelot TEXT DEFAULT '',
  analyzed_version INTEGER DEFAULT 0,
  source_url TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  track_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  result TEXT,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tracks_bpm ON tracks(bpm);
CREATE INDEX IF NOT EXISTS idx_tracks_camelot ON tracks(camelot);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_track ON jobs(track_id, kind, status);
CREATE TABLE IF NOT EXISTS session (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transitions (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  style TEXT NOT NULL DEFAULT 'auto',
  bars INTEGER NOT NULL DEFAULT 8,
  cue_out REAL,
  cue_in REAL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id)
);
"""

_SORTS = {
    "title": "lower(title) ASC",
    "bpm": "(bpm IS NULL) ASC, bpm ASC",
    "key": "(camelot IS NULL OR camelot = '') ASC, CAST(camelot AS INTEGER) ASC, camelot ASC",
    "recent": "created_at DESC",
    "duration": "duration DESC",
}

_META_COLS = {"title", "uploader", "artist", "album", "year", "mbid", "duration", "file"}


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


@contextmanager
def connect():
    init()
    conn = _connect()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init() -> None:
    global _initialized
    if _initialized:
        return
    with _init_lock:
        if _initialized:
            return
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        conn = _connect()
        try:
            migrated = conn.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='tracks'"
            ).fetchone()[0] == 0
            conn.executescript(_SCHEMA)
            _ensure_columns(conn)
            conn.commit()
        finally:
            conn.close()
        _initialized = True
    # One-time migration from the old JSON sidecars; never re-run on live databases.
    if migrated:
        _migrate()


def _ensure_columns(conn: sqlite3.Connection) -> None:
    """Add columns introduced after a database was first created."""
    existing = {row[1] for row in conn.execute("PRAGMA table_info(tracks)")}
    if "source_url" not in existing:
        conn.execute("ALTER TABLE tracks ADD COLUMN source_url TEXT DEFAULT ''")


def _as_track(row: sqlite3.Row) -> dict:
    track = dict(row)
    file_name = track.get("file") or ""
    path = DB_PATH.parent / file_name if file_name else None
    track["size"] = path.stat().st_size if (path and path.is_file()) else 0
    return track


def upsert_track(track: dict) -> None:
    with connect() as conn:
        conn.execute(
            """INSERT INTO tracks
                 (id, title, uploader, artist, album, year, mbid, duration, file, source_url)
               VALUES (?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 title = excluded.title,
                 uploader = excluded.uploader,
                 duration = excluded.duration,
                 file = excluded.file,
                 source_url = COALESCE(NULLIF(excluded.source_url, ''), tracks.source_url),
                 artist = COALESCE(NULLIF(excluded.artist, ''), tracks.artist),
                 album = COALESCE(NULLIF(excluded.album, ''), tracks.album),
                 year = COALESCE(NULLIF(excluded.year, ''), tracks.year),
                 mbid = COALESCE(NULLIF(excluded.mbid, ''), tracks.mbid),
                 updated_at = datetime('now')""",
            (
                track["id"], track.get("title", ""), track.get("uploader", ""),
                track.get("artist", ""), track.get("album", ""), track.get("year", ""),
                track.get("mbid", ""), float(track.get("duration") or 0),
                track.get("file", ""), track.get("source_url", ""),
            ),
        )


def find_by_source_url(url: str) -> dict | None:
    if not url:
        return None
    with connect() as conn:
        row = conn.execute(
            "SELECT * FROM tracks WHERE source_url = ? ORDER BY created_at LIMIT 1", (url,)
        ).fetchone()
    return _as_track(row) if row else None


def find_missing_by_title(title: str) -> dict | None:
    """A metadata-only track (audio file gone) with this exact title, if any."""
    if not title:
        return None
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM tracks WHERE lower(title) = lower(?) ORDER BY created_at LIMIT 5",
            (title,),
        ).fetchall()
    for row in rows:
        track = _as_track(row)
        if not track["size"]:
            return track
    return None


def get_track(track_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM tracks WHERE id=?", (track_id,)).fetchone()
    return _as_track(row) if row else None


def count_tracks() -> int:
    with connect() as conn:
        return conn.execute("SELECT COUNT(*) FROM tracks").fetchone()[0]


def list_tracks(q: str | None = None, sort: str = "title", limit: int = 500) -> list[dict]:
    order = _SORTS.get(sort, _SORTS["title"])
    where, params = "", []
    if q:
        where = "WHERE lower(title) LIKE ? OR lower(uploader) LIKE ? OR lower(artist) LIKE ?"
        like = f"%{q.lower()}%"
        params = [like, like, like]
    with connect() as conn:
        rows = conn.execute(
            f"SELECT * FROM tracks {where} ORDER BY {order} LIMIT ?", (*params, limit)
        ).fetchall()
    return [_as_track(r) for r in rows]


def update_meta(track_id: str, **fields) -> dict | None:
    sets = [(k, v) for k, v in fields.items() if k in _META_COLS]
    if not sets:
        return get_track(track_id)
    sql = "UPDATE tracks SET " + ", ".join(f"{k}=?" for k, _ in sets)
    sql += ", updated_at=datetime('now') WHERE id=?"
    with connect() as conn:
        conn.execute(sql, (*(v for _, v in sets), track_id))
    return get_track(track_id)


def set_analysis(track_id: str, bpm, key: str, camelot: str | None, version: int) -> None:
    with connect() as conn:
        conn.execute(
            """UPDATE tracks SET bpm=?, key=?, camelot=?, analyzed_version=?,
                               updated_at=datetime('now')
               WHERE id=?""",
            (bpm, key or "", camelot or "", version or 0, track_id),
        )


def delete_track(track_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM tracks WHERE id=?", (track_id,))
        conn.execute("DELETE FROM jobs WHERE track_id=?", (track_id,))
        conn.execute(
            "DELETE FROM transitions WHERE from_id=? OR to_id=?",
            (track_id, track_id),
        )


def get_transition(from_id: str, to_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute(
            "SELECT * FROM transitions WHERE from_id=? AND to_id=?",
            (from_id, to_id),
        ).fetchone()
    return dict(row) if row else None


def upsert_transition(
    from_id: str,
    to_id: str,
    style: str = "auto",
    bars: int = 8,
    cue_out: float | None = None,
    cue_in: float | None = None,
) -> dict:
    with connect() as conn:
        conn.execute(
            """INSERT INTO transitions
                 (from_id, to_id, style, bars, cue_out, cue_in, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(from_id, to_id) DO UPDATE SET
                 style = excluded.style,
                 bars = excluded.bars,
                 cue_out = excluded.cue_out,
                 cue_in = excluded.cue_in,
                 updated_at = datetime('now')""",
            (from_id, to_id, style, int(bars), cue_out, cue_in),
        )
    return get_transition(from_id, to_id)


def list_transitions() -> list[dict]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM transitions ORDER BY updated_at DESC, from_id ASC, to_id ASC"
        ).fetchall()
    return [dict(r) for r in rows]


def delete_transition(from_id: str, to_id: str) -> bool:
    with connect() as conn:
        cur = conn.execute(
            "DELETE FROM transitions WHERE from_id=? AND to_id=?",
            (from_id, to_id),
        )
    return cur.rowcount > 0


def get_session() -> dict:
    """Browser session state mirrored here so a lost profile isn't fatal."""
    with connect() as conn:
        rows = conn.execute("SELECT key, value FROM session").fetchall()
    state = {}
    for row in rows:
        try:
            state[row["key"]] = json.loads(row["value"])
        except (ValueError, TypeError):
            continue
    return state


def save_session(state: dict) -> dict:
    """Replace the mirrored session with the client's full state."""
    with connect() as conn:
        conn.execute("DELETE FROM session")
        conn.executemany(
            "INSERT INTO session (key, value) VALUES (?, ?)",
            [(str(key), json.dumps(value)) for key, value in state.items()],
        )
    return get_session()


def write_source_manifest(path: Path | None = None) -> Path:
    """Write a reviewable id/title/source-url list for recovering lost audio."""
    target = path or (DB_PATH.parent / "sources.tsv")
    with connect() as conn:
        rows = conn.execute(
            "SELECT id, title, source_url FROM tracks ORDER BY created_at, id"
        ).fetchall()
    def cell(value):
        return " ".join(str(value or "").split())
    lines = ["# id\ttitle\tsource_url"]
    lines += [f"{cell(r['id'])}\t{cell(r['title'])}\t{cell(r['source_url'])}" for r in rows]
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    tmp.replace(target)
    return target


# --- jobs -------------------------------------------------------------------

def _job(row: sqlite3.Row) -> dict:
    job = dict(row)
    if job.get("result"):
        try:
            job["result"] = json.loads(job["result"])
        except json.JSONDecodeError:
            pass
    return job


def create_job(job_id: str, track_id: str, kind: str) -> dict:
    with connect() as conn:
        conn.execute(
            "INSERT INTO jobs (id, track_id, kind, status) VALUES (?,?,?, 'queued')",
            (job_id, track_id, kind),
        )
    return get_job(job_id)


def get_job(job_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    return _job(row) if row else None


def find_active_job(track_id: str, kind: str) -> dict | None:
    with connect() as conn:
        row = conn.execute(
            """SELECT * FROM jobs
               WHERE track_id=? AND kind=? AND status IN ('queued','running')
               ORDER BY created_at LIMIT 1""",
            (track_id, kind),
        ).fetchone()
    return _job(row) if row else None


def claim_next_job() -> dict | None:
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT * FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1"
        ).fetchone()
        if row is None:
            conn.rollback()
            return None
        conn.execute(
            "UPDATE jobs SET status='running', updated_at=datetime('now') WHERE id=?",
            (row["id"],),
        )
        conn.commit()
        job = dict(row)
        job["status"] = "running"
        return job
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def finish_job(job_id: str, status: str, result=None, error: str | None = None) -> None:
    with connect() as conn:
        conn.execute(
            """UPDATE jobs SET status=?, result=?, error=?, updated_at=datetime('now')
               WHERE id=?""",
            (
                status,
                json.dumps(result) if result is not None else None,
                error,
                job_id,
            ),
        )


def requeue_stale_jobs() -> None:
    """On worker start, treat previously running jobs as queued again."""
    with connect() as conn:
        conn.execute(
            "UPDATE jobs SET status='queued', updated_at=datetime('now') WHERE status='running'"
        )


# --- one-time migration from the old JSON sidecars --------------------------

def _migrate() -> None:
    lib = DB_PATH.parent
    for wav in sorted(lib.glob("*.wav")):
        track_id = wav.stem
        meta = {}
        info_path = lib / f"{track_id}.info.json"
        meta_path = lib / f"{track_id}.meta.json"
        meta = {}
        for candidate in (info_path, meta_path):
            if candidate.exists():
                try:
                    meta = json.loads(candidate.read_text(encoding="utf-8"))
                except (json.JSONDecodeError, OSError):
                    meta = {}
                break
        upsert_track({
            "id": track_id,
            "title": meta.get("title", "Unknown"),
            "uploader": meta.get("uploader", ""),
            "artist": meta.get("artist", ""),
            "album": meta.get("album", ""),
            "year": meta.get("year", ""),
            "mbid": meta.get("mbid", ""),
            "duration": float(meta.get("duration") or 0),
            "file": wav.name,
        })

        analysis_path = lib / f"{track_id}.analysis.json"
        if not analysis_path.exists():
            continue
        try:
            analysis = json.loads(analysis_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            continue
        key = analysis.get("key", "")
        camelot = None
        try:
            import harmonic
            camelot = harmonic.to_camelot(key)
        except Exception:
            camelot = None
        set_analysis(track_id, analysis.get("bpm"), key, camelot, analysis.get("version", 0))
