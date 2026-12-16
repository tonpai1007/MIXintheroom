"""HTTP revalidation for audio/waveforms and the job event stream."""
import json
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

import db
import jobs
import library
import main

SR = 22050


class _TempLibrary(unittest.TestCase):
    def setUp(self):
        # The shared job worker polls the queue every 2 s and may still hold the
        # temp dj.db open at teardown; Windows then refuses the delete.
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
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

    def _wav(self, track_id="t", seconds=1.0):
        path = library.LIBRARY / f"{track_id}.wav"
        y = 0.4 * np.sin(2 * np.pi * 220 * np.arange(int(SR * seconds)) / SR)
        sf.write(str(path), y.astype(np.float32), SR)
        return path


class RevalidationTests(_TempLibrary):
    def test_unchanged_audio_answers_304_without_a_body(self):
        self._wav()
        first = self.client.get("/api/audio/t")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.headers["cache-control"], "no-cache")
        again = self.client.get("/api/audio/t", headers={"If-None-Match": first.headers["etag"]})
        self.assertEqual(again.status_code, 304)
        self.assertEqual(again.content, b"")

    def test_replaced_audio_is_sent_again(self):
        path = self._wav()
        etag = self.client.get("/api/audio/t").headers["etag"]
        self._wav(seconds=2.0)
        os.utime(path, None)
        fresh = self.client.get("/api/audio/t", headers={"If-None-Match": etag})
        self.assertEqual(fresh.status_code, 200)
        self.assertNotEqual(fresh.headers["etag"], etag)

    def test_waveform_revalidates(self):
        self._wav()
        first = self.client.get("/api/waveform/t")
        self.assertEqual(first.status_code, 200)
        self.assertIn("amp", first.json()["waveform"])
        again = self.client.get("/api/waveform/t", headers={"If-None-Match": first.headers["etag"]})
        self.assertEqual(again.status_code, 304)


class JobEventTests(_TempLibrary):
    def _events(self, job_id, timeout=10.0):
        events = []
        with self.client.stream("GET", f"/api/jobs/{job_id}/events") as response:
            self.assertEqual(response.headers["content-type"].split(";")[0], "text/event-stream")
            deadline = time.time() + timeout
            for line in response.iter_lines():
                if line.startswith("data: "):
                    events.append(json.loads(line[6:]))
                    if events[-1]["status"] in ("done", "error"):
                        break
                self.assertLess(time.time(), deadline, "stream never finished")
        return events

    def test_stream_pushes_each_state_until_done(self):
        gate = threading.Event()

        def handler(track_id):
            gate.wait(5)
            return {"stems": ["vocals"]}

        jobs.register("unit", handler)
        job = jobs.enqueue("t", "unit")
        threading.Timer(0.3, gate.set).start()
        events = self._events(job["id"])
        self.assertEqual(events[-1]["status"], "done")
        self.assertEqual(events[-1]["result"], {"stems": ["vocals"]})
        self.assertGreaterEqual(len(events), 2)  # an earlier state, then done

    def test_failed_job_ends_the_stream_with_its_error(self):
        def handler(track_id):
            raise RuntimeError("model missing")

        jobs.register("unit-fail", handler)
        job = jobs.enqueue("t", "unit-fail")
        events = self._events(job["id"])
        self.assertEqual(events[-1]["status"], "error")
        self.assertIn("model missing", events[-1]["error"])

    def test_unknown_job_is_404(self):
        self.assertEqual(self.client.get("/api/jobs/nope/events").status_code, 404)


class VisualPlanRouteTests(_TempLibrary):
    SECTIONS = [
        {"start": 0.0, "end": 20.0, "label": "intro", "energy": 0.2, "bass": 0.1, "bright": 0.5, "rise": 0.0},
        {"start": 20.0, "end": 60.0, "label": "drop", "energy": 0.95, "bass": 0.9, "bright": 0.6, "rise": 0.0},
    ]

    def setUp(self):
        super().setUp()
        import director
        import structure
        self.director = director
        director._asked.clear()
        self.patches = [
            mock.patch.object(structure, "sections", return_value=self.SECTIONS),
            # No network in tests: Claude is reported unreachable, so the local plan is used.
            mock.patch.object(director, "claude_choices",
                              side_effect=director.Unavailable("offline")),
            mock.patch("analysis.ensure_analysis", return_value={"bars": [0.0, 2.0]}),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        super().tearDown()

    def test_plan_covers_the_track_and_is_saved(self):
        self._wav()
        response = self.client.get("/api/visualplan/t")
        self.assertEqual(response.status_code, 200)
        plan = response.json()
        self.assertEqual(plan["trackId"], "t")
        self.assertEqual(plan["source"], "local")
        self.assertEqual(plan["reason"], "offline")
        self.assertEqual(plan["cues"][0]["start"], 0.0)
        self.assertEqual(plan["cues"][-1]["end"], 60.0)
        self.assertTrue((library.LIBRARY / "t.visualplan.json").exists())

    def test_unknown_track_is_404(self):
        self.assertEqual(self.client.get("/api/visualplan/missing").status_code, 404)

    def test_sections_route(self):
        self._wav()
        response = self.client.get("/api/sections/t")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([s["label"] for s in response.json()["sections"]], ["intro", "drop"])
        self.assertEqual(self.client.get("/api/sections/missing").status_code, 404)


if __name__ == "__main__":
    unittest.main()
