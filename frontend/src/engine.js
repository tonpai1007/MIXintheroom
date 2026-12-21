// Web Audio API deck engine. One Deck wraps a single track with transport,
// tempo (with optional key-lock), 3-band EQ, gain, beat grid, and stems.

export class Deck {
  constructor(ctx, destination) {
    this.ctx = ctx;
    this.dest = destination;
    this.buffer = null;
    this.startedAt = 0;      // ctx.currentTime when playback began
    this.offset = 0;         // buffer offset (s) at startedAt
    this.rate = 1;           // tempo multiplier
    this.playing = false;
    this.duration = 0;
    this.bpm = 0;
    this.beats = [];
    this.bars = [];
    this.autoGain = 1;
    this.rmsDb = null;
    this.keyLock = false;
    this.keylockReady = false; // true once the worklet module is live
    this.stems = null;       // { name: AudioBuffer } when separated
    this.activeStem = null;  // null = all stems audible
    this.loop = null;        // { start, end, beats } while looping
    this.sources = [];       // active BufferSources (one per stem, or one mix)
    this.voiceGains = {};    // stem name -> GainNode, "mix" for the full buffer
    this.stemValues = {};    // stem name -> 0..1 mix level
    this.keylockNodes = [];

    // source -> [keylock] -> low -> mid -> high -> channel -> destination
    this.channel = ctx.createGain();
    this.channel.gain.value = 1;
    this.low = ctx.createBiquadFilter(); this.low.type = "lowshelf"; this.low.frequency.value = 320;
    this.mid = ctx.createBiquadFilter(); this.mid.type = "peaking"; this.mid.frequency.value = 1000; this.mid.Q.value = 0.8;
    this.high = ctx.createBiquadFilter(); this.high.type = "highshelf"; this.high.frequency.value = 3200;

    // DJ filter sweep: a single biquad that flips lowpass/highpass around center.
    this.fxFilter = ctx.createBiquadFilter();
    this.fxFilter.type = "lowpass"; this.fxFilter.frequency.value = 20000; this.fxFilter.Q.value = 0.7;
    // Echo: dry + feedback delay wet path.
    this.fxDry = ctx.createGain(); this.fxDry.gain.value = 1;
    this.echo = ctx.createDelay(1.0); this.echo.delayTime.value = 0.28;
    this.echoFb = ctx.createGain(); this.echoFb.gain.value = 0.35;
    this.echoWet = ctx.createGain(); this.echoWet.gain.value = 0;
    this.echo.connect(this.echoFb).connect(this.echo);

    this.low.connect(this.mid).connect(this.high).connect(this.fxFilter);
    this.trimGain = ctx.createGain();
    this.trimGain.gain.value = 1;
    this.fxFilter.connect(this.fxDry).connect(this.trimGain);
    this.fxFilter.connect(this.echo).connect(this.echoWet).connect(this.trimGain);
    this.trimGain.connect(this.channel);
    this.channel.connect(this.dest);
    this._workletReady = null;
  }

  async _ensureWorklet() {
    if (this._workletReady) return this._workletReady;
    this._workletReady = (async () => {
      if (!this.ctx.audioWorklet) return false;
      try {
        await this.ctx.audioWorklet.addModule("/keylock-worklet.js");
        return true;
      } catch {
        return false;
      }
    })();
    return this._workletReady;
  }

  async load(url) {
    const res = await fetch(url);
    const arr = await res.arrayBuffer();
    this.buffer = await this.ctx.decodeAudioData(arr);
    this.duration = this.buffer.duration;
    this.offset = 0;
    this.loop = null;
    this.stems = null;
    this.stemValues = {};
    this.activeStem = null;
    this._computeAutoGain();
  }

  _computeAutoGain() {
    const buf = this.buffer;
    if (!buf || !buf.length) {
      this.autoGain = 1;
      this.rmsDb = null;
      this.trimGain.gain.value = 1;
      return;
    }
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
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
    if (rms < 1e-5) {
      this.autoGain = 1;
      this.rmsDb = null;
      this.trimGain.gain.value = 1;
      return;
    }
    this.rmsDb = 20 * Math.log10(rms);
    const targetRms = Math.pow(10, -14 / 20);
    const gain = Math.max(0.35, Math.min(1.8, targetRms / rms));
    this.autoGain = gain;
    this.trimGain.gain.value = gain;
  }

  // Load separated stems (map of name -> url) into buffers.
  async loadStems(manifest) {
    const entries = Object.entries(manifest.stems || {});
    const loaded = await Promise.all(
      entries.map(async ([name, url]) => {
        const res = await fetch(url);
        const buf = await this.ctx.decodeAudioData(await res.arrayBuffer());
        return [name, buf];
      })
    );
    this.stems = Object.fromEntries(loaded);
    this.stemValues = {};
    for (const name of Object.keys(this.stems)) this.stemValues[name] = 1;
    this.activeStem = null;
    // If separation finished during playback, switch to the stem voices now.
    if (this.playing) {
      const pos = this.position();
      this.pause();
      this.offset = pos;
      this.play();
    }
    return Object.keys(this.stems);
  }

  setAnalysis({ bpm, beats, bars, camelot }) {
    this.bpm = bpm || 0;
    this.beats = beats || [];
    this.bars = bars || [];
    this.camelot = camelot || null;
  }

  _activeBuffer() {
    if (this.activeStem && this.stems && this.stems[this.activeStem]) {
      return this.stems[this.activeStem];
    }
    return this.buffer;
  }

  _buildChain() {
    for (const node of this.keylockNodes) {
      try { node.disconnect(); } catch {}
    }
    this.keylockNodes = [];
  }

  async setKeyLock(on) {
    this.keyLock = on;
    this.keylockReady = false;
    const pos = this.position();
    const wasPlaying = this.playing;
    this.pause();
    this._buildChain();
    if (on) {
      const ok = await this._ensureWorklet();
      this.keylockReady = ok;
      if (!ok) this.keyLock = false; // graceful fallback
    }
    this.offset = pos;
    if (wasPlaying) this.play();
    return this.keyLock;
  }

  // Build one source voice for a buffer. Stems each get their own gain so the
  // mix can be balanced live; the full mix uses a single voice named "mix".
  _makeVoice(buffer, name) {
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    if (this.loop) {
      src.loop = true;
      src.loopStart = this.loop.start;
      src.loopEnd = this.loop.end;
    }
    // With key-lock, the source plays at 1.0 and the worklet stretches tempo.
    const stretch = this.keyLock && this.keylockReady;
    src.playbackRate.value = stretch ? 1 : this.rate;
    let head = src;
    if (stretch) {
      const node = new AudioWorkletNode(this.ctx, "keylock-processor");
      node.parameters.get("tempo").value = this.rate;
      src.connect(node);
      this.keylockNodes.push(node);
      head = node;
    }
    const gain = this.ctx.createGain();
    gain.gain.value = name ? (this.stemValues[name] ?? 1) : 1;
    head.connect(gain).connect(this.low);
    this.voiceGains[name || "mix"] = gain;
    this.sources.push(src);
    return src;
  }

  _teardownVoices() {
    for (const src of this.sources) {
      try { src.stop(); } catch {}
      try { src.disconnect(); } catch {}
    }
    this.sources = [];
    this._buildChain();
    for (const gain of Object.values(this.voiceGains)) {
      try { gain.disconnect(); } catch {}
    }
    this.voiceGains = {};
  }

  play(startTime = null) {
    if (this.playing) return;
    const hasStems = !!(this.stems && Object.keys(this.stems).length);
    if (!hasStems && !this.buffer) return;
    if (this.offset >= this.duration) this.offset = 0;
    this._teardownVoices();
    if (hasStems) {
      for (const [name, buffer] of Object.entries(this.stems)) {
        this._makeVoice(buffer, name);
      }
    } else {
      this._makeVoice(this._activeBuffer(), null);
    }
    const now = this.ctx.currentTime;
    const scheduled = startTime != null && startTime > now;
    this.startedAt = scheduled ? startTime : now;
    for (const src of this.sources) {
      src.start(scheduled ? startTime : 0, this.offset);
    }
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.position();
    this._teardownVoices();
    this.playing = false;
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  position() {
    if (!this.buffer) return 0;
    if (!this.playing) return this.offset;
    const elapsed = Math.max(0, this.ctx.currentTime - this.startedAt) * this.rate;
    if (this.loop) {
      const len = Math.max(0.001, this.loop.end - this.loop.start);
      const rel = Math.max(0, this.offset - this.loop.start);
      return this.loop.start + ((rel + elapsed) % len);
    }
    return this.offset + elapsed;
  }

  seek(sec) {
    const wasPlaying = this.playing;
    this.pause();
    let target = Math.max(0, Math.min(sec, this.duration));
    if (this.loop) {
      const len = Math.max(0.001, this.loop.end - this.loop.start);
      let rel = target - this.loop.start;
      rel = ((rel % len) + len) % len;
      target = this.loop.start + rel;
    }
    this.offset = target;
    if (wasPlaying) this.play();
  }

  setRate(r) {
    if (!this.playing) {
      this.rate = r;
      return;
    }
    const now = this.ctx.currentTime;
    this.offset = this.position();
    this.startedAt = now;
    this.rate = r;
    if (this.keyLock && this.keylockReady) {
      for (const node of this.keylockNodes) {
        const param = node.parameters?.get("tempo");
        if (param) param.setTargetAtTime(r, now, 0.02);
      }
    } else {
      for (const src of this.sources) {
        src.playbackRate.setTargetAtTime(r, now, 0.02);
      }
    }
  }

  // Isolate a stem (name) or restore all stems (null). Gains update live.
  async setStem(name) {
    if (!this.stems) { this.activeStem = name; return; }
    this.activeStem = name;
    for (const stem of Object.keys(this.stems)) {
      this.stemValues[stem] = !name || stem === name ? 1 : 0;
    }
    this._applyStemGains();
  }

  setStemVolume(name, value) {
    if (!this.stems) return;
    this.stemValues[name] = Math.max(0, Math.min(1, value));
    this.activeStem = null;
    this._applyStemGains();
  }

  _applyStemGains() {
    const now = this.ctx.currentTime;
    for (const [name, gain] of Object.entries(this.voiceGains)) {
      if (name === "mix") continue;
      gain.gain.setTargetAtTime(this.stemValues[name] ?? 1, now, 0.02);
    }
  }

  // Quantized loop: snaps the start to the beat grid at or before the playhead.
  setLoop(beats) {
    if (!this.bpm || !this.duration) return null;
    const beat = 60 / this.bpm;
    const length = Math.min(beat * beats, this.duration);
    const start = this._beatBefore(this.position());
    const end = Math.min(start + length, this.duration);
    if (end - start < 0.05) return null;
    const wasPlaying = this.playing;
    this.pause();
    this.loop = { start, end, beats };
    this.offset = start;
    if (wasPlaying) this.play();
    return this.loop;
  }

  clearLoop() {
    if (!this.loop) return;
    const wasPlaying = this.playing;
    const pos = this.position();
    this.pause();
    this.loop = null;
    this.offset = pos;
    if (wasPlaying) this.play();
  }

  // Jump by a number of beats; wraps inside an active loop.
  beatJump(beats) {
    if (!this.bpm) return;
    let target = this.position() + beats * (60 / this.bpm);
    if (this.loop) {
      const len = Math.max(0.001, this.loop.end - this.loop.start);
      let rel = target - this.loop.start;
      rel = ((rel % len) + len) % len;
      target = this.loop.start + rel;
    }
    this.seek(target);
  }

  _beatBefore(sec) {
    if (!this.beats?.length) return Math.max(0, Math.min(sec, this.duration));
    let best = null;
    for (const b of this.beats) {
      if (b <= sec + 0.02) best = b;
      else break;
    }
    return best ?? Math.max(0, Math.min(sec, this.duration));
  }

  setGain(g) { this.channel.gain.value = g; }
  setEQ(band, db, when = null, tc = 0.015) {
    this[band].gain.setTargetAtTime(db, when ?? this.ctx.currentTime, tc);
  }

  // Bipolar DJ filter: -1 = lowpass sweep down, 0 = bypass, +1 = highpass sweep up.
  setFilter(amount) {
    const a = Math.max(-1, Math.min(1, amount));
    const now = this.ctx.currentTime;
    if (Math.abs(a) < 0.005) {
      this.fxFilter.type = "lowpass";
      this.fxFilter.frequency.setTargetAtTime(20000, now, 0.01);
    } else if (a < 0) {
      this.fxFilter.type = "lowpass";
      this.fxFilter.frequency.setTargetAtTime(20000 * Math.pow(0.002, -a), now, 0.01);
    } else {
      this.fxFilter.type = "highpass";
      this.fxFilter.frequency.setTargetAtTime(20 * Math.pow(1000, a), now, 0.01);
    }
  }

  // Echo/delay send: 0 = dry, 1 = maximum wet blend with feedback.
  setEcho(amount) {
    const a = Math.max(0, Math.min(1, amount));
    const now = this.ctx.currentTime;
    this.echoWet.gain.setTargetAtTime(a * 0.7, now, 0.02);
    this.echoFb.gain.setTargetAtTime(0.3 + a * 0.45, now, 0.02);
    this.fxDry.gain.setTargetAtTime(1 - a * 0.3, now, 0.02);
  }

  // Momentary hold-to-trigger DJ performance FX.
  engageHoldFx(name) {
    if (name === "echo-out") this.setEcho(0.78);
    else if (name === "hpf-sweep") this.setFilter(0.58);
    else if (name === "loop-4") this.setLoop(4);
    else if (name === "bass-drop") this.setEQ("low", -24, null, 0.015);
  }

  releaseHoldFx(name) {
    if (name === "echo-out") this.setEcho(0);
    else if (name === "hpf-sweep") this.setFilter(0);
    else if (name === "loop-4") this.clearLoop();
    else if (name === "bass-drop") this.setEQ("low", 0, null, 0.02);
  }

  nextBeat(sec) {
    if (!this.beats.length) return null;
    for (const b of this.beats) if (b > sec + 0.01) return b;
    return null;
  }

  // Nearest beat at or before `sec` (for beat-aligned cueing).
  beatPhase(sec) {
    if (!this.beats.length || !this.bpm) return 0;
    const spb = 60 / this.bpm;
    return sec % spb;
  }

  slice(n) {
    if (!this.buffer) return [];
    const len = this.duration / n;
    return Array.from({ length: n }, (_, i) => ({ start: i * len, duration: len }));
  }
}

// Trigger a one-shot slice of a buffer through its own gain (for the sampler).
export function playSlice(ctx, destination, buffer, start, duration, rate = 1) {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = rate;
  const g = ctx.createGain();
  g.gain.value = 1;
  src.connect(g).connect(destination);
  src.start(0, start, duration);
}

// Lightweight meter tap for visualizers / VU meters: connects sourceNode to an
// AnalyserNode and returns { getLevels() } with { mix, kick } normalized to 0..1.
export function createMeterTap(ctx, sourceNode) {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.75;
  sourceNode.connect(analyser);

  const fftSize = analyser.fftSize || 256;
  const binCount = analyser.frequencyBinCount || fftSize / 2;
  const timeBuf = new Float32Array(fftSize);
  const byteTimeBuf = new Uint8Array(fftSize);
  const freqBuf = new Uint8Array(binCount);

  return {
    getLevels() {
      let sumSq = 0;
      if (typeof analyser.getFloatTimeDomainData === "function") {
        analyser.getFloatTimeDomainData(timeBuf);
        for (let i = 0; i < timeBuf.length; i++) {
          const s = timeBuf[i];
          sumSq += s * s;
        }
      } else if (typeof analyser.getByteTimeDomainData === "function") {
        analyser.getByteTimeDomainData(byteTimeBuf);
        for (let i = 0; i < byteTimeBuf.length; i++) {
          const s = (byteTimeBuf[i] - 128) / 128;
          sumSq += s * s;
        }
      }
      const mix = Math.max(0, Math.min(1, Math.sqrt(sumSq / fftSize)));

      let kick = 0;
      if (typeof analyser.getByteFrequencyData === "function") {
        analyser.getByteFrequencyData(freqBuf);
        const sampleRate = ctx?.sampleRate || 44100;
        const binHz = sampleRate / fftSize;
        const kickBins = Math.max(1, Math.min(freqBuf.length, Math.ceil(150 / binHz)));
        let kickSum = 0;
        for (let i = 0; i < kickBins; i++) {
          kickSum += freqBuf[i] / 255;
        }
        kick = Math.max(0, Math.min(1, kickSum / kickBins));
      }

      return { mix, kick };
    },
  };
}
