/**
 * STUDIO 4 audio worklets.
 *  - pitch-shifter: two-head delay-line granular pitch shifter (length preserving)
 *    driven by a per-10ms ratio curve sent from the main thread.
 *  - noise-gate: envelope-following gate with attack/release smoothing.
 */

const GRAIN_SECONDS = 0.02;

class PitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' }];
  }

  constructor(options) {
    super();
    this.size = 1 << 17;
    this.mask = this.size - 1;
    this.bufs = [];
    this.w = 0;
    this.phase = 0;
    this.frame = 0;
    this.ratios = null;
    this.hop = 0.01;
    this.offset = 0;
    this.grain = Math.max(128, Math.floor(sampleRate * GRAIN_SECONDS));
    // The curve can arrive with the constructor: offline renders start immediately and a
    // port message posted afterwards may be delivered too late (first render would be dry).
    const po = (options && options.processorOptions) || null;
    if (po && po.ratios) {
      this.ratios = po.ratios;
      this.hop = po.hop || 0.01;
      this.offset = po.offset || 0;
    }
    this.port.onmessage = (event) => {
      const d = event.data || {};
      if (d.type === 'curve') {
        this.ratios = d.ratios;
        this.hop = d.hop || 0.01;
        this.offset = d.offset || 0;
        this.frame = 0;
      } else if (d.type === 'reset') {
        this.frame = 0;
        this.phase = 0;
      }
    };
  }

  ratioAt(t) {
    const r = this.ratios;
    if (!r || r.length === 0) return 1;
    const x = t / this.hop;
    const i = Math.floor(x);
    if (i < 0) return r[0];
    if (i >= r.length - 1) return r[r.length - 1];
    const f = x - i;
    return r[i] * (1 - f) + r[i + 1] * f;
  }

  read(buf, delay) {
    let pos = this.w - delay;
    pos = ((pos % this.size) + this.size) % this.size;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = buf[i0 & this.mask];
    const b = buf[(i0 + 1) & this.mask];
    return a + (b - a) * frac;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }
    while (this.bufs.length < input.length) this.bufs.push(new Float32Array(this.size));
    const mix = parameters.mix ? parameters.mix[0] : 1;
    const frames = output[0].length;
    const L = this.grain;
    const sr = sampleRate;

    for (let i = 0; i < frames; i++) {
      const ratio = this.ratioAt(this.offset + this.frame / sr);
      this.phase += 1 - ratio;
      if (this.phase >= L) this.phase -= L;
      else if (this.phase < 0) this.phase += L;
      const g = this.phase / L;
      const w1 = Math.cos((g * Math.PI) / 2);
      const w2 = Math.sin((g * Math.PI) / 2);
      const d1 = this.phase;
      const d2 = this.phase + L;
      const chCount = Math.min(input.length, output.length);
      for (let c = 0; c < chCount; c++) {
        const buf = this.bufs[c];
        buf[this.w] = input[c][i];
        const shifted = this.read(buf, d1) * w1 + this.read(buf, d2) * w2;
        output[c][i] = input[c][i] * (1 - mix) + shifted * mix;
      }
      this.w = (this.w + 1) & this.mask;
      this.frame++;
    }
    return true;
  }
}

class NoiseGateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'threshold', defaultValue: -90, minValue: -100, maxValue: 0, automationRate: 'k-rate' },
      { name: 'floor', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.env = 0;
    this.gain = 0;
    this.attack = Math.exp(-1 / (0.003 * sampleRate));
    this.release = Math.exp(-1 / (0.12 * sampleRate));
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;
    const threshDb = parameters.threshold[0];
    const thresh = Math.pow(10, threshDb / 20);
    const floor = parameters.floor ? parameters.floor[0] : 0;
    const frames = output[0].length;
    const chCount = Math.min(input.length, output.length);

    for (let i = 0; i < frames; i++) {
      let peak = 0;
      for (let c = 0; c < chCount; c++) {
        const v = Math.abs(input[c][i]);
        if (v > peak) peak = v;
      }
      // envelope follower
      this.env = peak > this.env ? peak : this.env * this.release + peak * (1 - this.release);
      const target = this.env > thresh ? 1 : 0;
      const coeff = target > this.gain ? this.attack : this.release;
      this.gain = this.gain * coeff + target * (1 - coeff);
      const g = floor + (1 - floor) * this.gain;
      for (let c = 0; c < chCount; c++) output[c][i] = input[c][i] * g;
    }
    return true;
  }
}

registerProcessor('pitch-shifter', PitchShifterProcessor);
registerProcessor('noise-gate', NoiseGateProcessor);
