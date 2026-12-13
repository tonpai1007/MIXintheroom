"""Audio analysis: BPM, beat grid, and key detection via librosa."""
import json
from pathlib import Path
import numpy as np
import librosa
import soundfile as sf

# librosa is noisy; keep only errors.
import warnings
warnings.filterwarnings("ignore")

ANALYSIS_VERSION = 1

_PITCH_CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def _estimate_key(y: np.ndarray, sr: int) -> str:
    """Estimate musical key using a Krumhansl-Schmuckler style chroma profile."""
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr)
    profile = chroma.mean(axis=1)
    # Krumhansl-Kessler major/minor profiles.
    major = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    minor = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    best = ("", -1.0)
    for i in range(12):
        for prof, mode in ((major, "maj"), (minor, "min")):
            rotated = np.roll(prof, i)
            corr = float(np.corrcoef(profile, rotated)[0, 1])
            if corr > best[1]:
                best = (f"{_PITCH_CLASSES[i]} {mode}", corr)
    return best[0]


def analyze(path: Path) -> dict:
    """Analyze an audio file and return tempo, beat grid, key, and duration."""
    y, sr = librosa.load(str(path), sr=22050, mono=True)
    duration = float(librosa.get_duration(y=y, sr=sr))

    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, units="time")
    bpm = float(np.atleast_1d(tempo)[0])

    # Downbeats every 4 beats for a simple bar grid.
    beat_list = [round(float(b), 4) for b in beats]
    bars = [beat_list[i] for i in range(0, len(beat_list), 4)]

    key = _estimate_key(y, sr)

    return {
        "version": ANALYSIS_VERSION,
        "bpm": round(bpm, 2),
        "key": key,
        "duration": round(duration, 3),
        "beats": beat_list,
        "bars": bars,
    }


def load_cached(path: Path) -> dict | None:
    cache = path.with_suffix(".analysis.json")
    if not cache.exists():
        return None
    try:
        data = json.loads(cache.read_text(encoding="utf-8"))
        if data.get("version") == ANALYSIS_VERSION:
            return data
    except (json.JSONDecodeError, OSError):
        pass
    return None


def save_cached(path: Path, analysis: dict) -> None:
    path.with_suffix(".analysis.json").write_text(
        json.dumps(analysis), encoding="utf-8"
    )


WAVEFORM_VERSION = 1


def _peak_envelope(path: Path, points: int) -> list[float]:
    # A peak envelope needs no resampling: read the native samples and take the
    # max per bucket with numpy. librosa.load(sr=8000) resampled the whole track
    # first, which cost seconds warm and close to a minute cold.
    y, _ = sf.read(str(path), dtype="float32", always_2d=True)
    y = np.abs(y).max(axis=1)
    if len(y) == 0:
        return [0.0] * points
    if len(y) < points:
        y = np.pad(y, (0, points - len(y)))
    # Bucket edges cover the whole track, so the tail is never dropped.
    edges = np.linspace(0, len(y), points + 1).astype(np.int64)
    env = np.maximum.reduceat(y, edges[:-1])
    peak = float(env.max())
    if peak > 0:
        env = env / peak
    return [round(float(v), 4) for v in env]


def waveform(path: Path, points: int = 400) -> list[float]:
    """Normalized peak envelope for waveform drawing, cached next to the audio."""
    cache = path.with_suffix(".waveform.json")
    try:
        if cache.stat().st_mtime >= path.stat().st_mtime:
            data = json.loads(cache.read_text(encoding="utf-8"))
            if data.get("version") == WAVEFORM_VERSION and data.get("points") == points:
                return data["peaks"]
    except (OSError, json.JSONDecodeError, KeyError):
        pass
    peaks = _peak_envelope(path, points)
    try:
        cache.write_text(
            json.dumps({"version": WAVEFORM_VERSION, "points": points, "peaks": peaks}),
            encoding="utf-8",
        )
    except OSError:
        pass  # a read-only library still gets a waveform, just uncached
    return peaks