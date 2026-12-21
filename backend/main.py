"""FastAPI backend for the djay-style YouTube DJ web app."""
import json
import mimetypes
import logging
import shutil
import threading
from functools import lru_cache
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import analysis
import db
import director
import structure
import harmonic
import jobs
import library
import metadata
import stems

mimetypes.add_type("font/woff2", ".woff2")

app = FastAPI(title="YouTube DJ Backend")
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
)

# Heavy jobs run on the queue worker (one at a time); see jobs.py.
jobs.register("separate", stems.separate)
jobs.start()


@app.middleware("http")
async def cache_headers(request, call_next):
    """Cache hashed Vite assets forever; never cache HTML or the worklet."""
    response = await call_next(request)
    path = request.url.path
    if path.startswith(("/assets/", "/fonts/")):
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    elif path == "/" or path.endswith(".html") or path == "/keylock-worklet.js":
        response.headers["Cache-Control"] = "no-cache"
    return response


# Audio and waveforms can change under the same URL (a redownload replaces the
# file), so the browser keeps them but revalidates every time: "no-cache" plus
# an ETag from size and mtime. An unchanged 15 MB WAV then costs one 304.
_REVALIDATE = "no-cache"


def _etag(path: Path, salt: str = "") -> str:
    st = path.stat()
    return f'"{st.st_size:x}-{st.st_mtime_ns:x}{salt}"'


def _not_modified(request: Request, etag: str) -> bool:
    sent = request.headers.get("if-none-match", "")
    return etag in [t.strip() for t in sent.split(",")] or sent.strip() == "*"


def _cached_file(request: Request, path: Path, media_type: str) -> Response:
    etag = _etag(path)
    headers = {"ETag": etag, "Cache-Control": _REVALIDATE}
    if _not_modified(request, etag):
        return Response(status_code=304, headers=headers)
    return FileResponse(path, media_type=media_type, headers=headers)


class DownloadIn(BaseModel):
    url: str


class TransitionIn(BaseModel):
    style: str = "auto"
    bars: int = 8
    cue_out: float | None = None
    cue_in: float | None = None


@lru_cache(maxsize=1)
def _toolchain() -> dict:
    # Polled every 15 s by every open tab; the PATH scan never changes while
    # the server runs, so do it once.
    return {
        "node": shutil.which("node") is not None,
        "ffmpeg": Path(library.FFMPEG).exists(),
    }


@app.get("/api/health")
def get_health():
    return {
        "status": "ok",
        "tracks": db.count_tracks(),
        **_toolchain(),
        "analysis_version": analysis.ANALYSIS_VERSION,
    }


@app.get("/api/tracks")
def get_tracks(q: str | None = None, sort: str = "title"):
    return library.list_tracks(q=q, sort=sort)


@app.get("/api/search")
def get_search(q: str = "", limit: int = 5):
    query = q.strip()
    if not query:
        raise HTTPException(status_code=400, detail="Search query cannot be empty")
    clamped = max(1, min(10, limit))
    try:
        results = library.search_youtube(query, limit=clamped)
    except library.DownloadError as e:
        raise HTTPException(status_code=502, detail=str(e))
    return {"results": results}


@app.get("/api/session")
def get_session():
    return db.get_session()


@app.post("/api/session")
def post_session(body: dict[str, object]):
    return db.save_session(body)


@app.get("/api/transitions")
def get_transitions():
    return {"transitions": db.list_transitions()}


@app.get("/api/transitions/{from_id}/{to_id}")
def get_transition(from_id: str, to_id: str):
    recipe = db.get_transition(from_id, to_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Transition recipe not found")
    return recipe


@app.put("/api/transitions/{from_id}/{to_id}")
def put_transition(from_id: str, to_id: str, body: TransitionIn):
    return db.upsert_transition(
        from_id,
        to_id,
        style=body.style,
        bars=body.bars,
        cue_out=body.cue_out,
        cue_in=body.cue_in,
    )


@app.delete("/api/transitions/{from_id}/{to_id}")
def delete_transition(from_id: str, to_id: str):
    db.delete_transition(from_id, to_id)
    return {"ok": True}


def _record_analysis(track_id: str, path: Path) -> dict:
    """Analyze (or read the cache) and index BPM/key/camelot for the library."""
    result = analysis.ensure_analysis(path)
    camelot = harmonic.to_camelot(result.get("key", ""))
    library.set_analysis(
        track_id, result.get("bpm"), result.get("key", ""), camelot,
        result.get("version", 0),
    )
    return {**result, "camelot": camelot}


log = logging.getLogger("dj")


def _prepare(track_id: str) -> None:
    """Warm every cache a deck load reads, so the first load is instant: the
    waveform, the analysis, the song sections and a local visual plan."""
    try:
        path = library.track_path(track_id)
        analysis.waveform(path)
        result = _record_analysis(track_id, path)
    except Exception as e:  # background work must never take the server down
        log.warning("Background analysis of %s failed: %s", track_id, e)
        return
    try:
        track = library.get_track(track_id) or {"id": track_id}
        # Free and local: Claude is only asked once the visuals go on AUTO.
        director.plan_for(path, track, result.get("bars"), use_claude=False)
    except Exception as e:
        log.warning("Background structure of %s failed: %s", track_id, e)


def _needs_prepare(track: dict) -> bool:
    if not track.get("size"):
        return False
    if (track.get("analyzed_version") or 0) < analysis.ANALYSIS_VERSION:
        return True
    try:
        return not library.track_path(track["id"]).with_suffix(".structure.json").exists()
    except library.DownloadError:
        return False


def _backfill() -> None:
    for track in db.list_tracks(limit=100000):
        if _needs_prepare(track):
            _prepare(track["id"])


@app.on_event("startup")
def start_backfill() -> None:
    # Tracks downloaded before analysis ran automatically still have no BPM or
    # key in the library; catch them up one at a time, off the request path.
    threading.Thread(target=_backfill, name="dj-backfill", daemon=True).start()


@app.post("/api/download")
def post_download(body: DownloadIn, background: BackgroundTasks):
    existing = db.find_by_source_url(body.url)
    try:
        track = library.download(body.url, track_id=existing["id"] if existing else None)
    except library.DownloadError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not existing:
        # Adopt a metadata-only track with the same title so its cues/analysis survive.
        orphan = db.find_missing_by_title(track["title"])
        if orphan:
            adopted = library.adopt_track(track["id"], orphan["id"])
            if adopted:
                track = {**track, "id": orphan["id"], "file": adopted}
    library.save_meta(track)
    db.write_source_manifest()
    background.add_task(_prepare, track["id"])
    return track


@app.post("/api/redownload/{track_id}")
def post_redownload(track_id: str, background: BackgroundTasks):
    """Restore a track's audio from its saved source URL (e.g. after file loss)."""
    track = library.get_track(track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Track not found")
    if not track.get("source_url"):
        raise HTTPException(status_code=400, detail="No source URL saved for this track")
    try:
        fresh = library.download(track["source_url"], track_id=track_id)
    except library.DownloadError as e:
        raise HTTPException(status_code=400, detail=str(e))
    library.save_meta(fresh)
    db.write_source_manifest()
    background.add_task(_prepare, fresh["id"])
    return fresh


@app.post("/api/analyze/{track_id}")
def post_analyze(track_id: str):
    try:
        path = library.track_path(track_id)
    except library.DownloadError as e:
        raise HTTPException(status_code=404, detail=str(e))
    try:
        return _record_analysis(track_id, path)
    except Exception as e:  # librosa can fail on odd files
        raise HTTPException(status_code=500, detail=f"Analysis failed: {e}")


@app.get("/api/waveform/{track_id}")
def get_waveform(track_id: str, request: Request):
    try:
        path = library.track_path(track_id)
    except library.DownloadError as e:
        raise HTTPException(status_code=404, detail=str(e))
    etag = _etag(path, f"-w{analysis.WAVEFORM_VERSION}")
    headers = {"ETag": etag, "Cache-Control": _REVALIDATE}
    if _not_modified(request, etag):
        return Response(status_code=304, headers=headers)
    return JSONResponse({"waveform": analysis.waveform(path)}, headers=headers)


@app.get("/api/sections/{track_id}")
def get_sections(track_id: str):
    """The track's parts in order (intro, build, drop, breakdown, groove,
    outro) with their start and end in seconds. See structure.py."""
    try:
        path = library.track_path(track_id)
    except library.DownloadError as e:
        raise HTTPException(status_code=404, detail=str(e))
    try:
        bars = analysis.ensure_analysis(path).get("bars")
    except Exception:
        bars = None
    try:
        return {"trackId": track_id, "sections": structure.cached_sections(path, bars)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Structure failed: {e}")


@app.get("/api/visualplan/{track_id}")
def get_visual_plan(track_id: str):
    """Which visual plays over each part of the track (see director.py).

    Built on first request and saved next to the audio: Claude's plan when it
    can be reached, the local director's otherwise. Only asked for when the
    visuals are on AUTO, so Claude is never called for tracks nobody watches.
    """
    try:
        path = library.track_path(track_id)
    except library.DownloadError as e:
        raise HTTPException(status_code=404, detail=str(e))
    track = library.get_track(track_id) or {"id": track_id}
    try:
        bars = analysis.ensure_analysis(path).get("bars")
    except Exception:
        bars = None  # structure falls back to fixed-length units
    try:
        plan = director.plan_for(path, track, bars)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Visual plan failed: {e}")
    return {"trackId": track_id, **plan}


@app.get("/api/audio/{track_id}")
def get_audio(track_id: str, request: Request):
    try:
        path = library.track_path(track_id)
    except library.DownloadError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return _cached_file(request, path, "audio/wav")


@app.post("/api/separate/{track_id}")
def post_separate(track_id: str):
    """Queue Demucs separation and return the job (poll /api/jobs/{id})."""
    try:
        library.track_path(track_id)
    except library.DownloadError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return jobs.enqueue(track_id, "separate")


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


_KEEPALIVE_S = 15.0


def _job_events(job_id: str):
    """Server-sent events for one job: its state on connect, then every change.

    Ends after "done" or "error". A comment line every 15 s keeps proxies from
    closing the stream and lets a vanished client surface as a write error.
    """
    seen = jobs.version()
    last = None
    while True:
        job = jobs.get(job_id)
        if job is None:
            yield f"event: missing\ndata: {json.dumps({'id': job_id})}\n\n"
            return
        state = (job["status"], job.get("updated_at"))
        if state != last:
            last = state
            yield f"data: {json.dumps(job)}\n\n"
            if job["status"] in ("done", "error"):
                return
        now = jobs.wait_for_change(seen, _KEEPALIVE_S)
        if now == seen:
            yield ": keepalive\n\n"
        seen = now


@app.get("/api/jobs/{job_id}/events")
def get_job_events(job_id: str):
    if not jobs.get(job_id):
        raise HTTPException(status_code=404, detail="Job not found")
    return StreamingResponse(
        _job_events(job_id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/stems/{track_id}/{stem}.wav")
def get_stem(track_id: str, stem: str, request: Request):
    try:
        path = stems.stem_path(track_id, stem)
    except library.DownloadError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return _cached_file(request, path, "audio/wav")


@app.post("/api/enrich/{track_id}")
def post_enrich(track_id: str):
    """Look up canonical title/artist/album/year on MusicBrainz."""
    track = library.get_track(track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Track not found")
    title = track.get("title") or ""
    artist = track.get("artist") or ""
    try:
        found = metadata.search(title, artist, track.get("uploader") or "")
    except Exception as e:
        raise HTTPException(
            status_code=503,
            detail=f"MusicBrainz is busy or unreachable ({e}). Try again in a minute.",
        )
    if not found:
        raise HTTPException(status_code=404, detail="No MusicBrainz match found")
    updated = library.update_meta(
        track_id,
        title=found["title"] or title,
        artist=found["artist"],
        album=found["album"],
        year=found["year"],
        mbid=found["mbid"],
    )
    return updated


@app.delete("/api/tracks/{track_id}")
def del_track(track_id: str):
    # Metadata-only rows are deletable too: their wav may be long gone.
    if not library.get_track(track_id):
        raise HTTPException(status_code=404, detail="Track not found")
    library.delete_track(track_id)
    stems.delete_stems(track_id)
    db.write_source_manifest()
    return {"ok": True}


# Serve the built frontend if it exists.
FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
