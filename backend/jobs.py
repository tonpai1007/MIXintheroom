"""Durable single-worker job queue backed by SQLite.

Heavy jobs (Demucs stem separation) are enqueued and executed on a background
thread. Clients poll GET /api/jobs/{id} for status and result. This replaces
asyncio.to_thread (which ties up a request) with a persistent queue, without
requiring an external Redis/RQ service.
"""
import threading
import uuid

import db

_handlers: dict = {}
_worker: threading.Thread | None = None
_start_lock = threading.Lock()
_wake = threading.Event()
# Notified whenever any job changes state, so event streams can push the
# change immediately instead of clients polling on a timer.
_changed = threading.Condition()
_version = 0


def _notify() -> None:
    global _version
    with _changed:
        _version += 1
        _changed.notify_all()


def wait_for_change(seen: int, timeout: float) -> int:
    """Block until a job changes after version `seen`, or timeout; return the version."""
    with _changed:
        _changed.wait_for(lambda: _version != seen, timeout=timeout)
        return _version


def version() -> int:
    with _changed:
        return _version


def register(kind: str, fn) -> None:
    _handlers[kind] = fn


def enqueue(track_id: str, kind: str) -> dict:
    """Return an existing queued/running job for this track, or create one."""
    existing = db.find_active_job(track_id, kind)
    if existing:
        return existing
    _ensure_worker()
    job = db.create_job(uuid.uuid4().hex[:12], track_id, kind)
    _wake.set()
    _notify()
    return job


def get(job_id: str) -> dict | None:
    return db.get_job(job_id)


def start() -> None:
    """Start the worker at app startup so stale jobs are requeued."""
    _ensure_worker()


def _ensure_worker() -> None:
    global _worker
    with _start_lock:
        if _worker and _worker.is_alive():
            return
        db.requeue_stale_jobs()
        _worker = threading.Thread(target=_run, name="dj-worker", daemon=True)
        _worker.start()


def _run() -> None:
    while True:
        job = db.claim_next_job()
        if job is None:
            _wake.wait(timeout=2.0)
            _wake.clear()
            continue
        _notify()  # queued -> running
        try:
            handler = _handlers.get(job["kind"])
            if handler is None:
                raise RuntimeError(f"No handler for job kind '{job['kind']}'")
            result = handler(job["track_id"])
            db.finish_job(job["id"], "done", result=result)
        except Exception as e:  # keep the worker alive on any job failure
            db.finish_job(job["id"], "error", error=str(e))
        _notify()
