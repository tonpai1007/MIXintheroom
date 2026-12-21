import sqlite3
import tempfile
import unittest
from pathlib import Path

import db


class DbTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.original_path = db.DB_PATH
        db.DB_PATH = Path(self.tmp.name) / "test.db"
        db._initialized = False

    def tearDown(self):
        db.DB_PATH = self.original_path
        db._initialized = False
        self.tmp.cleanup()

    def _track(self, track_id, title, bpm=None, camelot=None):
        db.upsert_track({
            "id": track_id, "title": title, "uploader": "u",
            "duration": 10.0, "file": f"{track_id}.wav",
        })
        if bpm is not None or camelot:
            db.set_analysis(track_id, bpm, "C maj", camelot, 1)

    def test_upsert_and_get(self):
        self._track("a", "Alpha")
        self.assertEqual(db.get_track("a")["title"], "Alpha")
        self.assertIsNone(db.get_track("missing"))

    def test_sort_by_bpm(self):
        self._track("a", "Alpha", bpm=128)
        self._track("b", "Beta", bpm=120)
        self._track("c", "Gamma")
        ordered = [t["id"] for t in db.list_tracks(sort="bpm")]
        self.assertEqual(ordered, ["b", "a", "c"])

    def test_sort_by_key(self):
        self._track("a", "Alpha", bpm=120, camelot="10B")
        self._track("b", "Beta", bpm=120, camelot="2A")
        ordered = [t["id"] for t in db.list_tracks(sort="key")]
        self.assertEqual(ordered, ["b", "a"])

    def test_search(self):
        self._track("a", "Midnight City")
        self._track("b", "Other")
        found = db.list_tracks(q="midnight")
        self.assertEqual([t["id"] for t in found], ["a"])

    def test_delete_removes_track_and_jobs(self):
        self._track("a", "Alpha")
        db.create_job("j1", "a", "separate")
        db.delete_track("a")
        self.assertIsNone(db.get_track("a"))
        self.assertIsNone(db.get_job("j1"))

    def test_job_lifecycle(self):
        job = db.create_job("j1", "a", "separate")
        self.assertEqual(job["status"], "queued")
        claimed = db.claim_next_job()
        self.assertEqual(claimed["id"], "j1")
        self.assertEqual(claimed["status"], "running")
        db.finish_job("j1", "done", result={"stems": {"vocals": "x"}})
        done = db.get_job("j1")
        self.assertEqual(done["status"], "done")
        self.assertEqual(done["result"]["stems"]["vocals"], "x")


    def test_source_url_persists_and_is_searchable(self):
        base = {"uploader": "u", "duration": 1.0, "file": "a.wav"}
        db.upsert_track({**base, "id": "a", "title": "Alpha", "source_url": "http://x/1"})
        self.assertEqual(db.get_track("a")["source_url"], "http://x/1")
        self.assertEqual(db.find_by_source_url("http://x/1")["id"], "a")
        db.upsert_track({**base, "id": "a", "title": "Alpha", "source_url": ""})
        self.assertEqual(db.get_track("a")["source_url"], "http://x/1")
        self.assertIsNone(db.find_by_source_url("http://missing"))

    def test_find_missing_by_title_skips_tracks_with_audio(self):
        self._track("a", "Alpha")
        self._track("b", "Alpha")
        self.assertEqual(db.find_missing_by_title("Alpha")["id"], "a")
        (db.DB_PATH.parent / "a.wav").write_bytes(b"audio")
        self.assertEqual(db.find_missing_by_title("Alpha")["id"], "b")
        self.assertIsNone(db.find_missing_by_title("Other"))

    def test_old_database_gains_source_url_column(self):
        conn = sqlite3.connect(db.DB_PATH)
        conn.execute(
            "CREATE TABLE tracks (id TEXT PRIMARY KEY, title TEXT DEFAULT '', "
            "bpm REAL, camelot TEXT DEFAULT '')"
        )
        conn.commit()
        conn.close()
        db.init()
        conn = sqlite3.connect(db.DB_PATH)
        try:
            columns = {r[1] for r in conn.execute("PRAGMA table_info(tracks)")}
        finally:
            conn.close()
        self.assertIn("source_url", columns)


    def test_source_manifest_escapes_whitespace(self):
        self._track("a", "Alpha\tBeta")
        db.upsert_track({
            "id": "b", "title": "Beta", "uploader": "u",
            "duration": 1.0, "file": "b.wav", "source_url": "http://x\n/y",
        })
        text = db.write_source_manifest().read_text(encoding="utf-8")
        self.assertIn("# id\ttitle\tsource_url", text)
        self.assertIn("a\tAlpha Beta\t", text)
        self.assertIn("http://x /y", text)


    def test_session_state_roundtrip(self):
        self.assertEqual(db.get_session(), {})
        db.save_session({"cross": 0.5, "cuesByTrack": {"a": {"1": 1.2}}})
        db.save_session({"cross": 0.8})
        self.assertEqual(db.get_session(), {"cross": 0.8})

    def test_transitions_crud(self):
        self.assertEqual(db.list_transitions(), [])
        self.assertIsNone(db.get_transition("a", "b"))

        created = db.upsert_transition("a", "b", style="bass-swap", bars=16, cue_out=120.5, cue_in=16.0)
        self.assertEqual(created["from_id"], "a")
        self.assertEqual(created["to_id"], "b")
        self.assertEqual(created["style"], "bass-swap")
        self.assertEqual(created["bars"], 16)
        self.assertEqual(created["cue_out"], 120.5)
        self.assertEqual(created["cue_in"], 16.0)
        self.assertTrue(created["updated_at"])

        # Upsert updates existing pair cleanly.
        updated = db.upsert_transition("a", "b", style="vocal-swap", bars=8)
        self.assertEqual(updated["style"], "vocal-swap")
        self.assertEqual(updated["bars"], 8)
        self.assertIsNone(updated["cue_out"])
        self.assertIsNone(updated["cue_in"])

        db.upsert_transition("b", "c")
        listed = db.list_transitions()
        self.assertEqual(len(listed), 2)
        pairs = {(r["from_id"], r["to_id"]) for r in listed}
        self.assertEqual(pairs, {("a", "b"), ("b", "c")})

        self.assertTrue(db.delete_transition("a", "b"))
        self.assertFalse(db.delete_transition("a", "b"))
        self.assertIsNone(db.get_transition("a", "b"))
        self.assertEqual(len(db.list_transitions()), 1)


if __name__ == "__main__":
    unittest.main()
