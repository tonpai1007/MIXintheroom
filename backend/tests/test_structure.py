import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

import structure

SR = 22050


def _part(seconds: float, kick: float, pad: float, hiss: float, ramp: bool = False) -> np.ndarray:
    """A stretch of fake music at 120 BPM: kick drum, mid pad, hi-hat hiss."""
    n = int(SR * seconds)
    t = np.arange(n) / SR
    beat = t % 0.5
    y = kick * np.exp(-beat * 14) * np.sin(2 * np.pi * 55 * t)
    y += pad * np.sin(2 * np.pi * 440 * t)
    rng = np.random.default_rng(1)
    y += hiss * rng.uniform(-1, 1, n)
    if ramp:
        y *= np.linspace(0.3, 1.0, n)
    return y


def _track() -> np.ndarray:
    return np.concatenate([
        _part(24, 0.0, 0.10, 0.01),             # 0-24    quiet opening
        _part(32, 0.8, 0.25, 0.08),             # 24-56   loud and heavy
        _part(24, 0.0, 0.15, 0.02),             # 56-80   bass drops out
        _part(16, 0.0, 0.35, 0.15, ramp=True),  # 80-96   rising, still no bass
        _part(32, 0.8, 0.25, 0.08),             # 96-128  loud and heavy again
        _part(24, 0.0, 0.08, 0.01),             # 128-152 quiet ending
    ])


class LabelTests(unittest.TestCase):
    def sec(self, energy, bass, rise=0.0):
        return {"energy": energy, "bass": bass, "rise": rise}

    def labels(self, *secs):
        return [s["label"] for s in structure.label(list(secs))]

    def test_names_follow_loudness_bass_and_position(self):
        self.assertEqual(
            self.labels(
                self.sec(0.3, 0.2), self.sec(0.6, 0.6), self.sec(0.95, 0.9),
                self.sec(0.4, 0.1), self.sec(0.6, 0.2, rise=0.3), self.sec(0.95, 0.9),
                self.sec(0.3, 0.2),
            ),
            ["intro", "groove", "drop", "breakdown", "build", "drop", "outro"],
        )

    def test_track_without_bass_still_has_a_peak(self):
        self.assertEqual(
            self.labels(self.sec(0.2, 0.0), self.sec(0.9, 0.0), self.sec(0.3, 0.0)),
            ["intro", "drop", "outro"],
        )

    def test_track_that_ends_loud_keeps_its_drop(self):
        self.assertEqual(self.labels(self.sec(0.3, 0.2), self.sec(0.9, 0.9))[-1], "drop")

    def test_empty(self):
        self.assertEqual(structure.label([]), [])


class SectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        path = Path(cls.tmp.name) / "t.wav"
        sf.write(str(path), (0.9 * _track()).astype(np.float32), SR)
        cls.sections = structure.sections(path)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def at(self, sec):
        return next(s for s in self.sections if s["start"] <= sec < s["end"])

    def test_sections_cover_the_track_in_order(self):
        self.assertEqual(self.sections[0]["start"], 0.0)
        self.assertAlmostEqual(self.sections[-1]["end"], 152.0, delta=0.1)
        for a, b in zip(self.sections, self.sections[1:]):
            self.assertEqual(a["end"], b["start"])
            self.assertGreaterEqual(a["end"] - a["start"], 8.0)

    def test_parts_are_named_for_what_they_are(self):
        self.assertEqual(self.at(10)["label"], "intro")
        self.assertEqual(self.at(40)["label"], "drop")
        self.assertEqual(self.at(66)["label"], "breakdown")
        self.assertEqual(self.at(112)["label"], "drop")
        self.assertEqual(self.at(145)["label"], "outro")

    def test_boundaries_land_near_the_real_changes(self):
        starts = [s["start"] for s in self.sections]
        for real in (24, 56, 96, 128):
            self.assertLessEqual(min(abs(s - real) for s in starts), 2.0, real)

    def test_short_audio_is_one_section(self):
        path = Path(self.tmp.name) / "short.wav"
        sf.write(str(path), _part(6, 0.8, 0.2, 0.05).astype(np.float32), SR)
        self.assertEqual(len(structure.sections(path)), 1)


if __name__ == "__main__":
    unittest.main()
