"""Track library: download from YouTube via yt-dlp and manage local files.

Track metadata is indexed in SQLite (see db.py); the wav files and the raw
analysis cache stay on disk.
"""
import json
import re
import subprocess
import sys
import uuid
from pathlib import Path

import imageio_ffmpeg

import db

LIBRARY = Path(__file__).resolve().parent.parent / "library"
LIBRARY.mkdir(parents=True, exist_ok=True)

# Bundled ffmpeg binary (imageio-ffmpeg ships ffmpeg only, no ffprobe).
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


class DownloadError(Exception):
    pass


def search_youtube(query: str, limit: int = 5) -> list[dict]:
    """Search YouTube via yt-dlp flat playlist dump and return candidate videos."""
    cleaned = (query or "").strip()
    if not cleaned:
        raise DownloadError("Search query cannot be empty")
    n = max(1, min(10, int(limit)))
    cmd = [
        sys.executable, "-m", "yt_dlp",
        "--dump-json", "--flat-playlist", "--no-warnings",
        f"ytsearch{n}:{cleaned}",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=20)
    except subprocess.TimeoutExpired as e:
        raise DownloadError("YouTube search timed out") from e
    except OSError as e:
        raise DownloadError(f"Failed to run yt-dlp: {e}") from e

    if proc.returncode != 0:
        raise DownloadError(proc.stderr.strip()[-500:] or "yt-dlp search failed")

    results: list[dict] = []
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            continue
        vid = item.get("id")
        if not vid:
            continue
        raw_dur = item.get("duration")
        duration = float(raw_dur) if isinstance(raw_dur, (int, float)) else None
        results.append({
            "id": str(vid),
            "title": item.get("title") or "Unknown",
            "uploader": item.get("uploader") or item.get("channel") or "",
            "duration": duration,
            "url": f"https://www.youtube.com/watch?v={vid}",
        })
    return results


def download(url: str, track_id: str | None = None) -> dict:
    """Download best audio from `url`, convert to mono wav, return metadata.

    Pass an existing `track_id` to re-download a track whose audio file was lost,
    keeping its id (and therefore its cues, analysis and deck assignments).
    """
    if not re.match(r"^https?://", url):
        raise DownloadError("URL must start with http(s)://")

    track_id = track_id or uuid.uuid4().hex[:12]
    out_template = str(LIBRARY / f"{track_id}.%(ext)s")
    wav_path = LIBRARY / f"{track_id}.wav"

    # Step 1: download best audio and write metadata json (no postprocessing).
    cmd = [
        "python", "-m", "yt_dlp",
        "--no-update", "--no-playlist",
        "-f", "bestaudio/best",
        "--write-info-json",
        "--js-runtimes", "node",
        "-o", out_template,
        url,
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    except subprocess.TimeoutExpired as e:
        raise DownloadError("Download timed out") from e

    if proc.returncode != 0:
        raise DownloadError(proc.stderr.strip()[-500:] or "yt-dlp failed")

    # Find the downloaded media file (any ext) for this id.
    media = next((f for f in LIBRARY.glob(f"{track_id}.*")
                  if f.suffix not in (".json", ".part")), None)
    if media is None:
        raise DownloadError("Download produced no file")

    # Read metadata from the info json.
    info_path = LIBRARY / f"{track_id}.info.json"
    meta = {}
    if info_path.exists():
        try:
            meta = json.loads(info_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            meta = {}
        info_path.unlink(missing_ok=True)

    # Step 2: convert to mono 44.1k wav with ffmpeg.
    conv = subprocess.run(
        [FFMPEG, "-y", "-loglevel", "error", "-i", str(media),
         "-ac", "1", "-ar", "44100", str(wav_path)],
        capture_output=True, text=True, timeout=300,
    )
    media.unlink(missing_ok=True)
    if conv.returncode != 0 or not wav_path.exists():
        raise DownloadError(conv.stderr.strip()[-500:] or "ffmpeg conversion failed")

    return {
        "id": track_id,
        "title": meta.get("title", "Unknown"),
        "uploader": meta.get("uploader", ""),
        "artist": meta.get("artist") or meta.get("creator") or "",
        "album": meta.get("album", ""),
        "year": str(meta.get("release_year") or ""),
        "duration": float(meta.get("duration") or 0),
        "file": wav_path.name,
        "source_url": url,
    }


def track_path(track_id: str) -> Path:
    # Prevent path traversal.
    if not re.match(r"^[\w-]+$", track_id):
        raise DownloadError("Invalid track id")
    p = LIBRARY / f"{track_id}.wav"
    if not p.exists():
        raise DownloadError("Track not found")
    return p


def list_tracks(q: str | None = None, sort: str = "title") -> list[dict]:
    return db.list_tracks(q=q, sort=sort)


def get_track(track_id: str) -> dict | None:
    return db.get_track(track_id)


def save_meta(track: dict) -> None:
    db.upsert_track(track)


def update_meta(track_id: str, **fields) -> dict | None:
    return db.update_meta(track_id, **fields)


def set_analysis(track_id: str, bpm, key: str, camelot: str | None, version: int) -> None:
    db.set_analysis(track_id, bpm, key, camelot, version)


def delete_track(track_id: str) -> None:
    for f in LIBRARY.glob(f"{track_id}.*"):
        f.unlink(missing_ok=True)
    db.delete_track(track_id)


def adopt_track(new_id: str, old_id: str) -> str:
    """Re-file a fresh download under an existing track id.

    Keeps the old id so saved cues, analysis cache and deck assignments still apply.
    Returns the adopted wav filename ('' if the fresh file is missing).
    """
    new_wav = LIBRARY / f"{new_id}.wav"
    old_wav = LIBRARY / f"{old_id}.wav"
    if not new_wav.exists():
        return ""
    new_wav.replace(old_wav)
    return old_wav.name
