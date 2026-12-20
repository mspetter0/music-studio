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

/* ============================================================================
 * STUDIO 4 — vocal chain & premaster worklets
 *  - dynamic-eq: 8-band peaking EQ with per-band envelope-following dynamic cut
 *  - de-esser: split-band sibilance reduction (high band detector, high band gain)
 *  - gain-curve: applies a dB gain curve (vocal riding — section volume levelling)
 *  - formant-shifter: STFT cepstral envelope warp (formant shift, pitch untouched)
 *  - stereo-imager: mid/side width + mono bass (premaster stereo imager)
 * ========================================================================== */

function bqPeaking(fs, f0, gainDb, q) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI) / fs * Math.min(f0, fs * 0.49);
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
  const b0 = 1 + alpha * A;
  const b1 = -2 * cos;
  const b2 = 1 - alpha * A;
  const a0 = 1 + alpha / A;
  const a1 = -2 * cos;
  const a2 = 1 - alpha / A;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function bqBandPass(fs, f0, q) {
  const w0 = (2 * Math.PI) / fs * Math.min(f0, fs * 0.49);
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
  const b0 = alpha;
  const b2 = -alpha;
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  return { b0: b0 / a0, b1: 0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function bqHighPass(fs, f0, q) {
  const w0 = (2 * Math.PI) / fs * Math.min(f0, fs * 0.49);
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const b0 = (1 + cos) / 2;
  const b1 = -(1 + cos);
  const b2 = (1 + cos) / 2;
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function dbToLin(db) {
  return Math.pow(10, db / 20);
}

class DynamicEqProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const po = (options && options.processorOptions) || {};
    this.setBands(po.bands || []);
    this.port.onmessage = (event) => {
      const d = event.data || {};
      if (d.type === 'bands') this.setBands(d.bands || []);
    };
  }

  setBands(bands) {
    this.bands = bands.map((b) => ({
      ...b,
      det: bqBandPass(sampleRate, b.freq, b.q || 1.8),
      env: 0,
      dz1: 0,
      dz2: 0,
      lastGain: 999,
      bq: null,
      x1: 0,
      x2: 0,
      att: Math.exp(-1 / (0.004 * sampleRate)),
      rel: Math.exp(-1 / (0.09 * sampleRate)),
    }));
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }
    const chCount = Math.min(input.length, output.length);
    const frames = output[0].length;
    // copy input to output then process per band on the shared signal
    for (let c = 0; c < chCount; c++) output[c].set(input[c % input.length]);
    const active = (this.bands || []).filter((b) => b.on && (Math.abs(b.gainDb) > 0.01 || b.dynRangeDb > 0.01));
    if (!active.length) return true;
    for (let bi = 0; bi < active.length; bi++) {
      const band = active[bi];
      const knee = 3;
      for (let c = 0; c < chCount; c++) {
        const x = output[c];
        let env = band.env;
        let dz1 = band.dz1;
        let dz2 = band.dz2;
        let bq = band.bq;
        let lastGain = band.lastGain;
        let x1 = band.x1;
        let x2 = band.x2;
        const det = band.det;
        for (let i = 0; i < frames; i++) {
          const v = x[i];
          const d = det.b0 * v + dz1;
          dz1 = det.b1 * v - det.a1 * d + dz2;
          dz2 = det.b2 * v - det.a2 * d;
          const abs = Math.abs(d);
          env = abs > env ? band.att * env + (1 - band.att) * abs : band.rel * env + (1 - band.rel) * abs;
          let over = 20 * Math.log10(env + 1e-9) - band.dynThresholdDb;
          let dynCut = 0;
          if (over > -knee) {
            if (over < knee) over = ((over + knee) * (over + knee)) / (4 * knee);
            dynCut = Math.min(band.dynRangeDb, over * (1 - 1 / Math.max(1.01, band.dynRatio || 2.5)));
          }
          const g = Math.max(-24, Math.min(12, band.gainDb - dynCut));
          if (!bq || Math.abs(g - lastGain) > 0.05) {
            bq = bqPeaking(sampleRate, band.freq, g, band.q || 1.8);
            lastGain = g;
          }
          const y = bq.b0 * v + x1;
          x1 = bq.b1 * v - bq.a1 * y + x2;
          x2 = bq.b2 * v - bq.a2 * y;
          x[i] = y;
        }
        // one state per channel (approximate: last channel wins for the detector envelope)
        band.env = env;
        band.dz1 = dz1;
        band.dz2 = dz2;
        band.bq = bq;
        band.lastGain = lastGain;
        band.x1 = x1;
        band.x2 = x2;
      }
    }
    return true;
  }
}

class DeEsserProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'threshold', defaultValue: -28, minValue: -60, maxValue: 0, automationRate: 'k-rate' },
      { name: 'amount', defaultValue: 4, minValue: 0, maxValue: 14, automationRate: 'k-rate' },
    ];
  }

  constructor(options) {
    super();
    const po = (options && options.processorOptions) || {};
    this.setFreq(po.freq || 6000);
    this.ratio = po.ratio || 4;
    this.att = Math.exp(-1 / (0.0015 * sampleRate));
    this.rel = Math.exp(-1 / (0.06 * sampleRate));
    this.port.onmessage = (event) => {
      const d = event.data || {};
      if (d.type === 'config') {
        if (d.freq) this.setFreq(d.freq);
        if (d.ratio) this.ratio = d.ratio;
      }
    };
  }

  setFreq(freq) {
    // lower crossover = cleaner split (less phase shift at the sibilance band itself)
    const fc = Math.max(2800, freq * 0.7);
    this.h1 = bqHighPass(sampleRate, fc, 0.7071);
    this.h2 = this.h1;
    this.state = [];
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }
    const chCount = Math.min(input.length, output.length);
    const frames = output[0].length;
    const threshold = parameters.threshold[0];
    const amount = parameters.amount[0];
    while (this.state.length < chCount) {
      this.state.push({ z1: 0, z2: 0, q1: 0, q2: 0, env: 0 });
    }
    for (let c = 0; c < chCount; c++) {
      const src = input[c % input.length];
      const o = output[c];
      const st = this.state[c];
      const h1c = this.h1;
      const h2c = this.h2;
      for (let i = 0; i < frames; i++) {
        const v = src[i];
        const h1 = h1c.b0 * v + st.z1;
        st.z1 = h1c.b1 * v - h1c.a1 * h1 + st.z2;
        st.z2 = h1c.b2 * v - h1c.a2 * h1;
        const high = h2c.b0 * h1 + st.q1;
        st.q1 = h2c.b1 * h1 - h2c.a1 * high + st.q2;
        st.q2 = h2c.b2 * h1 - h2c.a2 * high;
        const a = Math.abs(high);
        st.env = a > st.env ? this.att * st.env + (1 - this.att) * a : this.rel * st.env + (1 - this.rel) * a;
        const over = 20 * Math.log10(st.env + 1e-9) - threshold;
        const reduction = over > 0 ? Math.min(amount, over * (1 - 1 / this.ratio)) : 0;
        o[i] = v - high + high * dbToLin(-reduction);
      }
    }
    return true;
  }
}

class GainCurveProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const po = (options && options.processorOptions) || {};
    this.hop = po.hop || 0.01;
    this.frame = 0;
    this.setCurve(po.curve || []);
    this.port.onmessage = (event) => {
      const d = event.data || {};
      if (d.type === 'curve') {
        this.setCurve(d.curve || []);
        this.frame = 0;
      }
    };
  }

  setCurve(dB) {
    this.gains = new Float32Array(dB.length);
    for (let i = 0; i < dB.length; i++) this.gains[i] = dbToLin(dB[i]);
  }

  gainAt(t) {
    const g = this.gains;
    if (!g || !g.length) return 1;
    const x = t / this.hop;
    const i = Math.floor(x);
    if (i < 0) return g[0];
    if (i >= g.length - 1) return g[g.length - 1];
    const f = x - i;
    return g[i] * (1 - f) + g[i + 1] * f;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }
    const frames = output[0].length;
    for (let i = 0; i < frames; i++) {
      const g = this.gainAt((this.frame + i) / sampleRate);
      for (let c = 0; c < output.length; c++) {
        output[c][i] = (input[c % input.length] ? input[c % input.length][i] : 0) * g;
      }
    }
    this.frame += frames;
    return true;
  }
}

/* Radix-2 complex FFT for the formant shifter (size = 1024). */
function fftComplex(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) {
    re[i] /= n;
    im[i] /= n;
  }
}

class FormantShifterProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const po = (options && options.processorOptions) || {};
    this.N = 1024;
    this.HOP = 256;
    this.RING = 8192;
    this.semis = po.semis || 0;
    this.win = new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (this.N - 1));
    this.inRing = new Float32Array(this.RING);
    this.outRing = new Float32Array(this.RING);
    this.written = 0; // total input samples written
    this.frameStart = 0; // next frame start (multiple of HOP)
    this.emitted = 0; // total output samples emitted
    this.port.onmessage = (event) => {
      const d = event.data || {};
      if (d.type === 'semis') this.semis = d.semis || 0;
    };
  }

  processFrame() {
    const N = this.N;
    const R = this.RING;
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    const s = this.frameStart;
    for (let i = 0; i < N; i++) re[i] = this.inRing[(s + i) % R] * this.win[i];
    fftComplex(re, im, false);
    const r = Math.pow(2, this.semis / 12);
    if (Math.abs(r - 1) >= 0.002) {
      // log-magnitude → real cepstrum → lifter → envelope
      const cepRe = new Float32Array(N);
      const cepIm = new Float32Array(N);
      for (let k = 0; k <= N / 2; k++) cepRe[k] = Math.log(Math.max(Math.hypot(re[k], im[k]), 1e-6));
      for (let k = 1; k < N / 2; k++) cepRe[N - k] = cepRe[k];
      fftComplex(cepRe, cepIm, true);
      const lifter = 36;
      for (let k = 1; k < lifter; k++) {
        const w = 0.5 + 0.5 * Math.cos((Math.PI * k) / lifter);
        cepRe[k] *= w;
        cepRe[N - k] *= w;
      }
      for (let k = lifter; k <= N - lifter; k++) cepRe[k] = 0;
      cepIm.fill(0);
      fftComplex(cepRe, cepIm, false);
      const env = new Float32Array(N / 2 + 1);
      for (let k = 0; k <= N / 2; k++) env[k] = Math.exp(Math.min(20, cepRe[k]));
      for (let k = 1; k < N / 2; k++) {
        const src = k / r;
        let envW;
        if (src <= N / 2) {
          const k0 = Math.floor(src);
          const k1 = Math.min(N / 2, k0 + 1);
          const f = src - k0;
          envW = env[k0] * (1 - f) + env[k1] * f;
        } else envW = env[N / 2];
        const ratio = Math.max(0.2, Math.min(5, envW / Math.max(env[k], 1e-9)));
        re[k] *= ratio;
        im[k] *= ratio;
        re[N - k] = re[k];
        im[N - k] = -im[k];
      }
    }
    fftComplex(re, im, true);
    for (let i = 0; i < N; i++) {
      const p = (s + i) % R;
      this.outRing[p] += re[i] * this.win[i];
    }
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }
    const frames = output[0].length;
    const R = this.RING;
    const ch = input[0];
    for (let i = 0; i < frames; i++) {
      this.inRing[this.written % R] = ch[i];
      this.written++;
    }
    while (this.frameStart + this.N <= this.written) {
      this.processFrame();
      this.frameStart += this.HOP;
    }
    // emit samples whose covering frames have all been added (latency = HOP)
    for (let i = 0; i < frames; i++) {
      const p = this.emitted % R;
      const v = this.emitted <= this.frameStart - this.HOP ? this.outRing[p] : 0;
      this.outRing[p] = 0;
      for (let c = 0; c < output.length; c++) output[c][i] = v;
      this.emitted++;
    }
    return true;
  }
}

class StereoImagerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'width', defaultValue: 1, minValue: 0, maxValue: 1.5, automationRate: 'k-rate' },
      { name: 'bassMonoHz', defaultValue: 0, minValue: 0, maxValue: 400, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.hp = null;
    this.state = { z1: 0, z2: 0 };
    this.lastHz = -1;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }
    const frames = output[0].length;
    const width = parameters.width[0];
    const bassHz = parameters.bassMonoHz[0];
    const L = input[0];
    const Rch = input[1] || input[0];
    if (bassHz > 20 && (!this.hp || Math.abs(bassHz - this.lastHz) > 1)) {
      this.hp = bqHighPass(sampleRate, bassHz, 0.7071);
      this.lastHz = bassHz;
    }
    const oL = output[0];
    const oR = output[1] || output[0];
    let z1 = this.state.z1;
    let z2 = this.state.z2;
    for (let i = 0; i < frames; i++) {
      const l = L[i];
      const rr = Rch[i];
      const mid = (l + rr) * 0.5;
      let side = (l - rr) * 0.5;
      if (this.hp) {
        const y = this.hp.b0 * side + z1;
        z1 = this.hp.b1 * side - this.hp.a1 * y + z2;
        z2 = this.hp.b2 * side - this.hp.a2 * y;
        side = y;
      }
      side *= width;
      oL[i] = mid + side;
      if (output.length > 1) oR[i] = mid - side;
    }
    this.state.z1 = z1;
    this.state.z2 = z2;
    return true;
  }
}

registerProcessor('dynamic-eq', DynamicEqProcessor);
registerProcessor('de-esser', DeEsserProcessor);
registerProcessor('gain-curve', GainCurveProcessor);
registerProcessor('formant-shifter', FormantShifterProcessor);
registerProcessor('stereo-imager', StereoImagerProcessor);
