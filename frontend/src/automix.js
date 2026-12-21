// AutoMix: beat-aligned automatic transitions between two decks.
// - checks Camelot compatibility before mixing
// - octave-folds BPM (half/double time) and pitch-syncs with key-lock
// - cues the incoming deck to its intro/beat (never the outgoing playhead)
// - schedules playback on the outgoing deck's next beat (phase-locked)
// - ramps an equal-power crossfade with bass-swap EQ, filter sweep, and tempo glide

export function isHarmonic(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const na = parseInt(a.slice(0, -1), 10), nb = parseInt(b.slice(0, -1), 10);
  const la = a.slice(-1), lb = b.slice(-1);
  if (!na || !nb) return false;
  if (na === nb && la !== lb) return true;        // relative major/minor
  if (la === lb && (Math.abs(na - nb) === 1 || Math.abs(na - nb) === 11)) return true;
  return false;                                   // neighboring keys / wrap
}

export function matchBpm(fromBpm, toBpm) {
  if (!fromBpm || !toBpm) {
    return { effectiveToBpm: toBpm || 0, ratio: 1, canBeatmatch: false };
  }
  const candidates = [toBpm, toBpm * 2, toBpm * 0.5];
  let effectiveToBpm = toBpm;
  let bestDiff = Infinity;
  for (const c of candidates) {
    const diff = Math.abs(fromBpm - c);
    if (diff < bestDiff) {
      bestDiff = diff;
      effectiveToBpm = c;
    }
  }
  const ratio = fromBpm / effectiveToBpm;
  const canBeatmatch = ratio >= 0.85 && ratio <= 1.18;
  return { effectiveToBpm, ratio, canBeatmatch };
}

export function pickCueIn(toDeck, toSections) {
  let target = 0;
  if (toSections?.length) {
    const first = toSections[0];
    if (first.label === "intro" && toSections[1] && toSections[1].start > 32) {
      target = Math.max(0, toSections[1].start - 16);
    } else {
      target = Math.max(0, first.start || 0);
    }
  }

  const bars = toDeck?.bars || [];
  if (bars.length) {
    const bar = bars.find((b) => b >= target - 0.05 && b <= target + 4);
    if (bar != null) return bar;
  }

  const beats = toDeck?.beats || [];
  if (beats.length) {
    const beat = beats.find((b) => b >= target - 0.05);
    if (beat != null) return beat;
  }

  return target;
}

export function computePhaseStart(fromDeck, now) {
  const pos = fromDeck.position();
  const rate = fromDeck.rate || 1;
  const beats = fromDeck.beats || [];
  const beat = beats.find((b) => b > pos + 0.06 * rate);
  if (beat != null) {
    const dt = Math.min(2.0, (beat - pos) / rate);
    return { when: now + dt, beatTime: beat };
  }
  return { when: now + 0.05, beatTime: pos };
}

export function pickTransitionTrigger(fromDeck, fromSections, bars = 8, cueOutOverride = null) {
  if (!fromDeck?.duration || fromDeck.duration < 12) return null;
  const maxT = Math.max(0, fromDeck.duration - 4);
  if (typeof cueOutOverride === "number" && Number.isFinite(cueOutOverride) && cueOutOverride > 0) {
    return Math.max(0, Math.min(maxT, cueOutOverride));
  }
  const safeBars = Number.isFinite(bars) && bars > 0 ? bars : 8;
  const estDur = fromDeck.bpm ? (60 / fromDeck.bpm) * 4 * safeBars : safeBars * 2;
  const outro = [...(fromSections || [])].reverse().find((s) => s.label === "outro" && s.start > 0);
  let trigger = outro && fromDeck.duration - outro.start >= 6
    ? outro.start
    : Math.max(0, fromDeck.duration - estDur - 2);
  const minT = fromDeck.duration * 0.3;
  trigger = Math.max(minT, Math.min(maxT, trigger));
  return trigger;
}

function trackEnergy(track) {
  if (typeof track?.energy === "number" && Number.isFinite(track.energy)) return track.energy;
  if (typeof track?.rms_db === "number" && Number.isFinite(track.rms_db)) return track.rms_db;
  return -Infinity;
}

function scoreMixTransition(fromTrack, toTrack) {
  const harmonic = isHarmonic(fromTrack?.camelot, toTrack?.camelot);
  const { ratio, canBeatmatch } = matchBpm(fromTrack?.bpm, toTrack?.bpm);
  const bpmDiff = fromTrack?.bpm && toTrack?.bpm ? Math.abs(ratio - 1) : 0.25;
  return (harmonic ? 100 : 0) + (canBeatmatch ? 50 : 0) - bpmDiff * 100;
}

export function orderMixQueue(tracks, currentTrack, excludeIds = new Set(), limit = 6) {
  const maxItems = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 6;
  if (!maxItems) return [];
  const playable = (tracks || []).filter((t) => t && t.size > 0);
  if (!playable.length) return [];

  const excluded = excludeIds instanceof Set ? excludeIds : new Set(excludeIds || []);
  const used = new Set();
  if (currentTrack?.id != null) used.add(currentTrack.id);

  const getPool = () => {
    const fresh = playable.filter((t) => !used.has(t.id) && !excluded.has(t.id));
    if (fresh.length) return fresh;
    return playable.filter((t) => !used.has(t.id));
  };

  const queue = [];
  let anchor = currentTrack || null;

  if (!anchor) {
    const pool = getPool();
    if (!pool.length) return [];
    let starter = pool[0];
    let bestEnergy = trackEnergy(starter);
    for (let i = 1; i < pool.length; i++) {
      const e = trackEnergy(pool[i]);
      if (e > bestEnergy) {
        bestEnergy = e;
        starter = pool[i];
      }
    }
    queue.push(starter);
    used.add(starter.id);
    anchor = starter;
  }

  while (queue.length < maxItems) {
    const pool = getPool();
    if (!pool.length) break;
    let best = pool[0];
    let bestScore = scoreMixTransition(anchor, best);
    for (let i = 1; i < pool.length; i++) {
      const s = scoreMixTransition(anchor, pool[i]);
      if (s > bestScore) {
        bestScore = s;
        best = pool[i];
      }
    }
    queue.push(best);
    used.add(best.id);
    anchor = best;
  }

  return queue;
}

function hasVocalStems(deck) {
  if (!deck?.stems || typeof deck.stems !== "object") return false;
  const keys = Object.keys(deck.stems);
  return keys.includes("vocals") && keys.length >= 2;
}

function resetDeckStems(deck) {
  if (!deck?.stems || typeof deck.setStemVolume !== "function") return;
  for (const name of Object.keys(deck.stems)) {
    deck.setStemVolume(name, 1);
  }
}

function computePhase(now, when, t) {
  if (now < when || t < 0.1) return "cue";
  if (t < 0.45) return "blend";
  if (t < 0.75) return "swap";
  return "finish";
}

export class AutoMix {
  constructor(ctx, decks, gains, onCross, onInfo, onDone, onEqChange = null, onProgress = null) {
    this.ctx = ctx;
    this.decks = decks;           // [deckA, deckB]
    this.gains = gains;           // [gainA, gainB]
    this.onCross = onCross;       // (value 0..1) => update UI crossfader
    this.onInfo = onInfo;         // ({harmonic, targetBpm, ...}) => status
    this.onDone = onDone;         // () => finished
    this.onEqChange = onEqChange; // (deckIndex, band, value) => sync UI EQ
    this.onProgress = onProgress; // ({progress, bar, totalBars, phase, style} | null) => HUD
    this.timer = null;
    this.uiTimer = null;
    this.swapTimer = null;
    this.active = false;
    this._activeMix = null;
  }

  stop() {
    const hadMix = this.active || this._activeMix !== null;
    this.active = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.swapTimer) { clearTimeout(this.swapTimer); this.swapTimer = null; }
    if (this.uiTimer) { clearInterval(this.uiTimer); this.uiTimer = null; }

    const now = this.ctx?.currentTime ?? 0;
    for (const g of this.gains || []) {
      try { g?.gain?.cancelScheduledValues?.(now); } catch {}
    }

    if (this._activeMix) {
      const { fromIndex, toIndex, style } = this._activeMix;
      this._activeMix = null;
      for (const idx of [fromIndex, toIndex]) {
        const d = this.decks[idx];
        if (!d) continue;
        d.setEQ?.("low", 0, now, 0.02);
        d.setFilter?.(0);
        if (style === "vocal-swap") resetDeckStems(d);
        this.onEqChange?.(idx, "low", 0);
      }
    }

    if (hadMix) this.onProgress?.(null);
  }

  // Transition from `fromIndex` (must be playing) to the other deck.
  async start(fromIndex, barsOrOpts = 8) {
    const opts = typeof barsOrOpts === "number" ? { bars: barsOrOpts } : (barsOrOpts || {});
    const rawBars = opts.bars ?? 8;
    const bars = Number.isFinite(rawBars) && rawBars > 0 ? rawBars : 8;
    const requestedStyle = opts.style ?? "bass-swap";
    const fromSections = opts.fromSections ?? null;
    const toSections = opts.toSections ?? null;

    const toIndex = 1 - fromIndex;
    const from = this.decks[fromIndex];
    const to = this.decks[toIndex];
    if (!from?.playing || !to?.buffer) return false;

    const harmonic = isHarmonic(from.camelot, to.camelot);
    const fromStartRate = from.rate || 1;
    const fromEffBpm = from.bpm ? from.bpm * fromStartRate : 0;
    const { ratio, canBeatmatch } = matchBpm(fromEffBpm, to.bpm);
    const targetBpm = fromEffBpm || to.bpm || 120;

    let style;
    if (requestedStyle === "auto") {
      if (hasVocalStems(from) && hasVocalStems(to)) style = "vocal-swap";
      else if (canBeatmatch) style = "bass-swap";
      else style = "filter";
    } else if (requestedStyle === "vocal-swap" && (!hasVocalStems(from) || !hasVocalStems(to))) {
      style = "bass-swap";
    } else {
      style = requestedStyle;
    }

    this.stop();
    this.active = true;
    this._activeMix = { fromIndex, toIndex, style };

    if (canBeatmatch) {
      if (to.setKeyLock && !to.keyLock) await to.setKeyLock(true);
      to.setRate(ratio);
    } else {
      to.setRate(1);
    }

    this.onInfo?.({ harmonic, targetBpm, from: fromIndex, to: toIndex, bars, canBeatmatch, style });

    const cueIn =
      typeof opts.cueIn === "number" && Number.isFinite(opts.cueIn) && opts.cueIn >= 0
        ? opts.cueIn
        : pickCueIn(to, toSections);
    const now = this.ctx.currentTime;
    const { when } = canBeatmatch ? computePhaseStart(from, now) : { when: now + 0.05 };

    if (!to.playing) {
      to.seek(cueIn);
      to.play(when);
    }

    const remaining = Math.max(4, (from.duration - from.position()) / fromStartRate - 0.5);
    let duration;
    if (canBeatmatch && fromEffBpm) {
      const barLen = (60 / fromEffBpm) * 4;
      duration = Math.max(4, Math.min(48, Math.min(barLen * bars, remaining)));
    } else {
      duration = Math.max(4, Math.min(8, remaining));
    }

    this.gains[fromIndex].gain.cancelScheduledValues?.(when);
    this.gains[toIndex].gain.cancelScheduledValues?.(when);

    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const at = when + t * duration;
      this.gains[fromIndex].gain.setTargetAtTime(Math.cos((t * Math.PI) / 2), at, 0.02);
      this.gains[toIndex].gain.setTargetAtTime(Math.sin((t * Math.PI) / 2), at, 0.02);
    }

    if (style === "bass-swap" || style === "vocal-swap") {
      to.setEQ?.("low", -18, when, 0.01);
      this.onEqChange?.(toIndex, "low", -18);
      const swapAt = when + duration * 0.5;
      from.setEQ?.("low", -18, swapAt, 0.12);
      to.setEQ?.("low", 0, swapAt, 0.12);
      const swapDelayMs = Math.max(0, (swapAt - now) * 1000);
      this.swapTimer = setTimeout(() => {
        if (!this.active) return;
        this.onEqChange?.(fromIndex, "low", -18);
        this.onEqChange?.(toIndex, "low", 0);
      }, swapDelayMs);
    }

    if (style === "vocal-swap") {
      from.setStemVolume?.("vocals", 1);
      to.setStemVolume?.("vocals", 0);
    }

    const uiStart = fromIndex === 0 ? 0 : 1;
    const uiEnd = 1 - uiStart;
    this.uiTimer = setInterval(() => {
      if (!this.active) return;
      const cur = this.ctx.currentTime;
      const t = Math.max(0, Math.min(1, (cur - when) / duration));
      this.onCross?.(uiStart + (uiEnd - uiStart) * t);

      if (style === "filter") {
        from.setFilter?.(Math.max(0, (t - 0.35) / 0.65) * 0.48);
        to.setFilter?.(-(1 - Math.min(1, t / 0.5)) * 0.35);
      }

      if (style === "vocal-swap") {
        const outVocal = t <= 0 ? 1 : t >= 0.35 ? 0 : 1 - t / 0.35;
        const inVocal = t <= 0.55 ? 0 : t >= 0.85 ? 1 : (t - 0.55) / 0.3;
        from.setStemVolume?.("vocals", outVocal);
        to.setStemVolume?.("vocals", inVocal);
      }

      if (canBeatmatch && Math.abs(ratio - 1) > 0.005 && t >= 0.5) {
        const u = (t - 0.5) / 0.5;
        const toR = ratio + (1 - ratio) * u;
        const fromEndR = fromStartRate / ratio;
        const fromR = fromStartRate + (fromEndR - fromStartRate) * u;
        to.setRate(toR);
        from.setRate(fromR);
      }

      const bar = Math.min(bars, Math.max(1, Math.floor(t * bars) + 1));
      const phase = computePhase(cur, when, t);
      this.onProgress?.({ progress: t, bar, totalBars: bars, phase, style });
    }, 50);

    const doneDelayMs = Math.max(50, (when - now + duration) * 1000 + 120);
    this.timer = setTimeout(() => {
      this._activeMix = null;
      this.stop();
      const finishAt = this.ctx.currentTime;
      this.gains[toIndex].gain.setValueAtTime(1, finishAt);
      this.gains[fromIndex].gain.setValueAtTime(0, finishAt);
      from.pause();
      from.setEQ?.("low", 0, finishAt, 0.02);
      to.setEQ?.("low", 0, finishAt, 0.02);
      from.setFilter?.(0);
      to.setFilter?.(0);
      if (style === "vocal-swap") {
        resetDeckStems(from);
        resetDeckStems(to);
      }
      to.setRate(1);
      from.setRate(1);
      this.onEqChange?.(fromIndex, "low", 0);
      this.onEqChange?.(toIndex, "low", 0);
      this.onCross?.(uiEnd);
      this.onDone?.({
        harmonic,
        targetBpm: to.bpm || fromEffBpm,
        from: fromIndex,
        to: toIndex,
        canBeatmatch,
      });
    }, doneDelayMs);

    return true;
  }
}
