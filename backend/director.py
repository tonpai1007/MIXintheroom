"""The visual director: which visual plays over each part of a track, and how.

Nothing is generated. The director only chooses from the presets already in
the rotation (preset_catalogue.json, each one measured), decides how long the
blend into it takes, and sets a few live adjustments on top of it.

Two directors make the same kind of plan:

  * Claude reads the track's structure and the measured catalogue and makes
    the choices. Needs credentials and a connection.
  * The local director scores presets against each section's measurements.
    It is what runs whenever Claude can't: no credentials, offline, an error,
    or an answer that doesn't check out.
"""
import colorsys
import json
import random
import threading
from functools import lru_cache
from pathlib import Path

import structure

PLAN_VERSION = 1
MODEL = "claude-opus-5-5"

_CATALOGUE = Path(__file__).with_name("preset_catalogue.json")
_MAX_CUE_SEC = 40.0  # longer sections get more than one visual

# What the director may adjust on a preset, and how far.
LIMITS = {
    "blend": (0.0, 8.0),       # seconds to cross-blend into the preset
    "intensity": (0.3, 1.6),   # how hard it reacts to the beat and bass
    "zoom": (-0.02, 0.02),     # steady drift in (+) or out (-)
    "spin": (-0.02, 0.02),     # steady rotation
    "warp": (0.0, 1.0),        # extra liquid distortion
}
_NEUTRAL = {"intensity": 1.0, "zoom": 0.0, "spin": 0.0, "warp": 0.0}

# Reasons Claude wasn't used that may not hold next time.
# "not-asked" is a plan made in the background, before anyone watched the track.
RETRYABLE = {"sdk-missing", "no-credentials", "offline", "rate-limited", "api-error", "not-asked"}

_HUES = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink"]


def _rank(values: list[float]) -> list[float]:
    """Each value's position in the list, 0 (lowest) to 1 (highest)."""
    order = sorted(range(len(values)), key=values.__getitem__)
    ranks = [0.0] * len(values)
    for pos, i in enumerate(order):
        ranks[i] = pos / max(1, len(values) - 1)
    return ranks


@lru_cache(maxsize=1)
def catalogue() -> list[dict]:
    """The presets with their measurements as 0..1 ranks within the set."""
    raw = json.loads(_CATALOGUE.read_text(encoding="utf-8"))
    rows = [dict(zip(raw["columns"], row)) for row in raw["presets"]]
    luma = [0.299 * p["r"] + 0.587 * p["g"] + 0.114 * p["b"] for p in rows]
    ranks = {
        "motion": _rank([p["motion"] for p in rows]),
        "bright": _rank(luma),
        "detail": _rank([p["detail"] for p in rows]),
        "beat": _rank([p["beat"] for p in rows]),
    }
    out = []
    for i, p in enumerate(rows):
        hue, sat, _ = colorsys.rgb_to_hsv(p["r"], p["g"], p["b"])
        out.append({
            "name": p["name"],
            **{k: round(v[i], 2) for k, v in ranks.items()},
            "colour": "white" if sat < 0.15 else _HUES[int(hue * 8 + 0.5) % 8],
            "saturation": round(sat, 2),
        })
    return out


def cues(sections: list[dict]) -> list[dict]:
    """The stretches that each get a visual: sections, long ones split up."""
    out = []
    for s in sections:
        length = s["end"] - s["start"]
        parts = max(1, round(length / _MAX_CUE_SEC + 0.25))
        for i in range(parts):
            out.append({
                **s,
                "start": round(s["start"] + length * i / parts, 3),
                "end": round(s["start"] + length * (i + 1) / parts, 3),
            })
    return out


# What each kind of section wants to look like: (motion, brightness) as ranks.
_TARGET = {
    "intro": (0.20, 0.30),
    "breakdown": (0.15, 0.40),
    "build": (0.55, 0.55),
    "groove": (0.60, 0.50),
    "drop": (0.95, 0.70),
    "outro": (0.15, 0.25),
}


def _pick(cue: dict, used: dict[str, int], rng: random.Random) -> str:
    motion, bright = _TARGET.get(cue["label"], _TARGET["groove"])
    motion = 0.7 * motion + 0.3 * cue["energy"]
    lively = cue["label"] in ("drop", "groove", "build")
    best, best_score = "", -1e9
    for p in catalogue():
        score = -abs(p["motion"] - motion) - 0.5 * abs(p["bright"] - bright)
        if lively:
            score += 0.3 * p["beat"]
        score -= 1.0 * used.get(p["name"], 0)  # don't repeat a look
        score += rng.uniform(0, 0.15)          # different tracks, different picks
        if score > best_score:
            best, best_score = p["name"], score
    return best


def _local_choice(cue: dict, index: int, used: dict[str, int], rng: random.Random) -> dict:
    label, energy = cue["label"], cue["energy"]
    preset = _pick(cue, used, rng)
    used[preset] = used.get(preset, 0) + 1
    side = 1 if index % 2 == 0 else -1
    return {
        "preset": preset,
        # Cut hard into a drop; ease into the quiet parts.
        "blend": {"drop": 0.4, "breakdown": 4.0, "outro": 5.0, "intro": 0.0}.get(label, 2.5),
        "intensity": 0.6 + 0.7 * energy + (0.2 if label == "drop" else 0.0),
        "zoom": {"build": 0.008, "breakdown": -0.003, "outro": -0.004}.get(label, 0.0),
        "spin": side * {"drop": 0.006, "groove": 0.003}.get(label, 0.0),
        "warp": {"build": 0.4, "drop": 0.2}.get(label, 0.0),
        "why": f"{label}: matched to its loudness and bass",
    }


def local_choices(cue_list: list[dict], seed: str) -> list[dict]:
    rng = random.Random(seed)
    used: dict[str, int] = {}
    return [_local_choice(c, i, used, rng) for i, c in enumerate(cue_list)]


class Unavailable(Exception):
    """Claude could not direct this track; `reason` says why."""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(detail or reason)
        self.reason = reason


_SYSTEM = """You are the visual director for a DJ app. Its visuals are MilkDrop presets \
shown behind the music. For one track at a time you decide which preset plays over each \
part of the song and how it is adjusted, so the picture follows the song's shape: calm \
where the song is calm, building where it builds, hitting hardest on the drops.

You never invent presets. You choose only from the catalogue below, by exact name.

Each catalogue row was measured by rendering the preset against a steady kick drum. \
The numbers are ranks from 0 to 1 within the catalogue:
- motion: how much the picture changes frame to frame (0 still, 1 frantic)
- bright: overall brightness
- detail: how much fine edge detail it has
- beat: how tightly its motion follows the kick
- colour and saturation: its dominant colour

For each cue (a stretch of the track, given in order) return one entry, in the same order:
- preset: exact catalogue name
- blend: seconds to cross-blend into it (0 to 8). Short for a hard cut on a drop, long to \
melt into a breakdown.
- intensity: how hard the picture reacts to beat and bass (0.3 to 1.6; 1 is normal)
- zoom: steady drift per frame, in (+) or out (-) (-0.02 to 0.02; 0 is none, 0.005 is clear)
- spin: steady rotation per frame (-0.02 to 0.02; 0 is none)
- warp: extra liquid distortion (0 to 1)
- why: a few words on the choice

Think about the track as a whole: give it an arc, keep colours related across neighbouring \
cues unless a contrast is the point, bring a preset back when the song brings a part back \
if that suits it, and avoid using one preset for unrelated parts. Section labels come from \
measured loudness and bass, so read the numbers too, not only the labels.

Catalogue:
"""

_SCHEMA = {
    "type": "object",
    "properties": {
        "cues": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "preset": {"type": "string"},
                    "blend": {"type": "number"},
                    "intensity": {"type": "number"},
                    "zoom": {"type": "number"},
                    "spin": {"type": "number"},
                    "warp": {"type": "number"},
                    "why": {"type": "string"},
                },
                "required": ["preset", "blend", "intensity", "zoom", "spin", "warp", "why"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["cues"],
    "additionalProperties": False,
}


def _system_prompt() -> str:
    # Byte-identical for every track, so the catalogue is cached between calls.
    rows = "\n".join(json.dumps(p, ensure_ascii=False, sort_keys=True) for p in catalogue())
    return _SYSTEM + rows


def _request(track: dict, cue_list: list[dict]) -> str:
    brief = {
        "title": track.get("title", ""),
        "artist": track.get("artist", ""),
        "bpm": track.get("bpm"),
        "key": track.get("key", ""),
        "duration_sec": track.get("duration"),
        "cues": [
            {"n": i + 1, "start": c["start"], "end": c["end"], "section": c["label"],
             "loudness": c["energy"], "bass": c["bass"], "brightness": c["bright"],
             "rise": c["rise"]}
            for i, c in enumerate(cue_list)
        ],
    }
    return ("Direct the visuals for this track. Return exactly one entry per cue, in order.\n"
            + json.dumps(brief, ensure_ascii=False))


def claude_choices(track: dict, cue_list: list[dict], client=None) -> list[dict]:
    """Ask Claude for the plan. Raises Unavailable with the reason if it can't."""
    try:
        import anthropic
    except ImportError as e:
        raise Unavailable("sdk-missing", str(e))
    try:
        client = client or anthropic.Anthropic()
        response = client.with_options(timeout=120.0, max_retries=1).messages.create(
            model=MODEL,
            max_tokens=16000,
            thinking={"type": "adaptive"},
            output_config={"effort": "medium", "format": {"type": "json_schema", "schema": _SCHEMA}},
            system=[{"type": "text", "text": _system_prompt(),
                     "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": _request(track, cue_list)}],
        )
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as e:
        raise Unavailable("no-credentials", str(e))
    except anthropic.RateLimitError as e:
        raise Unavailable("rate-limited", str(e))
    except anthropic.APIConnectionError as e:
        raise Unavailable("offline", str(e))
    except anthropic.APIStatusError as e:
        raise Unavailable("api-error", f"{e.status_code}: {e.message}")
    except TypeError as e:
        # The SDK raises this when it finds no key, token or sign-in at all.
        if "authentication" in str(e).lower():
            raise Unavailable("no-credentials", str(e))
        raise
    if response.stop_reason == "refusal":
        raise Unavailable("refused")
    if response.stop_reason == "max_tokens":
        raise Unavailable("bad-answer", "answer was cut off")
    text = next((b.text for b in response.content if b.type == "text"), "")
    try:
        answer = json.loads(text)["cues"]
    except (json.JSONDecodeError, KeyError, TypeError) as e:
        raise Unavailable("bad-answer", str(e))
    if not isinstance(answer, list) or not answer:
        raise Unavailable("bad-answer", "no cues in the answer")
    return answer


def _clamp(name: str, value, fallback: float) -> float:
    lo, hi = LIMITS[name]
    try:
        value = float(value)
    except (TypeError, ValueError):
        return fallback
    if value != value:  # NaN
        return fallback
    return round(min(hi, max(lo, value)), 4)


def finish(cue_list: list[dict], choices: list[dict], seed: str) -> list[dict]:
    """Merge choices into cues, keeping only what the app can actually show.

    Anything missing, out of range or naming a preset that isn't in the
    rotation is replaced by the local director's choice for that cue.
    """
    known = {p["name"] for p in catalogue()}
    backup = local_choices(cue_list, seed)
    out = []
    for i, cue in enumerate(cue_list):
        choice = choices[i] if i < len(choices) and isinstance(choices[i], dict) else {}
        safe = backup[i]
        ok = choice.get("preset") in known
        if not ok:
            choice = safe
        out.append({
            "start": cue["start"], "end": cue["end"], "label": cue["label"],
            "energy": cue["energy"], "bass": cue["bass"],
            "preset": choice["preset"],
            "blend": _clamp("blend", choice.get("blend"), safe["blend"]),
            **{k: _clamp(k, choice.get(k), _NEUTRAL[k]) for k in _NEUTRAL},
            "why": str(choice.get("why", ""))[:200],
            "by": "claude" if ok else "local",
        })
    return out


def make_plan(track: dict, sections: list[dict], use_claude: bool = True, client=None) -> dict:
    """The full plan for a track: Claude's if it can be had, otherwise local."""
    seed = str(track.get("id", ""))
    cue_list = cues(sections)
    source, reason, choices = "local", "", None
    if not cue_list:
        reason = "no-sections"
    elif use_claude:
        try:
            choices = claude_choices(track, cue_list, client)
            source = "claude"
        except Unavailable as e:
            reason = e.reason
        except Exception as e:  # never let the director break track loading
            reason = "error"
            print(f"[director] Claude plan failed: {type(e).__name__}: {e}")
    else:
        reason = "not-asked"
    if choices is None:
        choices = local_choices(cue_list, seed)
        plan_cues = finish(cue_list, choices, seed)
        for c in plan_cues:
            c["by"] = "local"
    else:
        plan_cues = finish(cue_list, choices, seed)
    return {
        "version": PLAN_VERSION,
        "source": source,
        "reason": reason,
        "model": MODEL if source == "claude" else "",
        "cues": plan_cues,
    }


_asked: set[str] = set()  # tracks Claude was already asked about in this run
_plan_locks: dict[str, threading.Lock] = {}
_plan_locks_guard = threading.Lock()


def plan_for(path: Path, track: dict, bars: list[float] | None = None,
             use_claude: bool = True) -> dict:
    """The saved plan for a track; see _plan_for. One build per track at a time,
    so two decks asking at once share one Claude call.

    With use_claude=False (background preparation after a download) a missing
    plan is made locally for free and any saved plan is returned as it is;
    Claude is only asked once somebody actually puts the visuals on AUTO.
    """
    with _plan_locks_guard:
        lock = _plan_locks.setdefault(str(path), threading.Lock())
    with lock:
        return _plan_for(path, track, bars, use_claude)


def _plan_for(path: Path, track: dict, bars: list[float] | None = None,
              use_claude: bool = True) -> dict:
    """The saved plan for a track's audio file, made (and saved) if needed.

    A locally made plan is upgraded to Claude's the next time the track is
    asked for, if the reason Claude wasn't used may have passed; that is tried
    once per run of the server so a missing connection doesn't slow every load.
    """
    cache = path.with_suffix(".visualplan.json")
    saved = None
    try:
        saved = json.loads(cache.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        pass
    current = (saved and saved.get("version") == PLAN_VERSION
               and saved.get("structure_version") == structure.STRUCTURE_VERSION)
    key = str(path)
    if current and (not use_claude or not (saved["source"] == "local"
                                           and saved["reason"] in RETRYABLE
                                           and key not in _asked)):
        return saved
    sections = saved["sections"] if current else structure.cached_sections(path, bars)
    if use_claude:
        _asked.add(key)
    plan = {
        **make_plan(track, sections, use_claude=use_claude),
        "structure_version": structure.STRUCTURE_VERSION,
        "sections": sections,
    }
    try:
        cache.write_text(json.dumps(plan), encoding="utf-8")
    except OSError:
        pass
    return plan
