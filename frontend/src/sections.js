// What the song's sections (backend/structure.py) mean for mixing.
//
// The backend cuts each track into intro, build, drop, breakdown, groove and
// outro. These helpers turn that into what a DJ uses: colours for the
// waveform, hot cues at the parts worth jumping to, and where to start the
// other deck so the mix lands on the music rather than on a stopwatch.

import { isCompatible } from "./camelot.js";

// Loud parts warm, quiet parts cool; the plain middle of a song stays quiet.
export const SECTION_COLORS = {
  intro: "rgb(139, 156, 194)",
  build: "rgb(255, 184, 77)",
  drop: "rgb(255, 45, 149)",
  breakdown: "rgb(80, 150, 255)",
  groove: "rgb(132, 104, 255)",
  outro: "rgb(139, 156, 194)",
};

// The section that contains `pos` (seconds), or null.
export function sectionAt(sections, pos) {
  if (!sections?.length) return null;
  let found = null;
  for (const s of sections) {
    if (s.start <= pos) found = s;
    else break;
  }
  return found;
}

// Hot cue pads for a fresh track: every section start after the opening one
// (CUE already returns to 0:00), the drops, builds and breakdowns first when
// there are more starts than pads, kept in song order on the pads.
const PRIORITY = { drop: 0, build: 1, breakdown: 2, groove: 3, outro: 4, intro: 5 };

export function autoCues(sections, pads = 8) {
  const starts = (sections || []).slice(1).filter((s) => s.start > 0.5);
  const chosen = [...starts]
    .sort((a, b) => (PRIORITY[a.label] ?? 9) - (PRIORITY[b.label] ?? 9) || a.start - b.start)
    .slice(0, pads)
    .sort((a, b) => a.start - b.start);
  const cues = {};
  chosen.forEach((s, i) => { cues[i] = s.start; });
  return cues;
}

// Where the outgoing track's ending begins: its outro, or failing that its
// last section, as long as that leaves something to mix into.
function exitPoint(sections) {
  if (!sections?.length) return null;
  const outro = [...sections].reverse().find((s) => s.label === "outro");
  const last = outro || sections[sections.length - 1];
  return last.start > 0 ? last.start : null;
}

// Suggestions for bringing `next` in over `lead`. Times are in the lead
// track's own seconds (what its waveform shows), and tempo is accounted for:
// `rate` is each deck's playback speed.
//
//   blendAt: press play on the next deck when the lead reaches its outro,
//            so the two endings and openings overlap.
//   dropAt:  press play here instead so the next track's first drop hits
//            exactly as the lead's outro begins.
//   keys:    "match", "clash", or null when a key is unknown.
// A suggestion already behind the lead's playhead is left out.
export function mixPoints({ lead, next }) {
  const out = { blendAt: null, dropAt: null, dropLabel: null, keys: null };
  if (lead?.camelot && next?.camelot) {
    out.keys = isCompatible(lead.camelot, next.camelot) ? "match" : "clash";
  }
  const exit = exitPoint(lead?.sections);
  if (exit == null) return out;
  const pos = lead.pos ?? 0;
  if (exit > pos) out.blendAt = exit;
  // A track that opens on its drop gains nothing over the plain blend, so
  // aim for the first drop the track builds up to.
  const drop = (next?.sections || []).find((s) => s.label === "drop" && s.start > 0.5);
  if (drop) {
    // Real seconds until the next deck's drop, in the lead track's time.
    const until = (drop.start / (next.rate || 1)) * (lead.rate || 1);
    const at = exit - until;
    if (at > pos) { out.dropAt = at; out.dropLabel = drop.start; }
  }
  return out;
}
