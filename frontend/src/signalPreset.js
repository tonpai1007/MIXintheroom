// Sound-driven MilkDrop parts.
//
// Stock presets are mostly self-running animations that music only nudges.
// The pieces here are the opposite: each one is drawn directly from the live
// audio. They make up the house preset ("Signal") on their own, and
// `withSound` grafts them onto any stock preset so it follows the music too.
//
// Equations use MilkDrop's levels, which are relative to the track's own
// recent average (1 = normal, >1 = louder than usual), so the picture reacts
// the same at any master volume. Only bass/mid/treb are read, never the q
// variables, because stock presets use those for their own purposes.
//
// On top of the live sound they read the mix state (mixState.js): the
// analysed beat grid, upcoming loudness, deck colours, key colour and stem
// levels. Those terms are all zero when no deck is playing, so the parts
// still work from the sound alone.

export const SIGNAL_NAME = "MIXintheroom - Signal";

const MIX = "var m = globalThis.__mix;";

// How hard the picture is pushed outward this frame.
//   heard bass: sustains push, kicks punch
//   beat grid:  a nudge on every analysed beat, a bigger one on downbeats
//   drop:       a surge when the track gets louder than it just was
//   bass stem:  its live level, when the deck is playing stems
//   build:      pulls back in while a louder section is approaching
// The visual director (director.js) scales the whole reaction for the current
// part of the song (m.gain) and adds a steady drift of its own (m.zoom).
const PUSH = `(m.gain * (0.04 * Math.max(0, a.bass_att - 1) + 0.06 * Math.max(0, a.bass - 1.15)
  + m.grid * (0.025 * m.beat + 0.02 * m.bar) + 0.05 * m.drop + 0.04 * m.bass - 0.03 * m.build) + m.zoom)`;

// The director's steady rotation and extra distortion for this part of the song.
const DIRECTED = "a.rot += m.spin; a.warp += m.warp;";

// The live waveform, drawn across the middle. Time-domain samples arrive as
// value1 in roughly -0.5..0.5. Pink on the left to cyan on the right.
const scopeWave = {
  baseVals: { enabled: 1, samples: 512, thick: 1, additive: 0, smoothing: 0.5 },
  init_eqs_str: "a.lit = 1; a.t = 0;",
  frame_eqs_str: "",
  point_eqs_str: `
${MIX}
a.x = a.sample;
a.y = 0.5 + a.value1 * (0.5 + 0.25 * m.vocals);
a.lit = Math.min(1, 0.7 + 0.2 * Math.min(2.5, a.treb) + 0.3 * m.vocals);
// Deck A is pink and deck B cyan. One deck alone colours the whole line;
// mid-crossfade the line runs from A's colour on the left to B's on the right.
a.t = m.live ? Math.min(1, Math.max(0, m.blend + (a.sample - 0.5) * 2.4 * m.blend * (1 - m.blend))) : a.sample;
a.r = (1 - a.t) * a.lit;
a.g = (0.18 + 0.76 * a.t) * a.lit;
a.b = (0.58 + 0.42 * a.t) * a.lit;
a.a = 1;
`,
};

// The live frequency spectrum wrapped into a ring (bass at 6 o'clock), in the
// colour of the playing track's key.
const ringWave = {
  baseVals: { enabled: 1, spectrum: 1, samples: 256, thick: 1, additive: 0, smoothing: 0.55 },
  init_eqs_str: "a.ang = 0; a.reach = 0;",
  frame_eqs_str: "",
  point_eqs_str: `
${MIX}
a.ang = a.sample * 6.2832 + 1.5708;
a.reach = 0.12 + 0.02 * Math.min(2.5, a.bass) + 0.03 * m.grid * m.bar + Math.min(0.16, Math.abs(a.value1) * 0.4);
a.x = 0.5 + a.reach * Math.cos(a.ang);
a.y = 0.5 + a.reach * Math.sin(a.ang);
a.r = m.live ? m.kr : 0.45 + 0.55 * a.sample;
a.g = m.live ? m.kg : 0.35 + 0.25 * Math.min(2.5, a.mid) * (1 - a.sample);
a.b = m.live ? m.kb : 1;
a.a = 0.9;
`,
};

// A soft centre flash on each kick, in the key's colour: from the drum stem
// when there is one, otherwise from the heard bass and the beat grid.
const pulseShape = {
  baseVals: {
    enabled: 1, sides: 48, additive: 1, x: 0.5, y: 0.5, rad: 0.04,
    r: 1, g: 0.18, b: 0.58, a: 0.08,
    r2: 0.47, g2: 0.35, b2: 1, a2: 0,
    border_a: 0,
  },
  init_eqs_str: "a.hit = 0;",
  frame_eqs_str: `
${MIX}
a.hit = Math.min(1, m.gain * Math.max(a.bass - 1.15, m.hit, 0.7 * m.grid * m.beat * m.energy, 0));
a.rad = 0.04 + 0.1 * a.hit;
a.a = Math.min(0.55, 0.08 + 0.6 * a.hit);
if (m.live) { a.r = m.kr; a.g = m.kg; a.b = m.kb; }
`,
};

const off = () => ({ baseVals: { enabled: 0 }, init_eqs_str: "", frame_eqs_str: "" });
const copy = (part) => structuredClone(part);

export function makeSignalPreset() {
  return {
    baseVals: {
      decay: 0.7,
      gammaadj: 1,
      echo_alpha: 0,
      wrap: 0,
      wave_a: 0, // the stock waveform is replaced by the custom ones below
      zoom: 1.02,
      warp: 0,
      rot: 0,
      mv_a: 0,
      ob_a: 0,
      ib_a: 0,
    },
    init_eqs_str: "",
    frame_eqs_str: `
${MIX}
a.zoom = 1.02 + ${PUSH};
a.rot = 0.012 * Math.sin(0.23 * a.time) * Math.min(2, a.mid_att) + m.spin;
a.warp = m.warp;
a.decay = 0.7 + 0.1 * Math.min(1, Math.max(0, a.bass_att - 1)) + 0.12 * m.build;
`,
    pixel_eqs_str: "",
    shapes: [copy(pulseShape), off(), off(), off()],
    waves: [copy(scopeWave), copy(ringWave), off(), off()],
    warp: "",
    comp: "",
  };
}

// The last shader a preset runs, where it turns its internal image into the
// picture on screen. Some presets move things in shader code that ignores the
// zoom above, and a few read no audio at all, so the bass also acts here: it
// punches the displayed picture in and lifts its brightness.
const COMP_PUNCH =
  "uv = (uv - 0.5) * (1.0 - 0.04 * clamp(bass - 1.15, 0.0, 1.0) - 0.02 * clamp(bass_att - 1.0, 0.0, 1.0)) + 0.5;";
const COMP_LIFT = "ret *= 0.92 + 0.25 * clamp(bass_att - 1.0, 0.0, 1.0);";

function punchComp(comp) {
  const body = (comp || "").indexOf("shader_body");
  if (body < 0) return comp; // no custom shader: the zoom push already covers it
  const open = comp.indexOf("{", body);
  const close = comp.lastIndexOf("}");
  if (open < 0 || close <= open) return comp;
  return `${comp.slice(0, open + 1)}
${COMP_PUNCH}
${comp.slice(open + 1, close)}
${COMP_LIFT}
${comp.slice(close)}`;
}

// Measured, not guessed: each stock preset was run against a steady kick, as
// shipped and with the parts above grafted on, and scored by how closely its
// frame-to-frame motion tracked the kick. Grafting raised the median score
// from 0.47 to 0.83, but a handful of presets went the other way.

// Already tight to the beat on their own; grafting only blurred them.
const KEEP_STOCK = new Set([
  "Aderrasi - Songflower (Moss Posy)",
  "An AdamFX n Martin Infusion 2 flexi - Why The Sky Looks Diffrent Today - AdamFx n Martin Infusion - Tack Tile Disfunction B",
  "martin - angel flight",
  "martin - bombyx mori",
  "martin - infinity (2010 update)",
]);

// Do not follow the beat either way, so they are left out of the rotation.
const UNRESPONSIVE = new Set([
  "Geiss + Flexi + Martin - disconnected",
  "martin - frosty caves 2",
  "martin - reflections on black tiles",
]);

export const followsSound = (name) => !UNRESPONSIVE.has(name);

// The version of a stock preset to show: as shipped if that already tracks
// the beat best, otherwise with the sound-driven parts grafted on.
export const tuned = (name, stock) => (KEEP_STOCK.has(name) ? structuredClone(stock) : withSound(stock));

const isFree = (slot) => !slot?.baseVals?.enabled;

// Put `part` in the first unused slot (MilkDrop allows four). False if full.
function graft(slots, part) {
  const free = slots.findIndex(isFree);
  if (free >= 0) slots[free] = copy(part);
  else if (slots.length < 4) slots.push(copy(part));
  else return false;
  return true;
}

// Graft the sound-driven parts onto a stock preset, keeping its own look:
// its motion and its final picture get the bass push, and the live waveform
// and kick pulse take whatever wave/shape slots it leaves unused.
export function withSound(stock) {
  const preset = structuredClone(stock);
  let frame = `${preset.frame_eqs_str || ""};\n${MIX}\na.zoom += ${PUSH};`;
  // Presets with per-pixel equations set zoom there, after the frame ones.
  if (preset.pixel_eqs_str) preset.pixel_eqs_str += `;\n${MIX}\na.zoom += ${PUSH};\n${DIRECTED}`;
  else frame += `\n${DIRECTED}`;

  preset.waves = preset.waves || [];
  // A few presets use all four wave slots; show their built-in waveform instead.
  if (!graft(preset.waves, scopeWave)) frame += "\na.wave_a = Math.max(a.wave_a, 0.9);";
  preset.shapes = preset.shapes || [];
  graft(preset.shapes, pulseShape);

  preset.frame_eqs_str = frame;
  preset.comp = punchComp(preset.comp);
  return preset;
}
