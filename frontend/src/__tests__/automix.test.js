import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  AutoMix,
  isHarmonic,
  matchBpm,
  pickCueIn,
  computePhaseStart,
  pickTransitionTrigger,
  orderMixQueue,
} from "../automix.js";
import { Deck, createMeterTap } from "../engine.js";
import { encodeWavPCM16, planMixtapeTimeline } from "../mixtapeExport.js";

describe("matchBpm", () => {
  it("matches close BPMs directly", () => {
    const res = matchBpm(124, 120);
    expect(res.effectiveToBpm).toBe(120);
    expect(res.ratio).toBeCloseTo(124 / 120, 5);
    expect(res.canBeatmatch).toBe(true);
  });

  it("folds half-time / double-time BPMs", () => {
    const up = matchBpm(140, 70);
    expect(up.effectiveToBpm).toBe(140);
    expect(up.ratio).toBeCloseTo(1, 5);
    expect(up.canBeatmatch).toBe(true);

    const down = matchBpm(72, 140);
    expect(down.effectiveToBpm).toBe(70);
    expect(down.ratio).toBeCloseTo(72 / 70, 5);
    expect(down.canBeatmatch).toBe(true);
  });

  it("disables beatmatching when BPM ratio is out of range or missing", () => {
    expect(matchBpm(128, 95).canBeatmatch).toBe(false);
    expect(matchBpm(0, 120).canBeatmatch).toBe(false);
    expect(matchBpm(120, 0).canBeatmatch).toBe(false);
  });
});

describe("pickCueIn", () => {
  it("cues to Track B's own intro/beat instead of Track A's playhead", () => {
    const toDeck = {
      bars: [0.25, 2.25, 4.25],
      beats: [0.25, 0.75, 1.25],
    };
    const sections = [{ label: "intro", start: 0 }, { label: "drop", start: 16 }];
    expect(pickCueIn(toDeck, sections)).toBe(0.25);
  });

  it("skips overly long ambient intros (>32s) by cueing ~16s before next section", () => {
    const toDeck = {
      bars: [0, 8, 16, 24, 32, 40],
      beats: [0, 24, 24.5, 32],
    };
    const sections = [{ label: "intro", start: 0 }, { label: "groove", start: 40 }];
    expect(pickCueIn(toDeck, sections)).toBe(24);
  });
});

describe("computePhaseStart", () => {
  it("schedules start on the outgoing deck's next beat accounting for rate", () => {
    const fromDeck = {
      position: () => 10.0,
      rate: 1.25,
      beats: [9.5, 10.0, 10.5, 11.0],
    };
    const { when, beatTime } = computePhaseStart(fromDeck, 100);
    expect(beatTime).toBe(10.5);
    expect(when).toBeCloseTo(100 + 0.5 / 1.25, 5);
  });
});

describe("pickTransitionTrigger", () => {
  it("uses outro section when present and long enough", () => {
    const deck = { duration: 180, bpm: 120 };
    const sections = [{ label: "intro", start: 0 }, { label: "outro", start: 155 }];
    expect(pickTransitionTrigger(deck, sections, 8)).toBe(155);
  });

  it("falls back to end-minus-transition when no outro section exists", () => {
    const deck = { duration: 180, bpm: 120 };
    // 8 bars at 120 BPM = 16s; 180 - 16 - 2 = 162
    expect(pickTransitionTrigger(deck, null, 8)).toBe(162);
  });

  it("returns null for very short tracks", () => {
    expect(pickTransitionTrigger({ duration: 8, bpm: 120 }, null, 8)).toBeNull();
  });

  it("scales cleanly for 4, 8, and 16 bars with or without BPM", () => {
    const deck = { duration: 180, bpm: 120 };
    expect(pickTransitionTrigger(deck, null, 4)).toBe(170);  // 180 - 8 - 2
    expect(pickTransitionTrigger(deck, null, 8)).toBe(162);  // 180 - 16 - 2
    expect(pickTransitionTrigger(deck, null, 16)).toBe(146); // 180 - 32 - 2

    const noBpm = { duration: 180, bpm: 0 };
    expect(pickTransitionTrigger(noBpm, null, 4)).toBe(170);
    expect(pickTransitionTrigger(noBpm, null, 16)).toBe(146);
  });

  it("uses cueOutOverride when provided and clamps to duration - 4", () => {
    const deck = { duration: 180, bpm: 120 };
    const sections = [{ label: "outro", start: 155 }];
    expect(pickTransitionTrigger(deck, sections, 8, 120)).toBe(120);
    expect(pickTransitionTrigger(deck, sections, 8, 179)).toBe(176);
    expect(pickTransitionTrigger(deck, sections, 8, null)).toBe(155);
  });
});

describe("orderMixQueue", () => {
  it("greedily chains playable tracks by harmonic compatibility and octave-folded BPM", () => {
    const current = { id: "cur", size: 100, bpm: 124, camelot: "8A" };
    const tracks = [
      current,
      { id: "unplayable", size: 0, bpm: 124, camelot: "8A" },
      { id: "clash", size: 100, bpm: 95, camelot: "2B" },
      { id: "halfTime", size: 100, bpm: 62, camelot: "8B" }, // octave-folds to 124 BPM, harmonic with 8A
      { id: "nextStep", size: 100, bpm: 126, camelot: "9B" }, // harmonic with 8B (halfTime)
      { id: "farHarmonic", size: 100, bpm: 128, camelot: "10B" }, // harmonic with 9B (nextStep)
    ];

    const queue = orderMixQueue(tracks, current, new Set(), 6);
    expect(queue.map((t) => t.id)).toEqual(["halfTime", "nextStep", "farHarmonic", "clash"]);
  });

  it("starts from highest-energy playable track when currentTrack is null and respects limit", () => {
    const tracks = [
      { id: "low", size: 100, bpm: 120, camelot: "8A", energy: 0.3 },
      { id: "high", size: 100, bpm: 124, camelot: "9A", energy: 0.9 },
      { id: "mid", size: 100, bpm: 125, camelot: "9B", energy: 0.6 },
    ];
    const queue = orderMixQueue(tracks, null, new Set(), 2);
    expect(queue.map((t) => t.id)).toEqual(["high", "mid"]);
  });

  it("falls back to remaining tracks when no harmonic match exists or small library is exhausted", () => {
    const current = { id: "a", size: 100, bpm: 128, camelot: "1A" };
    const tracks = [
      current,
      { id: "b", size: 100, bpm: 90, camelot: "7B" },
      { id: "c", size: 100, bpm: 100, camelot: "5B" },
    ];
    // Even with b excluded and no harmonic matches, c is picked first, then b as fallback
    const queue = orderMixQueue(tracks, current, new Set(["b"]), 2);
    expect(queue.map((t) => t.id)).toEqual(["c", "b"]);
  });
});

describe("AutoMix", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function makeGain() {
    return {
      gain: {
        setTargetAtTime: vi.fn(),
        setValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
      },
    };
  }

  function makeDeck(overrides = {}) {
    return {
      buffer: {},
      playing: false,
      duration: 180,
      bpm: 120,
      rate: 1,
      camelot: "8A",
      keyLock: false,
      beats: [0, 0.5, 1.0, 1.5, 120.0, 120.5, 121.0],
      bars: [0, 2.0, 120.0],
      position: vi.fn(() => 120.0),
      seek: vi.fn(),
      play: vi.fn(function () { this.playing = true; }),
      pause: vi.fn(function () { this.playing = false; }),
      setRate: vi.fn(function (r) { this.rate = r; }),
      setKeyLock: vi.fn(async function (on) { this.keyLock = on; return on; }),
      setEQ: vi.fn(),
      setFilter: vi.fn(),
      stems: null,
      stemValues: {},
      setStemVolume: vi.fn(function (name, val) { this.stemValues[name] = val; }),
      ...overrides,
    };
  }

  it("returns false when preconditions are not met", async () => {
    const ctx = { currentTime: 10 };
    const from = makeDeck({ playing: false });
    const to = makeDeck({ buffer: null });
    const am = new AutoMix(ctx, [from, to], [makeGain(), makeGain()], vi.fn(), vi.fn(), vi.fn());
    expect(await am.start(0, 8)).toBe(false);
    expect(am.active).toBe(false);
  });

  it("cues incoming deck to its own beat, schedules phase-locked play, swaps bass, and cleans up", async () => {
    const ctx = { currentTime: 10 };
    const from = makeDeck({ playing: true, bpm: 120, camelot: "8A" });
    const to = makeDeck({ playing: false, bpm: 124, camelot: "8B" });
    const gains = [makeGain(), makeGain()];
    const onCross = vi.fn();
    const onInfo = vi.fn();
    const onDone = vi.fn();
    const onEq = vi.fn();

    const am = new AutoMix(ctx, [from, to], gains, onCross, onInfo, onDone, onEq);
    const ok = await am.start(0, { bars: 8, style: "bass-swap" });
    expect(ok).toBe(true);
    expect(isHarmonic("8A", "8B")).toBe(true);

    // Track B must cue to its own start (0), not Track A's playhead (120.0)
    expect(to.seek).toHaveBeenCalledWith(0);
    // Phase-locked start on Track A's next beat (120.5 -> +0.5s at ctx.currentTime 10)
    expect(to.play).toHaveBeenCalledWith(10.5);
    // Bass-swap cuts incoming low EQ initially
    expect(to.setEQ).toHaveBeenCalledWith("low", -18, 10.5, 0.01);
    expect(onEq).toHaveBeenCalledWith(1, "low", -18);

    // Advance past completion (~16.6s)
    ctx.currentTime = 27;
    vi.advanceTimersByTime(17000);

    expect(from.pause).toHaveBeenCalled();
    expect(to.setRate).toHaveBeenLastCalledWith(1);
    expect(from.setEQ).toHaveBeenLastCalledWith("low", 0, 27, 0.02);
    expect(to.setEQ).toHaveBeenLastCalledWith("low", 0, 27, 0.02);
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ from: 0, to: 1, harmonic: true }));
    expect(am.active).toBe(false);
  });

  it("resets EQ and filter if stopped mid-mix", async () => {
    const ctx = { currentTime: 5 };
    const from = makeDeck({ playing: true });
    const to = makeDeck({ playing: false });
    const am = new AutoMix(ctx, [from, to], [makeGain(), makeGain()], vi.fn(), vi.fn(), vi.fn(), vi.fn());
    await am.start(0, { bars: 8, style: "bass-swap" });
    am.stop();
    expect(am.active).toBe(false);
    expect(to.setEQ).toHaveBeenLastCalledWith("low", 0, 5, 0.02);
    expect(from.setFilter).toHaveBeenLastCalledWith(0);
  });

  it("executes vocal-swap when both decks have stems loaded and resets stems on completion", async () => {
    const ctx = { currentTime: 10 };
    const from = makeDeck({
      playing: true,
      bpm: 120,
      stems: { vocals: {}, drums: {}, bass: {}, other: {} },
    });
    const to = makeDeck({
      playing: false,
      bpm: 120,
      stems: { vocals: {}, instrumental: {} },
    });
    const onInfo = vi.fn();
    const onDone = vi.fn();
    const onEq = vi.fn();
    const onProgress = vi.fn();

    const am = new AutoMix(ctx, [from, to], [makeGain(), makeGain()], vi.fn(), onInfo, onDone, onEq, onProgress);
    const ok = await am.start(0, { bars: 8, style: "vocal-swap" });
    expect(ok).toBe(true);
    expect(onInfo).toHaveBeenCalledWith(expect.objectContaining({ style: "vocal-swap" }));

    // Bass-swap low EQ cut on incoming deck at start (when = 10.5, duration = 16s)
    expect(to.setEQ).toHaveBeenCalledWith("low", -18, 10.5, 0.01);
    expect(to.stemValues.vocals).toBe(0);

    // t = 0.175 -> cur = 10.5 + 2.8 = 13.3: outgoing vocals half faded, incoming vocals still 0
    ctx.currentTime = 13.3;
    vi.advanceTimersByTime(50);
    expect(from.stemValues.vocals).toBeCloseTo(0.5, 2);
    expect(to.stemValues.vocals).toBe(0);

    // t = 0.40 -> cur = 10.5 + 6.4 = 16.9: outgoing vocals muted, incoming vocals still 0
    ctx.currentTime = 16.9;
    vi.advanceTimersByTime(50);
    expect(from.stemValues.vocals).toBe(0);
    expect(to.stemValues.vocals).toBe(0);

    // t = 0.70 -> cur = 10.5 + 11.2 = 21.7: incoming vocals halfway up
    ctx.currentTime = 21.7;
    vi.advanceTimersByTime(50);
    expect(from.stemValues.vocals).toBe(0);
    expect(to.stemValues.vocals).toBeCloseTo(0.5, 2);

    // t = 0.90 -> cur = 10.5 + 14.4 = 24.9: incoming vocals at full
    ctx.currentTime = 24.9;
    vi.advanceTimersByTime(50);
    expect(to.stemValues.vocals).toBe(1);

    // Advance past completion: all stems reset to 1, onProgress(null) emitted
    ctx.currentTime = 27;
    vi.advanceTimersByTime(17000);
    expect(from.stemValues).toEqual({ vocals: 1, drums: 1, bass: 1, other: 1 });
    expect(to.stemValues).toEqual({ vocals: 1, instrumental: 1 });
    expect(onProgress).toHaveBeenLastCalledWith(null);
    expect(onDone).toHaveBeenCalled();
  });

  it("resets stem volumes and emits onProgress(null) when vocal-swap is stopped mid-mix", async () => {
    const ctx = { currentTime: 10 };
    const from = makeDeck({ playing: true, stems: { vocals: {}, drums: {} } });
    const to = makeDeck({ playing: false, stems: { vocals: {}, drums: {} } });
    const onProgress = vi.fn();

    const am = new AutoMix(ctx, [from, to], [makeGain(), makeGain()], vi.fn(), vi.fn(), vi.fn(), vi.fn(), onProgress);
    await am.start(0, { bars: 8, style: "vocal-swap" });

    ctx.currentTime = 16.9;
    vi.advanceTimersByTime(50);
    expect(from.stemValues.vocals).toBe(0);
    expect(to.stemValues.vocals).toBe(0);

    am.stop();
    expect(from.stemValues).toEqual({ vocals: 1, drums: 1 });
    expect(to.stemValues).toEqual({ vocals: 1, drums: 1 });
    expect(onProgress).toHaveBeenLastCalledWith(null);
  });

  it("falls back to bass-swap when vocal-swap is requested without stems on both decks", async () => {
    const ctx = { currentTime: 10 };
    const from = makeDeck({ playing: true, stems: { vocals: {}, drums: {} } });
    const to = makeDeck({ playing: false, stems: null });
    const onInfo = vi.fn();
    const onProgress = vi.fn();

    const am = new AutoMix(ctx, [from, to], [makeGain(), makeGain()], vi.fn(), onInfo, vi.fn(), vi.fn(), onProgress);
    const ok = await am.start(0, { bars: 8, style: "vocal-swap" });
    expect(ok).toBe(true);
    expect(onInfo).toHaveBeenCalledWith(expect.objectContaining({ style: "bass-swap" }));
    expect(to.setEQ).toHaveBeenCalledWith("low", -18, 10.5, 0.01);
    expect(from.setStemVolume).not.toHaveBeenCalled();
    expect(to.setStemVolume).not.toHaveBeenCalled();

    ctx.currentTime = 14.5;
    vi.advanceTimersByTime(50);
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ style: "bass-swap" }));
  });

  it("emits onProgress across cue, blend, swap, and finish phases and null on completion", async () => {
    const ctx = { currentTime: 10 };
    const from = makeDeck({ playing: true, bpm: 120 });
    const to = makeDeck({ playing: false, bpm: 120 });
    const onProgress = vi.fn();

    const am = new AutoMix(ctx, [from, to], [makeGain(), makeGain()], vi.fn(), vi.fn(), vi.fn(), null, onProgress);
    await am.start(0, { bars: 8, style: "bass-swap" });

    // before when=10.5 -> cue
    ctx.currentTime = 10.2;
    vi.advanceTimersByTime(50);
    expect(onProgress).toHaveBeenLastCalledWith({
      progress: 0,
      bar: 1,
      totalBars: 8,
      phase: "cue",
      style: "bass-swap",
    });

    // t = 0.25 -> blend, bar 3
    ctx.currentTime = 10.5 + 4;
    vi.advanceTimersByTime(50);
    expect(onProgress).toHaveBeenLastCalledWith({
      progress: 0.25,
      bar: 3,
      totalBars: 8,
      phase: "blend",
      style: "bass-swap",
    });

    // t = 0.5 -> swap, bar 5
    ctx.currentTime = 10.5 + 8;
    vi.advanceTimersByTime(50);
    expect(onProgress).toHaveBeenLastCalledWith({
      progress: 0.5,
      bar: 5,
      totalBars: 8,
      phase: "swap",
      style: "bass-swap",
    });

    // t = 0.875 -> finish, bar 8
    ctx.currentTime = 10.5 + 14;
    vi.advanceTimersByTime(50);
    expect(onProgress).toHaveBeenLastCalledWith({
      progress: 0.875,
      bar: 8,
      totalBars: 8,
      phase: "finish",
      style: "bass-swap",
    });

    ctx.currentTime = 27;
    vi.advanceTimersByTime(17000);
    expect(onProgress).toHaveBeenLastCalledWith(null);
  });

  it("resolves style 'auto' to vocal-swap, bass-swap, or filter based on stems and beatmatch", async () => {
    // 1) Both decks have stems -> vocal-swap
    const ctx1 = { currentTime: 10 };
    const from1 = makeDeck({ playing: true, bpm: 120, stems: { vocals: {}, drums: {} } });
    const to1 = makeDeck({ playing: false, bpm: 120, stems: { vocals: {}, instrumental: {} } });
    const onInfo1 = vi.fn();
    const onProgress1 = vi.fn();
    const am1 = new AutoMix(ctx1, [from1, to1], [makeGain(), makeGain()], vi.fn(), onInfo1, vi.fn(), null, onProgress1);
    await am1.start(0, { bars: 4, style: "auto" });
    expect(onInfo1).toHaveBeenCalledWith(expect.objectContaining({ style: "vocal-swap", bars: 4 }));
    ctx1.currentTime = 12.5;
    vi.advanceTimersByTime(50);
    expect(onProgress1).toHaveBeenLastCalledWith(expect.objectContaining({ style: "vocal-swap", totalBars: 4 }));
    am1.stop();

    // 2) No stems, beatmatchable -> bass-swap
    const ctx2 = { currentTime: 10 };
    const from2 = makeDeck({ playing: true, bpm: 120 });
    const to2 = makeDeck({ playing: false, bpm: 124 });
    const onInfo2 = vi.fn();
    const onProgress2 = vi.fn();
    const am2 = new AutoMix(ctx2, [from2, to2], [makeGain(), makeGain()], vi.fn(), onInfo2, vi.fn(), null, onProgress2);
    await am2.start(0, { bars: 16, style: "auto" });
    expect(onInfo2).toHaveBeenCalledWith(expect.objectContaining({ style: "bass-swap", bars: 16 }));
    ctx2.currentTime = 14.5;
    vi.advanceTimersByTime(50);
    expect(onProgress2).toHaveBeenLastCalledWith(expect.objectContaining({ style: "bass-swap", totalBars: 16 }));
    am2.stop();

    // 3) No stems, wide BPM gap (not beatmatchable) -> filter
    const ctx3 = { currentTime: 10 };
    const from3 = makeDeck({ playing: true, bpm: 128 });
    const to3 = makeDeck({ playing: false, bpm: 92 });
    const onInfo3 = vi.fn();
    const onProgress3 = vi.fn();
    const am3 = new AutoMix(ctx3, [from3, to3], [makeGain(), makeGain()], vi.fn(), onInfo3, vi.fn(), null, onProgress3);
    await am3.start(0, { bars: 8, style: "auto" });
    expect(onInfo3).toHaveBeenCalledWith(expect.objectContaining({ style: "filter", canBeatmatch: false }));
    ctx3.currentTime = 12.0;
    vi.advanceTimersByTime(50);
    expect(onProgress3).toHaveBeenLastCalledWith(expect.objectContaining({ style: "filter" }));
    expect(from3.setFilter).toHaveBeenCalled();
    expect(to3.setFilter).toHaveBeenCalled();
    am3.stop();
  });

  it("uses explicit cueIn override in AutoMix.start instead of pickCueIn", async () => {
    const ctx = { currentTime: 10 };
    const from = makeDeck({ playing: true, bpm: 120 });
    const to = makeDeck({ playing: false, bpm: 120, bars: [0, 2, 4] });
    const am = new AutoMix(ctx, [from, to], [makeGain(), makeGain()], vi.fn(), vi.fn(), vi.fn());
    const ok = await am.start(0, { bars: 8, style: "bass-swap", cueIn: 14.5 });
    expect(ok).toBe(true);
    expect(to.seek).toHaveBeenCalledWith(14.5);
    am.stop();
  });
});

describe("createMeterTap", () => {
  it("configures an AnalyserNode and returns normalized mix RMS and <150Hz kick energy", () => {
    const analyser = {
      fftSize: 2048,
      smoothingTimeConstant: 0.8,
      get frequencyBinCount() { return this.fftSize / 2; },
      getFloatTimeDomainData: vi.fn((arr) => {
        arr.fill(0.5); // RMS of constant 0.5 is 0.5
      }),
      getByteFrequencyData: vi.fn((arr) => {
        arr.fill(0);
        // sampleRate=16000, fftSize=256 => binHz=62.5 => <150Hz bins are 0, 1, 2
        arr[0] = 255;
        arr[1] = 127;
        arr[2] = 0;
        arr[10] = 255; // high frequency, must be ignored for kick
      }),
    };
    const ctx = {
      sampleRate: 16000,
      createAnalyser: vi.fn(() => analyser),
    };
    const sourceNode = { connect: vi.fn() };

    const tap = createMeterTap(ctx, sourceNode);
    expect(ctx.createAnalyser).toHaveBeenCalledTimes(1);
    expect(analyser.fftSize).toBe(256);
    expect(analyser.smoothingTimeConstant).toBe(0.75);
    expect(sourceNode.connect).toHaveBeenCalledWith(analyser);

    const levels = tap.getLevels();
    expect(levels.mix).toBeCloseTo(0.5, 5);
    expect(levels.kick).toBeCloseTo((255 + 127 + 0) / (3 * 255), 5);
  });

  it("clamps levels to 0..1 and handles silence", () => {
    const analyser = {
      fftSize: 256,
      smoothingTimeConstant: 0.75,
      frequencyBinCount: 128,
      getFloatTimeDomainData: vi.fn((arr) => { arr.fill(0); }),
      getByteFrequencyData: vi.fn((arr) => { arr.fill(0); }),
    };
    const ctx = { sampleRate: 44100, createAnalyser: () => analyser };
    const tap = createMeterTap(ctx, { connect: vi.fn() });
    expect(tap.getLevels()).toEqual({ mix: 0, kick: 0 });
  });
});

describe("mixtapeExport", () => {
  it("planMixtapeTimeline computes continuous overlaps and applies per-pair recipe overrides", () => {
    expect(planMixtapeTimeline([])).toEqual({ items: [], totalDuration: 0 });

    const tracksMeta = [
      { id: "a", duration: 120, bpm: 120, camelot: "8A" },
      { id: "b", duration: 120, bpm: 120, camelot: "8B" },
      { id: "c", duration: 120, bpm: 88, camelot: "2B" },
    ];
    const recipes = {
      "a->b": { style: "filter", bars: 4, cue_out: 90, cue_in: 12 },
    };

    const plan = planMixtapeTimeline(tracksMeta, { bars: 8, style: "auto", recipes });
    expect(plan.items).toHaveLength(3);

    // Track A -> Track B uses recipe: cue_out=90, 4 bars @ 120 BPM = 8s overlap, filter style
    expect(plan.items[0].startTime).toBe(0);
    expect(plan.items[0].fadeOutStart).toBe(90);
    expect(plan.items[0].fadeOutDuration).toBe(8);
    expect(plan.items[0].outStyle).toBe("filter");
    expect(plan.items[0].endTime).toBe(98);

    expect(plan.items[1].startTime).toBe(90);
    expect(plan.items[1].cueIn).toBe(12);
    expect(plan.items[1].fadeInDuration).toBe(8);
    expect(plan.items[1].inStyle).toBe("filter");

    // Track B -> Track C has wide BPM gap (120 vs 88) -> auto resolves to "filter", 8s max non-beatmatch overlap
    expect(plan.items[2].inStyle).toBe("filter");
    expect(plan.items[2].fadeInDuration).toBe(8);
    expect(plan.totalDuration).toBeGreaterThan(200);
  });

  it("encodeWavPCM16 encodes stereo Float32 AudioBuffer into valid 16-bit PCM WAV Blob", async () => {
    const ch0 = new Float32Array([-1, 0, 0.5, 1]);
    const ch1 = new Float32Array([1, -0.5, 0, -1]);
    const fakeBuf = {
      numberOfChannels: 2,
      sampleRate: 44100,
      length: 4,
      getChannelData: (ch) => (ch === 0 ? ch0 : ch1),
    };

    const blob = encodeWavPCM16(fakeBuf);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("audio/wav");

    const arr = await blob.arrayBuffer();
    const expectedDataBytes = 4 * 2 * 2; // 4 frames * 2 ch * 2 bytes
    expect(arr.byteLength).toBe(44 + expectedDataBytes);

    const view = new DataView(arr);
    const ascii = (off, len) => String.fromCharCode(...new Uint8Array(arr, off, len));
    expect(ascii(0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + expectedDataBytes);
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1);      // PCM
    expect(view.getUint16(22, true)).toBe(2);      // stereo
    expect(view.getUint32(24, true)).toBe(44100);  // sampleRate
    expect(view.getUint16(34, true)).toBe(16);     // bitsPerSample
    expect(ascii(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(expectedDataBytes);

    // Interleaved samples: frame 0 = (-1, 1) -> (-32768, 32767)
    expect(view.getInt16(44, true)).toBe(-32768);
    expect(view.getInt16(46, true)).toBe(32767);
    // frame 1 = (0, -0.5) -> (0, -16384)
    expect(view.getInt16(48, true)).toBe(0);
    expect(view.getInt16(50, true)).toBe(-16384);
    // frame 2 = (0.5, 0) -> (16384, 0)
    expect(view.getInt16(52, true)).toBe(16384);
    expect(view.getInt16(54, true)).toBe(0);
    // frame 3 = (1, -1) -> (32767, -32768)
    expect(view.getInt16(56, true)).toBe(32767);
    expect(view.getInt16(58, true)).toBe(-32768);
  });
});

describe("Deck hold-to-trigger FX", () => {
  it("engages and releases echo-out, hpf-sweep, loop-4, and bass-drop", () => {
    const mockDeck = {
      setEcho: vi.fn(),
      setFilter: vi.fn(),
      setLoop: vi.fn(),
      clearLoop: vi.fn(),
      setEQ: vi.fn(),
    };

    Deck.prototype.engageHoldFx.call(mockDeck, "echo-out");
    expect(mockDeck.setEcho).toHaveBeenCalledWith(0.78);
    Deck.prototype.releaseHoldFx.call(mockDeck, "echo-out");
    expect(mockDeck.setEcho).toHaveBeenCalledWith(0);

    Deck.prototype.engageHoldFx.call(mockDeck, "hpf-sweep");
    expect(mockDeck.setFilter).toHaveBeenCalledWith(0.58);
    Deck.prototype.releaseHoldFx.call(mockDeck, "hpf-sweep");
    expect(mockDeck.setFilter).toHaveBeenCalledWith(0);

    Deck.prototype.engageHoldFx.call(mockDeck, "loop-4");
    expect(mockDeck.setLoop).toHaveBeenCalledWith(4);
    Deck.prototype.releaseHoldFx.call(mockDeck, "loop-4");
    expect(mockDeck.clearLoop).toHaveBeenCalledTimes(1);

    Deck.prototype.engageHoldFx.call(mockDeck, "bass-drop");
    expect(mockDeck.setEQ).toHaveBeenCalledWith("low", -24, null, 0.015);
    Deck.prototype.releaseHoldFx.call(mockDeck, "bass-drop");
    expect(mockDeck.setEQ).toHaveBeenCalledWith("low", 0, null, 0.02);
  });
});
