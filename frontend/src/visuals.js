// Butterchurn (MilkDrop) visualizer manager. Loaded lazily so the heavy WebGL
// code (and its `window` dependency) never runs until the user enables visuals.

import { SIGNAL_NAME, followsSound, makeSignalPreset, tuned } from "./signalPreset.js";

export class Visuals {
  constructor(canvas) {
    this.canvas = canvas;
    this.viz = null;
    this.presets = {};
    this.keys = [];
    this.presetIndex = 0;
    this.raf = null;
    this.running = false;
    this.current = "";   // name of the preset on screen
    this.onFrame = null;     // called before each render (mix state, director)
    this.afterRender = null; // called right after each render (video recording)
    this.fixedSize = null;   // [w, h] to render at regardless of the canvas size
    this._onResize = () => this.resize();
  }

  async init(ctx, audioNode) {
    if (this.viz) {
      this.connect(audioNode);
      return true;
    }
    const bmod = await import("butterchurn");
    const pmod = await import("butterchurn-presets");
    const butterchurn = bmod.default ?? bmod;
    const presetsLib = pmod.default ?? pmod;
    const presets =
      typeof presetsLib.getPresets === "function"
        ? presetsLib.getPresets()
        : presetsLib.default?.getPresets
          ? presetsLib.default.getPresets()
          : {};
    this.presets = presets;
    // Presets measured as not following the beat stay out of the rotation.
    this.keys = Object.keys(presets).filter(followsSound);

    const ratio = Math.min(window.devicePixelRatio || 1, 1);
    this.viz = butterchurn.createVisualizer(ctx, this.canvas, {
      width: Math.max(1, Math.floor(this.canvas.clientWidth * ratio)),
      height: Math.max(1, Math.floor(this.canvas.clientHeight * ratio)),
      pixelRatio: ratio,
    });
    this.connect(audioNode);
    this.loadSignal(0);
    window.addEventListener("resize", this._onResize);
    return true;
  }

  connect(audioNode) {
    if (this.viz && audioNode) {
      try { this.viz.connectAudio(audioNode); } catch { /* already connected */ }
    }
  }

  // A random stock preset, other than the one showing, with the sound-driven
  // parts grafted on where that measurably helps (signalPreset.js).
  loadRandom(blend = 2.0) {
    if (!this.viz || !this.keys.length) return;
    let i = Math.floor(Math.random() * this.keys.length);
    if (this.keys[i] === this.current && this.keys.length > 1) i = (i + 1) % this.keys.length;
    this.presetIndex = i;
    this.loadByName(this.keys[i], blend);
  }

  // Load a stock preset by its catalogue name. False if it isn't available.
  loadByName(name, blend = 2.0) {
    const stock = this.presets[name];
    if (!this.viz || !stock) return false;
    try {
      this.viz.loadPreset(tuned(name, stock), blend);
      this.current = name;
      return true;
    } catch {
      return false; // a preset that fails to compile keeps the current one
    }
  }

  // The house preset: live waveform, spectrum ring and kick pulse.
  loadSignal(blend = 2.0) {
    if (!this.viz) return;
    this.viz.loadPreset(makeSignalPreset(), blend);
    this.current = SIGNAL_NAME;
  }

  // Render at a fixed size (e.g. 1920x1080 while recording video), or pass
  // null to follow the canvas's size on screen again.
  setFixedSize(size) {
    this.fixedSize = size;
    this.resize();
  }

  resize() {
    if (!this.viz) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 1);
    const [w, h] = this.fixedSize || [
      Math.max(1, Math.floor(this.canvas.clientWidth * ratio)),
      Math.max(1, Math.floor(this.canvas.clientHeight * ratio)),
    ];
    this.canvas.width = w;
    this.canvas.height = h;
    try { this.viz.setRendererSize(w, h); } catch { /* ignore */ }
  }

  start() {
    if (!this.viz || this.running) return;
    this.running = true;
    this.resize();
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      try { this.onFrame?.(this); } catch { /* the picture keeps running */ }
      try { this.viz.render(); } catch { /* transient GPU/preset errors */ }
      // WebGL clears the picture once it is on screen, so copy it right away.
      try { this.afterRender?.(this.canvas); } catch { /* recording only */ }
    };
    loop();
  }

  stop() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = null;
  }

  destroy() {
    this.stop();
    window.removeEventListener("resize", this._onResize);
    try { this.viz?.disconnectAudio?.(); } catch { /* ignore */ }
    this.viz = null;
  }
}
