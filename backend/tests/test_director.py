import json
import unittest
from types import SimpleNamespace

import anthropic
import httpx2

import director


def _sec(start, end, label, energy, bass):
    return {"start": start, "end": end, "label": label, "energy": energy,
            "bass": bass, "bright": 0.5, "rise": 0.0}


SECTIONS = [
    _sec(0, 20, "intro", 0.2, 0.1),
    _sec(20, 40, "build", 0.6, 0.4),
    _sec(40, 70, "drop", 0.95, 0.9),
    _sec(70, 90, "breakdown", 0.3, 0.1),
    _sec(90, 190, "drop", 0.95, 0.9),
    _sec(190, 210, "outro", 0.2, 0.1),
]
TRACK = {"id": "abc123", "title": "Song", "artist": "Someone", "bpm": 124, "key": "A min",
         "duration": 210}
NAMES = [p["name"] for p in director.catalogue()]
BY_NAME = {p["name"]: p for p in director.catalogue()}


class FakeClient:
    """Stands in for anthropic.Anthropic: answers with `reply` or raises it."""

    def __init__(self, reply, stop_reason="end_turn"):
        self.reply, self.stop_reason, self.calls = reply, stop_reason, []
        self.messages = self

    def with_options(self, **_):
        return self

    def create(self, **kwargs):
        self.calls.append(kwargs)
        if isinstance(self.reply, Exception):
            raise self.reply
        text = self.reply if isinstance(self.reply, str) else json.dumps({"cues": self.reply})
        return SimpleNamespace(stop_reason=self.stop_reason,
                               content=[SimpleNamespace(type="thinking", thinking=""),
                                        SimpleNamespace(type="text", text=text)])


def _answer(n, **over):
    return [{"preset": NAMES[i % len(NAMES)], "blend": 1.5, "intensity": 1.1, "zoom": 0.004,
             "spin": -0.003, "warp": 0.2, "why": "fits", **over} for i in range(n)]


class CatalogueTests(unittest.TestCase):
    def test_every_preset_is_described_with_ranks(self):
        self.assertGreater(len(NAMES), 90)
        self.assertEqual(len(set(NAMES)), len(NAMES))
        for p in director.catalogue():
            for k in ("motion", "bright", "detail", "beat"):
                self.assertTrue(0.0 <= p[k] <= 1.0, (p["name"], k))


class CueTests(unittest.TestCase):
    def test_long_sections_are_split_and_nothing_is_lost(self):
        cue_list = director.cues(SECTIONS)
        self.assertEqual(cue_list[0]["start"], 0)
        self.assertEqual(cue_list[-1]["end"], 210)
        for a, b in zip(cue_list, cue_list[1:]):
            self.assertEqual(a["end"], b["start"])
        self.assertTrue(all(c["end"] - c["start"] <= 45 for c in cue_list))
        self.assertEqual(sum(1 for c in cue_list if c["start"] >= 90 and c["end"] <= 190), 3)


class LocalDirectorTests(unittest.TestCase):
    def setUp(self):
        self.plan = director.make_plan(TRACK, SECTIONS, use_claude=False)

    def test_plan_covers_every_cue_with_a_real_preset(self):
        self.assertEqual(self.plan["source"], "local")
        self.assertEqual(len(self.plan["cues"]), len(director.cues(SECTIONS)))
        for c in self.plan["cues"]:
            self.assertIn(c["preset"], BY_NAME)
            for k, (lo, hi) in director.LIMITS.items():
                self.assertTrue(lo <= c[k] <= hi, (k, c[k]))

    def test_drops_look_busier_and_react_harder_than_breakdowns(self):
        by = lambda label: [c for c in self.plan["cues"] if c["label"] == label]
        motion = lambda cs: sum(BY_NAME[c["preset"]]["motion"] for c in cs) / len(cs)
        self.assertGreater(motion(by("drop")), motion(by("breakdown")) + 0.3)
        self.assertGreater(min(c["intensity"] for c in by("drop")),
                           max(c["intensity"] for c in by("breakdown")))
        self.assertLess(by("drop")[0]["blend"], by("breakdown")[0]["blend"])

    def test_no_preset_is_used_twice(self):
        used = [c["preset"] for c in self.plan["cues"]]
        self.assertEqual(len(set(used)), len(used))

    def test_same_track_same_plan_other_track_other_plan(self):
        again = director.make_plan(TRACK, SECTIONS, use_claude=False)
        other = director.make_plan({**TRACK, "id": "zzz999"}, SECTIONS, use_claude=False)
        self.assertEqual(self.plan, again)
        self.assertNotEqual([c["preset"] for c in self.plan["cues"]],
                            [c["preset"] for c in other["cues"]])

    def test_track_with_no_sections(self):
        plan = director.make_plan(TRACK, [], use_claude=False)
        self.assertEqual((plan["source"], plan["cues"]), ("local", []))


class ClaudeDirectorTests(unittest.TestCase):
    n = len(director.cues(SECTIONS))

    def test_claudes_choices_become_the_plan(self):
        client = FakeClient(_answer(self.n))
        plan = director.make_plan(TRACK, SECTIONS, client=client)
        self.assertEqual((plan["source"], plan["model"]), ("claude", director.MODEL))
        self.assertEqual([c["preset"] for c in plan["cues"]], NAMES[:self.n])
        self.assertTrue(all(c["by"] == "claude" and c["zoom"] == 0.004 for c in plan["cues"]))

    def test_request_carries_the_structure_and_the_catalogue(self):
        client = FakeClient(_answer(self.n))
        director.make_plan(TRACK, SECTIONS, client=client)
        call = client.calls[0]
        self.assertEqual(call["model"], "claude-opus-5-5")
        self.assertIn(NAMES[5], call["system"][0]["text"])
        sent = call["messages"][0]["content"]
        self.assertIn('"section": "breakdown"', sent)
        self.assertEqual(sent.count('"n":'), self.n)

    def test_values_are_kept_inside_the_limits(self):
        client = FakeClient(_answer(self.n, blend=99, intensity=-4, zoom=3, spin="x", warp=None))
        for c in director.make_plan(TRACK, SECTIONS, client=client)["cues"]:
            self.assertEqual((c["blend"], c["intensity"], c["zoom"]), (8.0, 0.3, 0.02))
            self.assertEqual((c["spin"], c["warp"]), (0.0, 0.0))

    def test_invented_or_missing_presets_get_the_local_choice(self):
        answer = _answer(self.n - 1)
        answer[1]["preset"] = "A Preset That Does Not Exist"
        plan = director.make_plan(TRACK, SECTIONS, client=FakeClient(answer))
        self.assertEqual(plan["source"], "claude")
        self.assertEqual(len(plan["cues"]), self.n)
        self.assertEqual([c["by"] for c in plan["cues"]][1], "local")
        self.assertEqual(plan["cues"][-1]["by"], "local")
        self.assertTrue(all(c["preset"] in BY_NAME for c in plan["cues"]))

    def assertFallsBack(self, client, reason):
        plan = director.make_plan(TRACK, SECTIONS, client=client)
        self.assertEqual((plan["source"], plan["reason"]), ("local", reason))
        self.assertEqual(plan["cues"], director.make_plan(TRACK, SECTIONS, use_claude=False)["cues"])

    def test_falls_back_when_offline(self):
        request = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")
        self.assertFallsBack(FakeClient(anthropic.APIConnectionError(request=request)), "offline")

    def test_falls_back_without_credentials(self):
        self.assertFallsBack(
            FakeClient(TypeError("Could not resolve authentication method.")), "no-credentials")

    def test_falls_back_on_refusal_garbage_and_surprises(self):
        self.assertFallsBack(FakeClient(_answer(self.n), stop_reason="refusal"), "refused")
        self.assertFallsBack(FakeClient("not json"), "bad-answer")
        self.assertFallsBack(FakeClient(RuntimeError("boom")), "error")


if __name__ == "__main__":
    unittest.main()


class BackgroundPlanTests(unittest.TestCase):
    def setUp(self):
        import tempfile
        from pathlib import Path
        from unittest import mock
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "abc123.wav"
        self.path.write_bytes(b"x")
        director._asked.clear()
        self.sections = mock.patch.object(director.structure, "cached_sections",
                                          return_value=SECTIONS)
        self.sections.start()

    def tearDown(self):
        self.sections.stop()
        self.tmp.cleanup()

    def test_background_plan_is_local_then_upgraded_on_request(self):
        from unittest import mock
        with mock.patch.object(director, "claude_choices") as claude:
            first = director.plan_for(self.path, TRACK, use_claude=False)
            again = director.plan_for(self.path, TRACK, use_claude=False)
            claude.assert_not_called()
            self.assertEqual((first["source"], first["reason"]), ("local", "not-asked"))
            self.assertEqual(again, first)
            claude.return_value = _answer(len(first["cues"]))
            asked = director.plan_for(self.path, TRACK)
        claude.assert_called_once()
        self.assertEqual(asked["source"], "claude")
