// Offline Mixtape Renderer: plans a continuous set timeline with recipe
// overrides, renders it in a stereo OfflineAudioContext with equal-power
// crossfades, bass-swap EQ / filter sweeps, -14 dBFS RMS auto-trim, and a
// master soft limiter, then encodes to 16-bit PCM WAV.

import { matchBpm } from "./automix.js";

function computeAutoGain(buffer) {
  if (!buffer || !buffer.length) return 1;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const start = Math.floor(ch0.length * 0.1);
  const end = Math.max(start + 1, Math.floor(ch0.length * 0.9));
  let sumSq = 0;
  let count = 0;
  for (let i = start; i < end; i += 64) {
    const s0 = ch0[i];
    if (ch1) {
      const s1 = ch1[i];
      sumSq += 0.5 * (s0 * s0 + s1 * s1);
    } else {
      sumSq += s0 * s0;
    }
    count++;
  }
  const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
  if (rms < 1e-5) return 1;
  const targetRms = Math.pow(10, -14 / 20);
  return Math.max(0.35, Math.min(1.8, targetRms / rms));
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function encodeWavPCM16(audioBuffer) {
  const numChannels = Math.max(1, audioBuffer.numberOfChannels || 1);
  const sampleRate = Math.round(audioBuffer.sampleRate || 44100);
  const numFrames = audioBuffer.length || 0;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const s = Math.max(-1, Math.min(1, channels[ch][i] || 0));
      const int16 = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
      view.setInt16(offset, int16, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function resolveOfflineStyle(requestedStyle, canBeatmatch) {
  if (requestedStyle === "auto") return canBeatmatch ? "bass-swap" : "filter";
  if (requestedStyle === "vocal-swap") return "bass-swap";
  return requestedStyle || "bass-swap";
}

export function planMixtapeTimeline(tracksMeta, { bars = 8, style = "auto", recipes = {} } = {}) {
  const list = (tracksMeta || []).filter((t) => t && Number.isFinite(t.duration) && t.duration > 0);
  if (!list.length) return { items: [], totalDuration: 0 };

  const defaultBars = Number.isFinite(bars) && bars > 0 ? bars : 8;
  const items = [];

  for (let i = 0; i < list.length; i++) {
    const curr = list[i];
    if (i === 0) {
      const cueIn = Math.max(0, Math.min(Math.max(0, curr.duration - 1), curr.cueIn || 0));
      items.push({
        id: curr.id,
        index: 0,
        duration: curr.duration,
        startTime: 0,
        endTime: Math.max(0.5, curr.duration - cueIn),
        cueIn,
        fadeInDuration: 0,
        fadeOutStart: null,
        fadeOutDuration: 0,
        inStyle: null,
        outStyle: null,
        overlap: 0,
        bars: defaultBars,
        canBeatmatch: false,
      });
      continue;
    }

    const prevMeta = list[i - 1];
    const prevItem = items[i - 1];
    const recipe = recipes?.[`${prevMeta.id}->${curr.id}`] || null;

    const pairBars = Number.isFinite(recipe?.bars) && recipe.bars > 0 ? recipe.bars : defaultBars;
    const requestedStyle = recipe?.style ?? style ?? "auto";
    const { canBeatmatch } = matchBpm(prevMeta.bpm, curr.bpm);
    const pairStyle = resolveOfflineStyle(requestedStyle, canBeatmatch);

    const rawCueIn = recipe?.cue_in ?? recipe?.cueIn ?? curr.cueIn ?? 0;
    const cueIn = Number.isFinite(rawCueIn) && rawCueIn >= 0
      ? Math.min(Math.max(0, curr.duration - 2), rawCueIn)
      : 0;
    const currPlayable = Math.max(0.5, curr.duration - cueIn);

    const desiredOverlap = canBeatmatch && prevMeta.bpm
      ? Math.max(4, Math.min(48, (60 / prevMeta.bpm) * 4 * pairBars))
      : Math.max(4, Math.min(8, pairBars * 1.5));

    const prevPlayable = Math.max(0.5, prevMeta.duration - prevItem.cueIn);
    const rawCueOut = recipe?.cue_out ?? recipe?.cueOut ?? prevMeta.cueOut ?? null;
    let transitionPosInPrev;
    let overlap;

    if (typeof rawCueOut === "number" && Number.isFinite(rawCueOut) && rawCueOut > prevItem.cueIn + 1) {
      transitionPosInPrev = Math.min(Math.max(prevItem.cueIn + 1, prevMeta.duration - 2), rawCueOut);
      const availAfterCueOut = Math.max(0.5, prevMeta.duration - transitionPosInPrev);
      overlap = Math.min(desiredOverlap, availAfterCueOut, currPlayable * 0.5);
    } else {
      overlap = Math.min(desiredOverlap, prevPlayable * 0.45, currPlayable * 0.45);
      transitionPosInPrev = Math.max(prevItem.cueIn + 0.5, prevMeta.duration - overlap);
    }

    const startTime = Math.max(prevItem.startTime + 0.5, prevItem.startTime + (transitionPosInPrev - prevItem.cueIn));
    prevItem.fadeOutStart = startTime;
    prevItem.fadeOutDuration = overlap;
    prevItem.outStyle = pairStyle;
    prevItem.endTime = startTime + overlap;

    items.push({
      id: curr.id,
      index: i,
      duration: curr.duration,
      startTime,
      endTime: startTime + currPlayable,
      cueIn,
      fadeInDuration: overlap,
      fadeOutStart: null,
      fadeOutDuration: 0,
      inStyle: pairStyle,
      outStyle: null,
      overlap,
      bars: pairBars,
      canBeatmatch,
    });
  }

  const totalDuration = items.reduce((maxEnd, it) => Math.max(maxEnd, it.endTime), 0);
  return { items, totalDuration };
}

function scheduleEqualPowerCurve(gainParam, startTime, duration, isFadeIn, steps = 64) {
  if (duration <= 0) return;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const at = startTime + t * duration;
    const val = isFadeIn ? Math.sin((t * Math.PI) / 2) : Math.cos((t * Math.PI) / 2);
    if (i === 0) gainParam.setValueAtTime(val, at);
    else gainParam.linearRampToValueAtTime(val, at);
  }
}

export async function renderMixtape(
  tracks,
  {
    style = "auto",
    bars = 8,
    recipes = {},
    fetchAudioUrl = (t) => `/api/audio/${t.id}`,
    onProgress = null,
  } = {}
) {
  const playable = (tracks || []).filter((t) => t && (t.size == null || t.size > 0));
  if (!playable.length) {
    throw new Error("No playable tracks to render");
  }

  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!OfflineCtx) {
    throw new Error("OfflineAudioContext is not supported in this environment");
  }

  const total = playable.length;
  const decoderCtx = new OfflineCtx(2, 1, 44100);
  const buffers = [];
  const autoGains = [];

  for (let i = 0; i < total; i++) {
    const track = playable[i];
    onProgress?.({
      stage: "decoding",
      current: i + 1,
      total,
      pct: Math.round(((i + 0.5) / total) * 45),
    });
    const res = await fetch(fetchAudioUrl(track));
    if (!res.ok) throw new Error(`Failed to fetch audio for ${track.title || track.id}`);
    const arr = await res.arrayBuffer();
    const buf = await decoderCtx.decodeAudioData(arr);
    buffers.push(buf);
    autoGains.push(computeAutoGain(buf));
  }

  const sampleRate = buffers[0]?.sampleRate || 44100;
  const tracksMeta = playable.map((t, i) => ({
    id: t.id,
    duration: buffers[i].duration,
    bpm: t.bpm || 0,
    camelot: t.camelot || null,
  }));

  const timeline = planMixtapeTimeline(tracksMeta, { bars, style, recipes });
  const totalFrames = Math.max(1, Math.ceil(timeline.totalDuration * sampleRate));

  onProgress?.({ stage: "rendering", current: 0, total, pct: 50 });

  const offline = new OfflineCtx(2, totalFrames, sampleRate);
  const master = offline.createGain();
  master.gain.value = 1;

  const limiter = offline.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.knee.value = 6;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;

  master.connect(limiter);
  limiter.connect(offline.destination);

  for (const item of timeline.items) {
    const buf = buffers[item.index];
    const src = offline.createBufferSource();
    src.buffer = buf;

    const trim = offline.createGain();
    trim.gain.value = autoGains[item.index];

    const low = offline.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 320;
    low.gain.value = 0;

    const inFilter = offline.createBiquadFilter();
    inFilter.type = "lowpass";
    inFilter.frequency.value = 20000;
    inFilter.Q.value = 0.7;

    const outFilter = offline.createBiquadFilter();
    outFilter.type = "highpass";
    outFilter.frequency.value = 20;
    outFilter.Q.value = 0.7;

    const fade = offline.createGain();
    fade.gain.value = 1;

    src.connect(trim);
    trim.connect(low);
    low.connect(inFilter);
    inFilter.connect(outFilter);
    outFilter.connect(fade);
    fade.connect(master);

    if (item.fadeInDuration > 0) {
      fade.gain.setValueAtTime(0, item.startTime);
      scheduleEqualPowerCurve(fade.gain, item.startTime, item.fadeInDuration, true);

      if (item.inStyle === "bass-swap") {
        const swapAt = item.startTime + item.fadeInDuration * 0.5;
        low.gain.setValueAtTime(-18, item.startTime);
        low.gain.setValueAtTime(-18, swapAt);
        low.gain.linearRampToValueAtTime(0, Math.min(item.endTime, swapAt + 0.25));
      } else if (item.inStyle === "filter") {
        inFilter.frequency.setValueAtTime(900, item.startTime);
        inFilter.frequency.exponentialRampToValueAtTime(20000, item.startTime + item.fadeInDuration * 0.55);
      }
    }

    if (item.fadeOutDuration > 0 && item.fadeOutStart != null) {
      fade.gain.setValueAtTime(1, item.fadeOutStart);
      scheduleEqualPowerCurve(fade.gain, item.fadeOutStart, item.fadeOutDuration, false);

      if (item.outStyle === "bass-swap") {
        const swapAt = item.fadeOutStart + item.fadeOutDuration * 0.5;
        low.gain.setValueAtTime(0, swapAt);
        low.gain.linearRampToValueAtTime(-18, Math.min(item.endTime, swapAt + 0.25));
      } else if (item.outStyle === "filter") {
        const sweepStart = item.fadeOutStart + item.fadeOutDuration * 0.35;
        outFilter.frequency.setValueAtTime(20, sweepStart);
        outFilter.frequency.exponentialRampToValueAtTime(1800, item.fadeOutStart + item.fadeOutDuration);
      }
    }

    const playDur = Math.max(0.1, item.endTime - item.startTime);
    src.start(item.startTime, item.cueIn, playDur);
  }

  const rendered = await offline.startRendering();
  onProgress?.({ stage: "rendering", current: total, total, pct: 85 });

  onProgress?.({ stage: "encoding", current: total, total, pct: 90 });
  const blob = encodeWavPCM16(rendered);
  onProgress?.({ stage: "encoding", current: total, total, pct: 100 });

  return {
    blob,
    duration: rendered.duration,
    trackCount: total,
  };
}
