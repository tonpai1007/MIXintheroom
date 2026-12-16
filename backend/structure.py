"""Song structure: where a track's character changes, and what each part is.

The track is cut into sections at the points where its sound changes most
(timbre, loudness, bass), and each section is named from what was measured in
it: intro, build, drop, breakdown, groove or outro. Everything is relative to
the track itself, so a quiet acoustic song and a loud club track both get a
full range of sections.
"""
import json
from pathlib import Path

import numpy as np
import librosa

STRUCTURE_VERSION = 1

_SR = 22050
_N_FFT = 2048
_HOP = 512
_LOW_HZ = 200.0       # kick and bass live below this
_UNIT_SEC = 2.0       # analysis step when there is no usable bar grid
_SECTION_SEC = 24.0   # typical section length the cut aims for
_MIN_SECTION_SEC = 8.0


def _unit_edges(duration: float, bars: list[float] | None) -> np.ndarray:
    """Times that split the track into analysis units: bars if known."""
    if bars and len(bars) >= 8:
        inner = [b for b in bars if 0.5 < b < duration - 0.5]
        edges = np.array([0.0, *inner, duration])
    else:
        edges = np.arange(0.0, duration, _UNIT_SEC)
        edges = np.append(edges, duration)
    # Drop slivers so every unit holds a few frames.
    keep = [0]
    for i in range(1, len(edges)):
        if edges[i] - edges[keep[-1]] >= 0.5:
            keep.append(i)
    edges = edges[keep]
    edges[-1] = duration
    return edges


def _scale(values: np.ndarray) -> np.ndarray:
    """0..1 against the track's own loud parts (95th percentile)."""
    ref = float(np.percentile(values, 95)) or float(values.max())
    return np.clip(values / ref, 0.0, 1.0) if ref > 0 else np.zeros_like(values)


def measure(path: Path, bars: list[float] | None = None) -> dict:
    """Per-unit measurements of a track: edges (seconds) and feature arrays."""
    y, sr = librosa.load(str(path), sr=_SR, mono=True)
    duration = len(y) / sr
    if duration < 2 * _MIN_SECTION_SEC:
        return {"duration": duration, "edges": np.array([0.0, duration]),
                "energy": np.zeros(1), "bass": np.zeros(1), "bright": np.zeros(1),
                "timbre": np.zeros((1, 1))}
    spec = np.abs(librosa.stft(y, n_fft=_N_FFT, hop_length=_HOP))
    power = spec ** 2
    freqs = librosa.fft_frequencies(sr=sr, n_fft=_N_FFT)
    total = power[freqs > 0].sum(axis=0)
    low = power[(freqs > 0) & (freqs < _LOW_HZ)].sum(axis=0)
    centroid = librosa.feature.spectral_centroid(S=spec, sr=sr)[0]
    mfcc = librosa.feature.mfcc(S=librosa.power_to_db(
        librosa.feature.melspectrogram(S=power, sr=sr)), n_mfcc=13)

    edges = _unit_edges(duration, bars)
    frames = np.minimum(librosa.time_to_frames(edges, sr=sr, hop_length=_HOP), power.shape[1])
    frames[-1] = power.shape[1]
    lo, hi = frames[:-1], np.maximum(frames[1:], frames[:-1] + 1)

    def per_unit(row: np.ndarray) -> np.ndarray:
        csum = np.concatenate([[0.0], np.cumsum(row, dtype=np.float64)])
        hi_c = np.minimum(hi, len(row))
        lo_c = np.minimum(lo, len(row) - 1)
        return (csum[hi_c] - csum[lo_c]) / np.maximum(hi_c - lo_c, 1)

    energy = _scale(np.sqrt(per_unit(total)))
    bass = _scale(np.sqrt(per_unit(low)))
    bright = _scale(per_unit(centroid * (total > 0)))
    timbre = np.stack([per_unit(row) for row in mfcc[1:]], axis=1)
    return {"duration": duration, "edges": edges, "energy": energy, "bass": bass,
            "bright": bright, "timbre": timbre}


def _cut(m: dict) -> list[tuple[int, int]]:
    """Unit index ranges [start, end) of the sections."""
    n = len(m["energy"])
    duration = m["duration"]
    k = int(np.clip(round(duration / _SECTION_SEC), 2, 14))
    if n < 2 * k:
        return [(0, n)]
    timbre = m["timbre"]
    spread = timbre.std(axis=0)
    spread[spread == 0] = 1.0
    # Loudness and bass decide what a section *is*, so they outweigh timbre.
    feats = np.hstack([
        (timbre - timbre.mean(axis=0)) / spread * 0.5,
        m["energy"][:, None] * 6.0,
        m["bass"][:, None] * 6.0,
        m["bright"][:, None] * 2.0,
    ])
    starts = sorted(set(int(b) for b in librosa.segment.agglomerative(feats.T, k)) | {0})
    spans = [(a, b) for a, b in zip(starts, [*starts[1:], n]) if b > a]

    # Fold sections too short to show a visual into the neighbour they resemble.
    edges = m["edges"]
    level = lambda s: float(m["energy"][s[0]:s[1]].mean() + m["bass"][s[0]:s[1]].mean())
    while len(spans) > 1:
        lengths = [edges[b] - edges[a] for a, b in spans]
        i = int(np.argmin(lengths))
        if lengths[i] >= _MIN_SECTION_SEC:
            break
        left = abs(level(spans[i - 1]) - level(spans[i])) if i > 0 else np.inf
        right = abs(level(spans[i + 1]) - level(spans[i])) if i < len(spans) - 1 else np.inf
        if left <= right:
            spans[i - 1:i + 1] = [(spans[i - 1][0], spans[i][1])]
        else:
            spans[i:i + 2] = [(spans[i][0], spans[i + 1][1])]
    return spans


def label(sections: list[dict]) -> list[dict]:
    """Name each section from its measurements and its neighbours.

    Each input section needs energy, bass and rise (0..1, 0..1, -1..1).
    """
    out = [dict(s) for s in sections]
    if not out:
        return out
    # A drop is loud *and* heavy. Tracks with no bass still have peaks.
    has_bass_peak = any(s["energy"] >= 0.8 and s["bass"] >= 0.7 for s in out)
    top = max(s["energy"] for s in out)
    for s in out:
        if has_bass_peak:
            peak = s["energy"] >= 0.8 and s["bass"] >= 0.7
        else:
            peak = s["energy"] >= max(0.8 * top, 1e-6) and len(out) > 2
        if peak:
            s["label"] = "drop"
        elif s["energy"] < 0.5 or s["bass"] < 0.4:
            s["label"] = "breakdown"
        else:
            s["label"] = "groove"
    for i, s in enumerate(out[:-1]):
        if s["label"] != "drop" and out[i + 1]["label"] == "drop" and s["rise"] > 0.08:
            s["label"] = "build"
    if out[0]["label"] not in ("drop", "build"):
        out[0]["label"] = "intro"
    if len(out) > 1 and out[-1]["label"] != "drop":
        out[-1]["label"] = "outro"
    return out


def sections(path: Path, bars: list[float] | None = None) -> list[dict]:
    """The track's sections in order: start, end, label and measurements."""
    m = measure(path, bars)
    edges = m["edges"]
    raw = []
    for a, b in _cut(m):
        energy = m["energy"][a:b]
        third = max(1, (b - a) // 3)
        raw.append({
            "start": round(float(edges[a]), 3),
            "end": round(float(edges[b]), 3),
            "energy": round(float(energy.mean()), 3),
            "bass": round(float(m["bass"][a:b].mean()), 3),
            "bright": round(float(m["bright"][a:b].mean()), 3),
            # How much louder it ends than it starts.
            "rise": round(float(energy[-third:].mean() - energy[:third].mean()), 3),
        })
    return label(raw)


def cached_sections(path: Path, bars: list[float] | None = None) -> list[dict]:
    """sections(), saved next to the audio and remade when the audio changes."""
    cache = path.with_suffix(".structure.json")
    stamp = path.stat().st_mtime_ns
    try:
        saved = json.loads(cache.read_text(encoding="utf-8"))
        if saved.get("version") == STRUCTURE_VERSION and saved.get("mtime") == stamp:
            return saved["sections"]
    except (OSError, json.JSONDecodeError, KeyError):
        pass
    result = sections(path, bars)
    try:
        cache.write_text(json.dumps({"version": STRUCTURE_VERSION, "mtime": stamp,
                                     "sections": result}), encoding="utf-8")
    except OSError:
        pass
    return result
