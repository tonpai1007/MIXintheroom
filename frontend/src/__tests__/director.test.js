import { beforeEach, describe, expect, it } from "vitest";
import { Director, cueIndex } from "../director.js";
import { mix } from "../mixState.js";

const cue = (start, end, preset, extra = {}) => ({
  start, end, preset, blend: 3, intensity: 1.4, zoom: 0.01, spin: 0, warp: 0.5, ...extra,
});
const plan = {
  trackId: "t1",
  cues: [cue(0, 20, "Calm", { blend: 0 }), cue(20, 40, "Build", { blend: 2.5 }), cue(40, 80, "Drop", { blend: 0.4 })],
};

describe("cueIndex", () => {
  it("finds the cue containing a position", () => {
    expect(cueIndex(plan.cues, 0)).toBe(0);
    expect(cueIndex(plan.cues, 19.99)).toBe(0);
    expect(cueIndex(plan.cues, 20)).toBe(1);
    expect(cueIndex(plan.cues, 79)).toBe(2);
  });

  it("holds the last cue past the end and the first before the start", () => {
    expect(cueIndex(plan.cues, 500)).toBe(2);
    expect(cueIndex(plan.cues, -3)).toBe(0);
  });

  it("is -1 without cues", () => {
    expect(cueIndex([], 4)).toBe(-1);
    expect(cueIndex(undefined, 4)).toBe(-1);
  });
});

describe("Director", () => {
  let d;
  beforeEach(() => {
    d = new Director();
    Object.assign(mix, { gain: 1, zoom: 0, spin: 0, warp: 0 });
  });

  it("changes the visual once when a cue starts, not every frame", () => {
    expect(d.update({ plan, trackId: "t1", pos: 1 })).toEqual({ preset: "Calm", blend: 1.5 });
    expect(d.update({ plan, trackId: "t1", pos: 2 })).toBeNull();
    expect(d.following).toBe(true);
  });

  it("uses the planned blend when the song runs into the next cue", () => {
    d.update({ plan, trackId: "t1", pos: 19 });
    expect(d.update({ plan, trackId: "t1", pos: 20.1 })).toEqual({ preset: "Build", blend: 2.5 });
    expect(d.update({ plan, trackId: "t1", pos: 40.1 })).toEqual({ preset: "Drop", blend: 0.4 });
  });

  it("blends plainly after a seek past a cue", () => {
    d.update({ plan, trackId: "t1", pos: 1 });
    expect(d.update({ plan, trackId: "t1", pos: 50 })).toEqual({ preset: "Drop", blend: 1.5 });
  });

  it("ignores a plan for another track", () => {
    expect(d.update({ plan, trackId: "other", pos: 1 })).toBeNull();
    expect(d.following).toBe(false);
  });

  it("eases the adjustments toward the cue instead of jumping", () => {
    d.update({ plan, trackId: "t1", pos: 50 });
    expect(mix.gain).toBeGreaterThan(1);
    expect(mix.gain).toBeLessThan(1.4);
    for (let i = 0; i < 400; i++) d.update({ plan, trackId: "t1", pos: 50 });
    expect(mix.gain).toBeCloseTo(1.4, 3);
    expect(mix.warp).toBeCloseTo(0.5, 3);
  });

  it("relaxes the adjustments with no plan", () => {
    mix.gain = 1.5;
    for (let i = 0; i < 400; i++) d.update({ plan: null, trackId: "t1", pos: 3 });
    expect(mix.gain).toBeCloseTo(1, 3);
  });
});
