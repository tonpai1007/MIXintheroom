import json
import os
import tempfile
import unittest
from pathlib import Path

os.environ.setdefault("NUMBA_CACHE_DIR", str(Path(tempfile.gettempdir()) / "numba_cache"))

import numpy as np
import soundfile as sf

import analysis

SR = 22050


def _write(tmp: str, y: np.ndarray) -> Path:
    path = Path(tmp) / "t.wav"
    sf.write(str(path), y.astype(np.float32), SR)
    return path


def _tone(freq: float, seconds: float, amp: float = 0.8) -> np.ndarray:
    t = np.arange(int(SR * seconds)) / SR
    return amp * np.sin(2 * np.pi * freq * t)


class WaveformTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def wave(self, y, points=200):
        return analysis.waveform(_write(self.tmp.name, y), points=points)

    def test_shape(self):
        w = self.wave(_tone(440, 4))
        for name in ("amp", "low", "mid", "high"):
            self.assertEqual(len(w[name]), 200, name)
            self.assertTrue(all(0.0 <= v <= 1.0 for v in w[name]), name)

    def test_sparse_hits_are_shorter_than_a_dense_wall(self):
        # Both halves peak at the same level. A peak envelope draws them
        # identically; a loudness envelope must show the breakdown as quieter.
        rng = np.random.default_rng(0)
        sparse = np.zeros(SR * 4)
        sparse[:: SR // 2] = 0.9  # two full-scale clicks per second
        dense = np.clip(rng.normal(0, 0.5, SR * 4), -0.9, 0.9)
        amp = np.array(self.wave(np.concatenate([sparse, dense]))["amp"])
        self.assertLess(amp[:90].mean(), 0.5 * amp[110:].mean())

    def test_quiet_section_is_visibly_lower(self):
        y = np.concatenate([_tone(440, 4, 0.1), _tone(440, 4, 0.8)])
        amp = np.array(self.wave(y)["amp"])
        self.assertLess(amp[:90].mean(), 0.3 * amp[110:].mean())

    def test_bands_follow_frequency_content(self):
        y = np.concatenate([_tone(60, 4), _tone(1000, 4), _tone(6000, 4)])
        w = {k: np.array(v) for k, v in self.wave(y, points=300).items()}
        bass, mids, highs = slice(10, 90), slice(110, 190), slice(210, 290)
        self.assertGreater(w["low"][bass].mean(), 5 * w["low"][mids].mean())
        self.assertGreater(w["mid"][mids].mean(), 5 * w["mid"][bass].mean())
        self.assertGreater(w["high"][highs].mean(), 5 * w["high"][mids].mean())

    def test_whole_track_is_covered(self):
        # Sound only in the final 2% must still land in the last points.
        y = np.concatenate([np.zeros(SR * 5 - SR // 10), _tone(440, 0.1)])
        amp = self.wave(y)["amp"]
        self.assertGreater(max(amp[-4:]), 0.5)

    def test_silence(self):
        w = self.wave(np.zeros(SR))
        self.assertEqual(max(w["amp"]), 0.0)


def _beat_track_signal(
    num_beats: int,
    downbeat_offset: int,
    beat_sec: float = 0.5,
) -> tuple[np.ndarray, list[float]]:
    """Build a synthetic 4/4 beat signal with a strong low-end kick on downbeat_offset."""
    total_sec = (num_beats + 1) * beat_sec
    y = np.zeros(int(SR * total_sec), dtype=np.float32)

    kick_len = int(SR * 0.12)
    t_kick = np.arange(kick_len) / SR
    kick = (0.9 * np.sin(2 * np.pi * 65.0 * t_kick) * np.exp(-18.0 * t_kick)).astype(np.float32)

    hat_len = int(SR * 0.04)
    t_hat = np.arange(hat_len) / SR
    hat = (0.25 * np.sin(2 * np.pi * 2400.0 * t_hat) * np.exp(-60.0 * t_hat)).astype(np.float32)

    beats: list[float] = []
    for i in range(num_beats):
        t = (i + 1) * beat_sec
        beats.append(round(t, 4))
        start = int(round(t * SR))
        if i % 4 == downbeat_offset:
            y[start : start + kick_len] += kick
        else:
            y[start : start + hat_len] += hat

    return np.clip(y, -1.0, 1.0), beats


class AnalyzeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def test_detect_bars_selects_downbeat_phase_for_all_offsets(self):
        for offset in range(4):
            y, beats = _beat_track_signal(num_beats=17, downbeat_offset=offset)
            bars = analysis._detect_bars(y, SR, beats)
            self.assertEqual(
                bars,
                beats[offset::4],
                f"Expected downbeat phase {offset} to be selected",
            )

    def test_detect_bars_handles_edge_cases(self):
        silence = np.zeros(SR * 2, dtype=np.float32)
        self.assertEqual(analysis._detect_bars(silence, SR, []), [])
        self.assertEqual(analysis._detect_bars(silence, SR, [0.5]), [0.5])
        self.assertEqual(
            analysis._detect_bars(silence, SR, [0.5, 1.0, 1.5, 2.0]),
            [0.5],
        )

    def test_analyze_aligns_bars_to_downbeat_end_to_end(self):
        # 2-beat pickup before strong 4/4 low-end downbeats (offset 2).
        y, beats = _beat_track_signal(num_beats=20, downbeat_offset=2, beat_sec=0.5)
        path = _write(self.tmp.name, y)
        result = analysis.analyze(path)

        self.assertEqual(result["version"], 1)
        self.assertTrue(len(result["bars"]) >= 3)
        expected_downbeats = beats[2::4]
        for bar_t in result["bars"]:
            nearest_dist = min(abs(bar_t - d) for d in expected_downbeats)
            self.assertLess(
                nearest_dist,
                0.08,
                f"Detected bar {bar_t} not aligned with downbeats {expected_downbeats}",
            )

    def test_analyze_rms_db_known_sine(self):
        # A 0.5-amplitude sine wave has RMS = 0.5 / sqrt(2) -> -9.03 dBFS.
        y = _tone(440, 2.0, amp=0.5)
        result = analysis.analyze(_write(self.tmp.name, y))
        self.assertIsInstance(result["rms_db"], float)
        self.assertAlmostEqual(result["rms_db"], -9.03, delta=0.1)

        # Quieter sine (-23.01 dBFS) should read ~14 dB lower.
        y_quiet = _tone(440, 2.0, amp=0.1)
        result_quiet = analysis.analyze(_write(self.tmp.name, y_quiet))
        self.assertIsInstance(result_quiet["rms_db"], float)
        self.assertAlmostEqual(result_quiet["rms_db"], -23.01, delta=0.1)
        self.assertGreater(result["rms_db"], result_quiet["rms_db"])

    def test_analyze_rms_db_silence_is_none(self):
        y = np.zeros(SR * 2, dtype=np.float32)
        result = analysis.analyze(_write(self.tmp.name, y))
        self.assertIsNone(result["rms_db"])

    def test_load_cached_remains_compatible_with_v1_cache_without_rms_db(self):
        audio_path = _write(self.tmp.name, _tone(440, 1.0, amp=0.5))
        legacy_payload = {
            "version": 1,
            "bpm": 120.0,
            "key": "A min",
            "duration": 1.0,
            "beats": [0.5],
            "bars": [0.5],
        }
        audio_path.with_suffix(".analysis.json").write_text(
            json.dumps(legacy_payload), encoding="utf-8"
        )
        self.assertEqual(analysis.ANALYSIS_VERSION, 1)
        cached = analysis.load_cached(audio_path)
        self.assertEqual(cached, legacy_payload)


if __name__ == "__main__":
    unittest.main()
