// Follows a track's visual plan while it plays.
//
// The backend makes one plan per track (backend/director.py): the song cut
// into its sections, and for each one a preset from the rotation, how long to
// blend into it, and a few adjustments. Claude makes the plan when it can be
// reached; a local planner makes it otherwise. Either way the plan is the same
// shape, and this follows it: at each frame it finds the cue the lead deck is
// in, says when the preset should change, and eases the adjustments in.

import { mix } from "./mixState.js";

const NEUTRAL = { gain: 1, zoom: 0, spin: 0, warp: 0 };
const EASE = 0.04;       // share of the remaining distance covered per frame
const JUMP_BLEND = 1.5;  // blend when the cue changes by seeking or a deck swap

// Index of the cue that contains `pos` (seconds into the track), or -1.
export function cueIndex(cues, pos) {
  if (!cues?.length) return -1;
  let lo = 0, hi = cues.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (cues[m].start <= pos) lo = m; else hi = m - 1;
  }
  return lo;
}

export class Director {
  constructor() {
    this.at = null; // { trackId, index } of the cue now showing
  }

  // Call once per frame. `plan` is the lead deck's plan (or null), `pos` its
  // position in seconds. Returns { preset, blend } when the visual should
  // change now, otherwise null. With no plan it lets the adjustments relax.
  update({ plan, trackId, pos }) {
    const index = plan?.trackId === trackId ? cueIndex(plan.cues, pos) : -1;
    const cue = index >= 0 ? plan.cues[index] : null;
    const want = cue
      ? { gain: cue.intensity, zoom: cue.zoom, spin: cue.spin, warp: cue.warp }
      : NEUTRAL;
    for (const k in want) mix[k] += (want[k] - mix[k]) * EASE;

    if (!cue) { this.at = null; return null; }
    const was = this.at;
    if (was && was.trackId === trackId && was.index === index) return null;
    this.at = { trackId, index };
    // The planned blend is timed for the song running into this cue. Arriving
    // any other way (seek, deck swap, visuals just switched on) blends plainly.
    const ranIn = was && was.trackId === trackId && was.index === index - 1;
    return { preset: cue.preset, blend: ranIn ? cue.blend : JUMP_BLEND };
  }

  get following() {
    return this.at !== null;
  }
}
