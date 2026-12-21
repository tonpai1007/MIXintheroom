"""Audio analysis: BPM, beat grid, and key detection via librosa."""
import json
import threading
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


def _compute_rms_db(y: np.ndarray) -> float | None:
    """Compute integrated RMS level in dBFS, or None if the signal is silent."""
    if y.size == 0:
        return None
    rms = float(np.sqrt(np.mean(y.astype(np.float64) ** 2)))
    if rms <= 1e-10:
        return None
    return round(float(20.0 * np.log10(rms)), 2)


def _detect_bars(y: np.ndarray, sr: int, beat_list: list[float]) -> list[float]:
    """Select the strongest 4-beat downbeat phase using low-frequency and onset energy."""
    if not beat_list:
        return []
    if len(beat_list) == 1 or y.size == 0:
        return beat_list[::4]

    n_fft = 2048
    hop_length = 512
    spec = np.abs(librosa.stft(y, n_fft=n_fft, hop_length=hop_length)).astype(np.float64)
    n_frames = spec.shape[1]
    if n_frames == 0:
        return beat_list[::4]

    freqs = librosa.fft_frequencies(sr=sr, n_fft=n_fft)
    low_mask = (freqs >= 20.0) & (freqs < _LOW_HZ)
    if low_mask.any():
        low_energy = np.sqrt((spec[low_mask] ** 2).mean(axis=0))
    else:
        low_energy = np.zeros(n_frames, dtype=np.float64)
    full_energy = np.sqrt((spec ** 2).mean(axis=0))

    low_flux = np.maximum(0.0, np.diff(low_energy, prepend=0.0))
    full_flux = np.maximum(0.0, np.diff(full_energy, prepend=0.0))

    def _peak_norm(arr: np.ndarray) -> np.ndarray:
        peak = float(arr.max())
        return arr / peak if peak > 0.0 else arr

    # Weight linear low-frequency energy and onset flux more heavily than full-band onsets.
    combined = (
        0.45 * _peak_norm(low_energy)
        + 0.35 * _peak_norm(low_flux)
        + 0.20 * _peak_norm(full_flux)
    )

    frames = librosa.time_to_frames(np.asarray(beat_list), sr=sr, hop_length=hop_length)
    beat_scores = np.zeros(len(beat_list), dtype=np.float64)
    for idx, f in enumerate(frames):
        lo = max(0, int(f) - 1)
        hi = min(n_frames, int(f) + 2)
        if hi > lo:
            beat_scores[idx] = float(combined[lo:hi].max())

    best_offset = 0
    best_score = -1.0
    for offset in range(min(4, len(beat_list))):
        phase_scores = beat_scores[offset::4]
        score = float(phase_scores.mean()) if phase_scores.size else -1.0
        if score > best_score:
            best_score = score
            best_offset = offset

    return beat_list[best_offset::4]


def analyze(path: Path) -> dict:
    """Analyze an audio file and return tempo, beat grid, key, duration, and RMS loudness."""
    y, sr = librosa.load(str(path), sr=22050, mono=True)
    duration = float(librosa.get_duration(y=y, sr=sr))

    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, units="time")
    bpm = float(np.atleast_1d(tempo)[0])

    beat_list = [round(float(b), 4) for b in beats]
    bars = _detect_bars(y, sr, beat_list)

    key = _estimate_key(y, sr)
    rms_db = _compute_rms_db(y)

    return {
        "version": ANALYSIS_VERSION,
        "bpm": round(bpm, 2),
        "key": key,
        "duration": round(duration, 3),
        "beats": beat_list,
        "bars": bars,
        "rms_db": rms_db,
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


_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _lock_for(path: Path) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(str(path.resolve()), threading.Lock())


def ensure_analysis(path: Path) -> dict:
    """Cached analysis, computing it once even if several callers ask at once.

    The background pass after a download and a deck load can race for the same
    track; the second caller waits and then reads the first one's cache.
    """
    with _lock_for(path):
        cached = load_cached(path)
        if cached:
            return cached
        result = analyze(path)
        save_cached(path, result)
        return result


WAVEFORM_VERSION = 2

# Crossovers for the three drawn bands, in Hz: kick and bass, then the body of
# the mix, then hats and air.
_LOW_HZ = 250.0
_HIGH_HZ = 4000.0
_FFT = 2048
_HOP = 1024
_FRAMES_PER_CHUNK = 2048  # bounds STFT memory to ~16 MB however long the track


def _band_powers(y: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    """Mean power per STFT frame in the low, mid and high bands, with frame centres."""
    pad = _FFT // 2
    y = np.pad(y, (pad, pad))
    n_frames = 1 + max(0, len(y) - _FFT) // _HOP
    freqs = np.fft.rfftfreq(_FFT, 1.0 / sr)
    masks = [
        (freqs > 20) & (freqs < _LOW_HZ),
        (freqs >= _LOW_HZ) & (freqs < _HIGH_HZ),
        freqs >= _HIGH_HZ,
    ]
    window = np.hanning(_FFT).astype(np.float32)
    frames = np.lib.stride_tricks.sliding_window_view(y, _FFT)[::_HOP][:n_frames]
    out = np.zeros((3, n_frames), dtype=np.float64)
    for i in range(0, n_frames, _FRAMES_PER_CHUNK):
        spec = np.abs(np.fft.rfft(frames[i:i + _FRAMES_PER_CHUNK] * window, axis=1)) ** 2
        for b, mask in enumerate(masks):
            out[b, i:i + len(spec)] = spec[:, mask].mean(axis=1) if mask.any() else 0.0
    centres = np.arange(n_frames) * _HOP  # in samples of the unpadded signal
    return out, centres


def _normalise(env: np.ndarray) -> list[float]:
    peak = float(env.max()) if env.size else 0.0
    if peak > 0:
        env = env / peak
    return [round(float(v), 4) for v in np.clip(env, 0.0, 1.0)]


def _bands(path: Path, points: int) -> dict:
    # Read the native samples; no resampling (librosa.load(sr=...) resampled the
    # whole track first, which cost seconds warm and close to a minute cold).
    y, sr = sf.read(str(path), dtype="float32", always_2d=True)
    y = y.mean(axis=1)
    if len(y) == 0:
        return {k: [0.0] * points for k in ("amp", "low", "mid", "high")}
    if len(y) < points:
        y = np.pad(y, (0, points - len(y)))
    # Bucket edges cover the whole track, so the tail is never dropped.
    edges = np.linspace(0, len(y), points + 1).astype(np.int64)

    # Loudness, not peaks: RMS per bucket, so a sparse breakdown with the same
    # peak level as a dense drop still draws visibly lower.
    sq = y.astype(np.float64) ** 2
    counts = np.diff(edges)
    amp = np.sqrt(np.add.reduceat(sq, edges[:-1]) / counts)

    powers, centres = _band_powers(y, sr)
    # Average the frames whose centre falls in each bucket; a bucket narrower
    # than one hop takes the nearest frame instead of coming out empty.
    idx = np.clip(np.searchsorted(centres, edges, side="left"), 0, len(centres))
    bands = np.zeros((3, points))
    for p in range(points):
        lo, hi = idx[p], idx[p + 1]
        if hi > lo:
            bands[:, p] = powers[:, lo:hi].mean(axis=1)
        else:
            mid = (edges[p] + edges[p + 1]) // 2
            bands[:, p] = powers[:, min(int(mid // _HOP), powers.shape[1] - 1)]
    bands = np.sqrt(bands)  # power to amplitude, so heights read like the amp lane

    return {
        "amp": _normalise(amp),
        "low": _normalise(bands[0]),
        "mid": _normalise(bands[1]),
        "high": _normalise(bands[2]),
    }


def waveform(path: Path, points: int = 400) -> dict:
    """Loudness envelope plus low/mid/high band envelopes, each normalised to 0-1.

    Cached next to the audio and invalidated when the audio file is newer.
    """
    cache = path.with_suffix(".waveform.json")
    try:
        if cache.stat().st_mtime >= path.stat().st_mtime:
            data = json.loads(cache.read_text(encoding="utf-8"))
            if data.get("version") == WAVEFORM_VERSION and data.get("points") == points:
                return data["bands"]
    except (OSError, json.JSONDecodeError, KeyError):
        pass
    bands = _bands(path, points)
    try:
        cache.write_text(
            json.dumps({"version": WAVEFORM_VERSION, "points": points, "bands": bands}),
            encoding="utf-8",
        )
    except OSError:
        pass  # a read-only library still gets a waveform, just uncached
    return bands
