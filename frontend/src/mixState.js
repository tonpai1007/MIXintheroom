// What the visuals know about the mix beyond the raw sound.
//
// MilkDrop only hears the current instant of audio. The app knows much more:
// each track's analysed beat grid, its loudness over its whole length, its
// key, which deck is louder in the crossfade, and the separate stems when
// they exist. `updateMix` boils that down to a handful of numbers once per
// frame and publishes them on `globalThis.__mix`, where the sound-driven
// preset equations (signalPreset.js) read them. Preset equations are plain
// JavaScript, so a global is the one channel into them that needs no change
// to the visualizer itself.
//
// Every field is always a finite number, so equations never need to guard.

const DECK_RGB = [
  [1, 0.18, 0.58], // deck A: pink
  [0, 0.94, 1],    // deck B: cyan
];

export const mix = {
  live: 0,    // 1 while at least one deck is audible
  grid: 0,    // 1 while the lead deck has an analysed beat grid
  beat: 0,    // 1 on each analysed beat, decaying to 0 before the next
  bar: 0,     // same, on downbeats only
  energy: 0,  // loudness of the mix right now, from the track analysis (0..1)
  build: 0,   // how much louder the next few seconds are than the last few (0..1)
  drop: 0,    // how much louder it is now than a moment ago (0..1)
  blend: 0,   // 0 = all deck A, 1 = all deck B
  r: 1, g: 0.18, b: 0.58,     // deck colour, blended by the crossfade
  kr: 1, kg: 0.18, kb: 0.58,  // colour of the lead deck's key
  stems: 0,   // 1 while the lead deck is playing separated stems
  drums: 0, bass: 0, vocals: 0, // live stem levels (0..1); 0 without stems
  hit: 0,     // drum onsets from the drum stem (0..1); 0 without stems
  // Set by the visual director for the current part of the song (director.js).
  gain: 1,    // how hard the picture reacts (1 = normal)
  zoom: 0,    // steady drift in (+) or out (-)
  spin: 0,    // steady rotation
  warp: 0,    // extra liquid distortion
};
globalThis.__mix = mix;

// Which deck the visuals are following, and where it is in its track.
export const lead = { deck: -1, trackId: null, pos: 0 };

// Index of the last beat at or before `sec`, or -1.
function beatIndex(beats, sec) {
  let lo = 0, hi = beats.length - 1, found = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (beats[m] <= sec) { found = m; lo = m + 1; } else hi = m - 1;
  }
  return found;
}

// Mean of an envelope between two track times.
function span(env, duration, from, to) {
  if (!env?.length || !duration) return 0;
  const n = env.length;
  const a = Math.max(0, Math.min(n - 1, Math.floor((from / duration) * n)));
  const b = Math.max(a, Math.min(n - 1, Math.floor((to / duration) * n)));
  let sum = 0;
  for (let i = a; i <= b; i++) sum += env[i];
  return sum / (b - a + 1);
}

const clamp01 = (v) => (v > 1 ? 1 : v > 0 ? v : 0);

// Camelot code ("8A", "11B") to a colour: the wheel position sets the hue, so
// harmonically compatible keys get neighbouring colours; major keys (B) are
// lighter than minor ones (A).
export function keyColor(camelot) {
  const m = /^(\d{1,2})([AB])$/.exec(camelot || "");
  if (!m) return null;
  const hue = ((Number(m[1]) - 1) % 12) / 12;
  const light = m[2] === "B" ? 0.66 : 0.54;
  const sat = 0.95;
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const channel = (t) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [channel(hue + 1 / 3), channel(hue), channel(hue - 1 / 3)];
}

const meterBuf = new Uint8Array(256);
function level(analyser) {
  if (!analyser) return 0;
  analyser.getByteTimeDomainData(meterBuf);
  let sum = 0;
  for (let i = 0; i < meterBuf.length; i++) {
    const v = (meterBuf[i] - 128) / 128;
    sum += v * v;
  }
  return clamp01(Math.sqrt(sum / meterBuf.length) * 3);
}

let drumAvg = 0;
let phrase = null;

// Recompute `mix` from the live decks. `gains` are the crossfader gains,
// `waves` the per-deck loudness envelopes from /api/waveform. Returns true
// when the lead deck has just crossed into a new 16-bar phrase.
export function updateMix({ decks, gains, waves }) {
  const weight = [0, 0];
  for (let i = 0; i < 2; i++) {
    const d = decks?.[i];
    if (d?.playing) weight[i] = (gains?.[i]?.gain.value ?? 1) * d.channel.gain.value;
  }
  const total = weight[0] + weight[1];
  mix.live = total > 0.001 ? 1 : 0;
  if (!mix.live) {
    mix.grid = mix.stems = 0;
    mix.beat *= 0.85; mix.bar *= 0.85; mix.drop *= 0.9; mix.build *= 0.9;
    mix.energy *= 0.9; mix.hit *= 0.8;
    mix.drums = mix.bass = mix.vocals = 0;
    phrase = null;
    lead.deck = -1; lead.trackId = null;
    return false;
  }

  mix.blend = weight[1] / total;
  for (const [k, c] of [["r", 0], ["g", 1], ["b", 2]]) {
    mix[k] = DECK_RGB[0][c] * (1 - mix.blend) + DECK_RGB[1][c] * mix.blend;
  }

  const li = weight[1] > weight[0] ? 1 : 0;
  const deck = decks[li];
  const pos = deck.position();
  lead.deck = li; lead.trackId = deck.trackId ?? null; lead.pos = pos;

  // Beat and bar pulses from the analysed grid, in real seconds since the beat.
  let crossed = false;
  const idx = deck.beats?.length ? beatIndex(deck.beats, pos) : -1;
  mix.grid = idx >= 0 ? 1 : 0;
  if (idx >= 0) {
    const since = (pos - deck.beats[idx]) / (deck.rate || 1);
    const pulse = Math.exp(-since * 7);
    mix.beat = pulse;
    mix.bar = idx % 4 === 0 ? pulse : mix.bar * 0.9;
    const id = `${li}:${deck.trackId ?? ""}:${Math.floor(idx / 64)}`;
    crossed = phrase !== null && phrase !== id && phrase.startsWith(`${li}:${deck.trackId ?? ""}:`);
    phrase = id;
  } else {
    mix.beat *= 0.85; mix.bar *= 0.85;
    phrase = null;
  }

  // Loudness now, just behind and just ahead, from each deck's analysis.
  let now = 0, past = 0, ahead = 0;
  for (let i = 0; i < 2; i++) {
    const env = waves?.[i]?.amp;
    if (!weight[i] || !env) continue;
    const d = decks[i];
    const p = d.position();
    const w = weight[i] / total;
    now += w * span(env, d.duration, p - 0.3, p + 0.3);
    past += w * span(env, d.duration, p - 4, p - 0.5);
    ahead += w * span(env, d.duration, p + 1, p + 6);
  }
  mix.energy = now;
  mix.build = clamp01((ahead - now) * 2.5);
  mix.drop = clamp01((now - past) * 3);

  // Live stem levels on the lead deck.
  // Separation models differ in how they capitalise stem names.
  const meters = {};
  for (const [name, meter] of Object.entries(deck.stemMeters || {})) meters[name.toLowerCase()] = meter;
  mix.stems = Object.keys(meters).length ? 1 : 0;
  mix.drums = level(meters.drums);
  mix.bass = level(meters.bass);
  mix.vocals = level(meters.vocals);
  drumAvg += (mix.drums - drumAvg) * 0.08;
  mix.hit = mix.stems ? Math.max(mix.hit * 0.82, clamp01((mix.drums - drumAvg) * 4)) : 0;

  const key = keyColor(deck.camelot);
  if (key) [mix.kr, mix.kg, mix.kb] = key;
  else { mix.kr = mix.r; mix.kg = mix.g; mix.kb = mix.b; }

  return crossed;
}
