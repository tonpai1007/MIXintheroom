"""Background analysis after download, and analysis deduplication."""
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

import analysis
import db
import library
import main

SR = 22050
FAKE = {"version": analysis.ANALYSIS_VERSION, "bpm": 124.0, "key": "A min",
        "duration": 2.0, "beats": [0.5, 1.0], "bars": [0.5]}


def _write_tone(path: Path, seconds: float = 2.0) -> None:
    t = np.arange(int(SR * seconds)) / SR
    sf.write(str(path), (0.5 * np.sin(2 * np.pi * 440 * t)).astype(np.float32), SR)


class BackgroundPrepareTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path, self.library_path = db.DB_PATH, library.LIBRARY
        db.DB_PATH = Path(self.tmp.name) / "dj.db"
        library.LIBRARY = Path(self.tmp.name) / "library"
        library.LIBRARY.mkdir(parents=True, exist_ok=True)
        db._initialized = False
        self.client = TestClient(main.app)

    def tearDown(self):
        db.DB_PATH, library.LIBRARY = self.db_path, self.library_path
        db._initialized = False
        self.tmp.cleanup()

    def _download(self, write):
        def fake_download(source, track_id=None):
            tid = track_id or "fresh"
            write(library.LIBRARY / f"{tid}.wav")
            return {"id": tid, "title": "Song", "uploader": "u", "duration": 2.0,
                    "file": f"{tid}.wav", "source_url": source}
        return fake_download

    def test_download_indexes_bpm_and_key_without_a_deck_load(self):
        with mock.patch.object(library, "download", self._download(_write_tone)), \
             mock.patch.object(analysis, "analyze", return_value=dict(FAKE)) as analyze:
            response = self.client.post("/api/download", json={"url": "https://x.test/1"})
        self.assertEqual(response.status_code, 200)
        analyze.assert_called_once()
        track = db.get_track("fresh")
        self.assertEqual(track["bpm"], 124.0)
        self.assertEqual(track["camelot"], "8A")
        self.assertTrue((library.LIBRARY / "fresh.waveform.json").exists())
        self.assertTrue((library.LIBRARY / "fresh.analysis.json").exists())

    def test_a_deck_load_after_download_reuses_the_background_result(self):
        with mock.patch.object(library, "download", self._download(_write_tone)), \
             mock.patch.object(analysis, "analyze", return_value=dict(FAKE)) as analyze:
            self.client.post("/api/download", json={"url": "https://x.test/1"})
            loaded = self.client.post("/api/analyze/fresh")
        self.assertEqual(loaded.status_code, 200)
        self.assertEqual(loaded.json()["camelot"], "8A")
        analyze.assert_called_once()

    def test_download_also_finds_sections_and_a_free_local_plan(self):
        import director
        director._asked.clear()
        with mock.patch.object(library, "download", self._download(_write_tone)), \
             mock.patch.object(analysis, "analyze", return_value=dict(FAKE)), \
             mock.patch.object(director, "claude_choices") as claude:
            self.client.post("/api/download", json={"url": "https://x.test/1"})
            sections = self.client.get("/api/sections/fresh").json()["sections"]
            plan = self.client.get("/api/visualplan/fresh")
        self.assertTrue((library.LIBRARY / "fresh.structure.json").exists())
        self.assertEqual(sections[0]["start"], 0.0)
        # The background plan never called Claude; asking for the plan on
        # AUTO is what tries it.
        self.assertEqual(claude.call_count, 1)
        self.assertEqual(plan.status_code, 200)

    def test_unreadable_audio_does_not_fail_the_download(self):
        bad = lambda path: path.write_bytes(b"not audio")
        with mock.patch.object(library, "download", self._download(bad)):
            response = self.client.post("/api/download", json={"url": "https://x.test/2"})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(db.get_track("fresh")["bpm"])


class EnsureAnalysisTests(unittest.TestCase):
    def test_concurrent_callers_analyze_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "t.wav"
            _write_tone(path)
            calls = []

            def slow(_path):
                calls.append(1)
                time.sleep(0.2)
                return dict(FAKE)

            results = []
            with mock.patch.object(analysis, "analyze", slow):
                threads = [threading.Thread(target=lambda: results.append(analysis.ensure_analysis(path)))
                           for _ in range(4)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join()
            self.assertEqual(len(calls), 1)
            self.assertEqual(len(results), 4)
            self.assertTrue(all(r["bpm"] == 124.0 for r in results))


if __name__ == "__main__":
    unittest.main()
