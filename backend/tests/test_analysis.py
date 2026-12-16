import tempfile
import unittest
from pathlib import Path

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


if __name__ == "__main__":
    unittest.main()
