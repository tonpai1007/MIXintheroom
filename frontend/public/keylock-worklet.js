// WSOLA (Waveform Similarity Overlap-Add) time-stretch audio processor.
// Preserves pitch while changing tempo. Unlike naive OLA, it searches for the
// best-matching waveform segment near the expected read position, which avoids
// the phasing/combing artifacts on tonal and vocal material.
//
// tempo = 1 -> passthrough; >1 faster (shorter); <1 slower (longer).
class WSOLAProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "tempo", defaultValue: 1, minValue: 0.5, maxValue: 1.5 }];
  }

  constructor() {
    super();
    this.L = 2048;              // frame length
    this.Hs = this.L >> 2;      // synthesis hop (512 -> 75% overlap)
    this.DELTA = 256;           // waveform-similarity search range (+/- samples)
    this.SIZE = 16384;          // ring buffer (power of 2)
    this.MASK = this.SIZE - 1;

    this.inL = new Float32Array(this.SIZE);
    this.inR = new Float32Array(this.SIZE);
    this.olaL = new Float32Array(this.SIZE);
    this.olaR = new Float32Array(this.SIZE);

    this.w = 0;                 // absolute samples written
    this.readPos = 0;           // absolute input position of next frame
    this.olaWrite = 0;          // absolute output write cursor
    this.olaRead = 0;           // absolute output read cursor
    this.prev = null;           // previous mono frame (raw) for correlation

    // 75% overlapping Hann windows sum to 2.0; scale by 0.5 for unity gain.
    this.win = new Float32Array(this.L);
    for (let i = 0; i < this.L; i++) {
      this.win[i] = 0.25 * (1 - Math.cos((2 * Math.PI * i) / (this.L - 1)));
    }

    this.port.onmessage = (e) => {
      if (e.data === "reset") {
        this.inL.fill(0);
        this.inR.fill(0);
        this.olaL.fill(0);
        this.olaR.fill(0);
        this.w = 0;
        this.readPos = 0;
        this.olaWrite = 0;
        this.olaRead = 0;
        this.prev = null;
      }
    };
  }

  _monoAt(abs) {
    const idx = abs & this.MASK;
    return 0.5 * (this.inL[idx] + this.inR[idx]);
  }

  _produceFrame(tempo) {
    const { L, Hs, DELTA, MASK } = this;
    // Need enough lookahead: frame + search margin must be available.
    if (this.readPos + L + DELTA > this.w) return false;
    // Avoid overwriting unconsumed samples in the OLA ring buffer.
    if (this.olaWrite - this.olaRead + L >= this.SIZE) return false;

    const overlap = L - Hs;
    let shift = 0;
    if (this.prev && Math.abs(tempo - 1) >= 0.002) {
      let best = -Infinity;
      for (let t = -DELTA; t <= DELTA; t++) {
        const p = this.readPos + t;
        if (p < 0 || p + L > this.w) continue;
        let corr = 0;
        for (let i = 0; i < overlap; i += 2) {
          corr += this.prev[i + Hs] * this._monoAt(p + i);
        }
        if (corr > best) {
          best = corr;
          shift = t;
        }
      }
    }

    const start = Math.floor(this.readPos) + shift;
    const mono = new Float32Array(L);
    for (let i = 0; i < L; i++) {
      const inIdx = (start + i) & MASK;
      const outIdx = (this.olaWrite + i) & MASK;
      const l = this.inL[inIdx];
      const r = this.inR[inIdx];
      const w = this.win[i];
      this.olaL[outIdx] += l * w;
      this.olaR[outIdx] += r * w;
      mono[i] = 0.5 * (l + r);
    }

    this.prev = mono;
    this.olaWrite += Hs;
    this.readPos += Hs * tempo;
    return true;
  }

  process(inputs, outputs, params) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || !output[0]) return true;

    const N = output[0].length;
    const rawTempo = params.tempo[0];
    const tempo = Math.max(0.5, Math.min(1.5, rawTempo));

    if (input && input[0]) {
      const chL = input[0];
      const chR = input.length > 1 && input[1] ? input[1] : chL;
      for (let i = 0; i < N; i++) {
        const idx = this.w & this.MASK;
        this.inL[idx] = chL[i];
        this.inR[idx] = chR[i];
        this.w++;
      }
    }

    let guard = 0;
    while (this._produceFrame(tempo) && guard++ < 8) {}

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    for (let i = 0; i < N; i++) {
      if (this.olaRead < this.olaWrite) {
        const idx = this.olaRead & this.MASK;
        outL[i] = this.olaL[idx];
        if (outR) outR[i] = this.olaR[idx];
        this.olaL[idx] = 0;
        this.olaR[idx] = 0;
        this.olaRead++;
      } else {
        outL[i] = 0;
        if (outR) outR[i] = 0;
      }
    }
    return true;
  }
}

registerProcessor("keylock-processor", WSOLAProcessor);
