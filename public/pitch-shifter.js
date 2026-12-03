/**
 * STUDIO 4 audio worklets.
 *  - pitch-shifter: two-grain delay-line pitch shifter (length preserving), driven by a
 *    per-10 ms ratio curve sent from the main thread. The two read heads sit half a grain apart
 *    and are cross-faded with raised-cosine windows whose sum is 1, so the seam falls where a
 *    head's weight is 0 and the overlap never changes the level. Stereo is preserved (both
 *    channels share the grain phase).
 *  - noise-gate: envelope-following gate with attack/release smoothing (stereo-linked).
 *  - record-limiter: look-ahead brickwall limiter, used for the take and for the master output;
 *    linear below its ceiling.
 *  - record-tap: hands the raw float samples of the input to the main thread in blocks, so a
 *    take is stored as PCM exactly as it was captured (no lossy codec, no 0 dBFS clamp).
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
    const po0 = (options && options.processorOptions) || {};
    this.grain = Math.max(128, Math.floor(sampleRate * (po0.grain || GRAIN_SECONDS)));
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
    const chans = Math.max(input.length, output.length);
    while (this.bufs.length < chans) this.bufs.push(new Float32Array(this.size));
    const mix = parameters.mix ? parameters.mix[0] : 1;
    const frames = output[0].length;
    const L = this.grain;
    const half = L * 0.5;
    const sr = sampleRate;
    const inCh = input.length;

    for (let i = 0; i < frames; i++) {
      const ratio = this.ratioAt(this.offset + this.frame / sr);
      this.phase += 1 - ratio;
      if (this.phase >= L) this.phase -= L;
      else if (this.phase < 0) this.phase += L;
      // Two grains half a grain apart. Each read head has weight 0 exactly where it wraps back,
      // and the weights sum to 1, so neither the seam nor the overlap changes the level.
      // (The old structure put the second head a full grain away and cross-faded with sin/cos:
      // at every wrap a full grain of audio was swapped in at weight 1, which showed up as a
      // comb-filtered, ~5 dB louder, "broken" vocal.)
      const ph1 = this.phase;
      const ph2 = this.phase < half ? this.phase + half : this.phase - half;
      const w1 = 0.5 - 0.5 * Math.cos((2 * Math.PI * ph1) / L);
      const w2 = 1 - w1;
      for (let c = 0; c < chans; c++) {
        const buf = this.bufs[c];
        const src = input[c % inCh];
        const dry = src ? src[i] : 0;
        buf[this.w] = dry;
        const shifted = this.read(buf, ph1) * w1 + this.read(buf, ph2) * w2;
        output[c][i] = dry * (1 - mix) + shifted * mix;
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
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }
    const threshDb = parameters.threshold[0];
    const thresh = Math.pow(10, threshDb / 20);
    const floor = parameters.floor ? parameters.floor[0] : 0;
    const frames = output[0].length;
    const inCh = input.length;

    for (let i = 0; i < frames; i++) {
      let peak = 0;
      for (let c = 0; c < inCh; c++) {
        const v = Math.abs(input[c][i]);
        if (v > peak) peak = v;
      }
      // envelope follower (one linked envelope for left and right, so the image never leans)
      this.env = peak > this.env ? peak : this.env * this.release + peak * (1 - this.release);
      const target = this.env > thresh ? 1 : 0;
      const coeff = target > this.gain ? this.attack : this.release;
      this.gain = this.gain * coeff + target * (1 - coeff);
      const g = floor + (1 - floor) * this.gain;
      for (let c = 0; c < output.length; c++) {
        const src = input[c % inCh];
        output[c][i] = src[i] * g;
      }
    }
    return true;
  }
}

class RecordLimiterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'ceiling', defaultValue: 0.944, minValue: 0.5, maxValue: 1, automationRate: 'k-rate' },
      { name: 'lookahead', defaultValue: 0.003, minValue: 0.0005, maxValue: 0.02, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    // maximum look-ahead line: 20 ms at the context rate (allocated once)
    this.maxDelay = Math.max(256, Math.ceil(sampleRate * 0.02) + 8);
    this.lines = [];
    this.w = 0;
    this.n = 0;
    this.gain = 1;
    this.release = Math.exp(-1 / (0.12 * sampleRate)); // 120 ms
    // sliding-window maximum over the look-ahead window (monotonic deque)
    this.dqIdx = new Int32Array(this.maxDelay + 2);
    this.dqVal = new Float32Array(this.maxDelay + 2);
    this.dqHead = 0;
    this.dqTail = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }
    const ceiling = Math.min(1, parameters.ceiling[0]);
    const delay = Math.max(8, Math.min(this.maxDelay - 4, Math.round(parameters.lookahead[0] * sampleRate)));
    while (this.lines.length < input.length) this.lines.push(new Float32Array(this.maxDelay));
    const frames = output[0].length;
    const chCount = Math.min(input.length, output.length);

    for (let i = 0; i < frames; i++) {
      // ---- write the incoming frame and keep the window maximum up to date
      let peak = 0;
      for (let c = 0; c < chCount; c++) {
        const v = input[c][i];
        this.lines[c][this.w] = v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      this.w = (this.w + 1) % this.maxDelay;
      this.n++;

      while (this.dqTail > this.dqHead && this.dqVal[this.dqTail - 1] <= peak) this.dqTail--;
      this.dqIdx[this.dqTail] = this.n;
      this.dqVal[this.dqTail] = peak;
      this.dqTail++;
      while (this.dqHead < this.dqTail && this.dqIdx[this.dqHead] <= this.n - delay) this.dqHead++;
      if (this.dqHead > 4096) {
        // compact the deque so the indices never overflow
        const shift = this.dqHead;
        for (let k = shift; k < this.dqTail; k++) {
          this.dqIdx[k - shift] = this.dqIdx[k];
          this.dqVal[k - shift] = this.dqVal[k];
        }
        this.dqTail -= shift;
        this.dqHead = 0;
      }
      const windowPeak = this.dqHead < this.dqTail ? this.dqVal[this.dqHead] : 0;

      // ---- gain that keeps the sample leaving the line under the ceiling, attack is instant
      const target = windowPeak > ceiling ? ceiling / windowPeak : 1;
      this.gain = target < this.gain ? target : this.gain * this.release + target * (1 - this.release);
      if (this.gain > 1) this.gain = 1;

      const read = (this.w - delay + this.maxDelay) % this.maxDelay;
      for (let c = 0; c < chCount; c++) {
        let y = this.lines[c][read] * this.gain;
        // final safety: nothing ever leaves the limiter above the ceiling
        if (y > ceiling) y = ceiling;
        else if (y < -ceiling) y = -ceiling;
        output[c][i] = y;
      }
    }
    return true;
  }
}

class RecordTapProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const po = (options && options.processorOptions) || {};
    // ~85 ms of audio per message: few enough messages to stay cheap, small enough that a
    // stopped recording loses nothing meaningful
    this.blockFrames = po.blockFrames || Math.round(sampleRate * 0.085);
    this.blocks = [];
    this.fill = 0;
    this.channels = 0;
    this.port.onmessage = (event) => {
      const d = event.data || {};
      if (d.type === 'flush') {
        this.flush();
        this.port.postMessage({ type: 'flushed' });
      }
    };
  }

  ensure(channels) {
    if (this.channels === channels) return;
    this.channels = channels;
    this.blocks = [];
    for (let c = 0; c < channels; c++) this.blocks.push(new Float32Array(this.blockFrames));
    this.fill = 0;
  }

  flush() {
    if (!this.fill) return;
    const out = [];
    const transfer = [];
    for (let c = 0; c < this.blocks.length; c++) {
      const part = this.blocks[c].slice(0, this.fill);
      out.push(part);
      transfer.push(part.buffer);
    }
    this.port.postMessage({ type: 'block', ch: out, frames: this.fill }, transfer);
    for (let c = 0; c < this.blocks.length; c++) this.blocks[c].fill(0);
    this.fill = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (output && output.length) for (let c = 0; c < output.length; c++) output[c].fill(0);
    if (!input || input.length === 0) return true;
    this.ensure(input.length);
    const frames = input[0].length;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < this.channels; c++) this.blocks[c][this.fill] = input[c][i];
      this.fill++;
      if (this.fill >= this.blockFrames) this.flush();
    }
    return true;
  }
}

registerProcessor('pitch-shifter', PitchShifterProcessor);
registerProcessor('noise-gate', NoiseGateProcessor);
registerProcessor('record-limiter', RecordLimiterProcessor);
registerProcessor('record-tap', RecordTapProcessor);
