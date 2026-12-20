/**
 * STUDIO 4 pure DSP toolbox (no WebAudio / DOM dependency).
 *
 * Every function here works on plain channel arrays (`Pcm`) so the same code can be unit-tested
 * in Node and called from the browser engine / store (the engine converts to/from AudioBuffer).
 * The audio worklets in `public/pitch-shifter.js` mirror the real-time processors implemented
 * here (pitch shift, dynamic EQ, de-esser, gain curve, formant, stereo imager) so live playback
 * and offline WAV renders produce the same sound.
 */
import type { Eq8Band, EqSettings, HarmonyInterval, ScaleName } from '../types';

export interface Pcm {
  sampleRate: number;
  channels: Float32Array[];
}

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const dbToLin = (db: number) => Math.pow(10, db / 20);
const linToDb = (lin: number) => 20 * Math.log10(Math.max(lin, 1e-9));

/* ------------------------------------------------------------------ basics */

export function pcmFromAudioBuffer(buffer: AudioBuffer): Pcm {
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  return { sampleRate: buffer.sampleRate, channels };
}

export function audioBufferFromPcm(ctx: BaseAudioContext, pcm: Pcm): AudioBuffer {
  const buffer = ctx.createBuffer(Math.max(1, pcm.channels.length), Math.max(1, pcm.channels[0]?.length ?? 1), pcm.sampleRate);
  for (let c = 0; c < pcm.channels.length; c++) buffer.getChannelData(c).set(pcm.channels[c]);
  return buffer;
}

export function pcmDuration(pcm: Pcm): number {
  return (pcm.channels[0]?.length ?? 0) / pcm.sampleRate;
}

export function toMonoPcm(pcm: Pcm): Float32Array {
  const n = pcm.channels[0]?.length ?? 0;
  if (pcm.channels.length === 1) return pcm.channels[0];
  const out = new Float32Array(n);
  for (const ch of pcm.channels) for (let i = 0; i < n; i++) out[i] += ch[i];
  for (let i = 0; i < n; i++) out[i] /= pcm.channels.length;
  return out;
}

export function clonePcm(pcm: Pcm): Pcm {
  return { sampleRate: pcm.sampleRate, channels: pcm.channels.map((c) => new Float32Array(c)) };
}

export function monoToPcm(mono: Float32Array, sampleRate: number): Pcm {
  return { sampleRate, channels: [mono] };
}

export function peakOfPcm(pcm: Pcm): number {
  let peak = 0;
  for (const ch of pcm.channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
    }
  }
  return peak;
}

export function rmsOfPcm(pcm: Pcm): number {
  let sum = 0;
  let n = 0;
  for (const ch of pcm.channels) {
    for (let i = 0; i < ch.length; i++) {
      sum += ch[i] * ch[i];
      n++;
    }
  }
  return Math.sqrt(sum / Math.max(1, n));
}

function nearestPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/* --------------------------------------------------------------------- FFT */

export function fft(re: Float32Array, im: Float32Array): void {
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
    const ang = (-2 * Math.PI) / len;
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
}

export function ifft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 0; i < n; i++) im[i] = -im[i];
  fft(re, im);
  for (let i = 0; i < n; i++) {
    re[i] /= n;
    im[i] = -im[i] / n;
  }
}

function hannWin(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

/** Resample mono signal by linear interpolation. */
export function resampleMono(data: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return data;
  const ratio = from / to;
  const len = Math.floor(data.length / ratio);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = data[i0] ?? 0;
    const b = data[i0 + 1] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/* ---------------------------------------------------------------- biquads */

export interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export function peaking(fs: number, f0: number, gainDb: number, q: number): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * clamp(f0, 10, fs * 0.49)) / fs;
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

export function bandPass(fs: number, f0: number, q: number): Biquad {
  const w0 = (2 * Math.PI * clamp(f0, 10, fs * 0.49)) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
  const b0 = alpha;
  const b1 = 0;
  const b2 = -alpha;
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function highPassBq(fs: number, f0: number, q = 0.7071): Biquad {
  const w0 = (2 * Math.PI * clamp(f0, 5, fs * 0.49)) / fs;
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

export function lowShelf(fs: number, f0: number, gainDb: number, q = 0.7071): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * clamp(f0, 10, fs * 0.49)) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const b0 = A * (A + 1 - (A - 1) * cos + twoSqrtAAlpha);
  const b1 = 2 * A * (A - 1 - (A + 1) * cos);
  const b2 = A * (A + 1 - (A - 1) * cos - twoSqrtAAlpha);
  const a0 = A + 1 + (A - 1) * cos + twoSqrtAAlpha;
  const a1 = -2 * (A - 1 + (A + 1) * cos);
  const a2 = A + 1 + (A - 1) * cos - twoSqrtAAlpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function highShelfBq(fs: number, f0: number, gainDb: number, q = 0.7071): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * clamp(f0, 10, fs * 0.49)) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const b0 = A * (A + 1 + (A - 1) * cos + twoSqrtAAlpha);
  const b1 = -2 * A * (A - 1 + (A + 1) * cos);
  const b2 = A * (A + 1 + (A - 1) * cos - twoSqrtAAlpha);
  const a0 = A + 1 - (A - 1) * cos + twoSqrtAAlpha;
  const a1 = 2 * (A - 1 - (A + 1) * cos);
  const a2 = A + 1 - (A - 1) * cos - twoSqrtAAlpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Apply a biquad chain to one channel (Direct Form II transposed). */
export function applyBiquadChain(input: Float32Array, chain: Biquad[]): Float32Array {
  let src = input;
  for (const c of chain) {
    const out = new Float32Array(src.length);
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < src.length; i++) {
      const x = src[i];
      const y = c.b0 * x + z1;
      z1 = c.b1 * x - c.a1 * y + z2;
      z2 = c.b2 * x - c.a2 * y;
      out[i] = y;
    }
    src = out;
  }
  return src === input ? new Float32Array(input) : src;
}

/* ------------------------------------------------------------- loudness */

export function measureLufsPcm(pcm: Pcm): number {
  const fs = pcm.sampleRate;
  const shelf = highShelfBq(fs, 1681.9744509555319, 3.99984385397, 0.7071752);
  const hp = highPassBq(fs, 38.13547087602444, 0.5003270373);
  const chans: Float32Array[] = [];
  for (let c = 0; c < Math.min(2, pcm.channels.length); c++) {
    chans.push(applyBiquadChain(pcm.channels[c], [shelf, hp]));
  }
  if (!chans.length) return -70;
  const block = Math.floor(fs * 0.4);
  const step = Math.floor(fs * 0.1);
  const blocks: number[] = [];
  for (let start = 0; start + block <= chans[0].length; start += step) {
    let sum = 0;
    for (const ch of chans) {
      for (let i = start; i < start + block; i++) sum += ch[i] * ch[i];
    }
    const z = sum / (block * chans.length);
    const l = -0.691 + 10 * Math.log10(Math.max(z, 1e-12));
    if (l > -70) blocks.push(z);
  }
  if (!blocks.length) return -70;
  const meanAll = blocks.reduce((a, b) => a + b, 0) / blocks.length;
  const relativeGate = -0.691 + 10 * Math.log10(Math.max(meanAll, 1e-12)) - 10;
  const gated = blocks.filter((z) => -0.691 + 10 * Math.log10(Math.max(z, 1e-12)) > relativeGate);
  if (!gated.length) return -70;
  const mean = gated.reduce((a, b) => a + b, 0) / gated.length;
  return -0.691 + 10 * Math.log10(Math.max(mean, 1e-12));
}

/**
 * True-peak estimate: 4× oversampling with a windowed-sinc interpolator (5 taps each side).
 * Catches inter-sample overs the sample peak misses (e.g. a 0 dBFS fs/4 tone reads −0 dBTP).
 */
let truePeakKernels: Float32Array[] | null = null;
const TRUE_PEAK_HALF = 6;

function truePeakKernelSet(): Float32Array[] {
  if (truePeakKernels) return truePeakKernels;
  const kernels: Float32Array[] = [];
  const HALF = TRUE_PEAK_HALF;
  for (let phase = 1; phase <= 3; phase++) {
    const frac = phase / 4;
    const k = new Float32Array(HALF * 2);
    let sum = 0;
    for (let t = -HALF + 1; t <= HALF; t++) {
      const x = t - frac;
      const sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const win = 0.5 + 0.5 * Math.cos((Math.PI * x) / (HALF + 1));
      const v = sinc * win;
      k[t + HALF - 1] = v;
      sum += v;
    }
    for (let t = 0; t < k.length; t++) k[t] /= sum;
    kernels.push(k);
  }
  truePeakKernels = kernels;
  return kernels;
}

/** True peak (linear) of one channel — 4× oversampling with a 12-tap sinc polyphase filter. */
export function truePeakOfChannel(ch: Float32Array): number {
  const n = ch.length;
  let maxPeak = samplePeak(ch);
  const kernels = truePeakKernelSet();
  const HALF = TRUE_PEAK_HALF;
  for (let i = 1; i < n - 1; i++) {
    for (const k of kernels) {
      let v = 0;
      for (let t = 0; t < k.length; t++) {
        const idx = i + t - (HALF - 1);
        v += (idx >= 0 && idx < n ? ch[idx] : 0) * k[t];
      }
      const av = Math.abs(v);
      if (av > maxPeak) maxPeak = av;
    }
  }
  return maxPeak;
}

/** True peak of a live meter window in dBFS (fast enough for 60 ms meter updates). */
export function truePeakDbOfWindow(samples: Float32Array): number {
  return linToDb(truePeakOfChannel(samples));
}

export function measureTruePeakPcm(pcm: Pcm): number {
  let maxPeak = 0;
  for (const ch of pcm.channels) maxPeak = Math.max(maxPeak, truePeakOfChannel(ch));
  return linToDb(maxPeak);
}

function samplePeak(ch: Float32Array): number {
  let p = 0;
  for (let i = 0; i < ch.length; i++) {
    const a = Math.abs(ch[i]);
    if (a > p) p = a;
  }
  return p;
}

export function measureSamplePeakDb(pcm: Pcm): number {
  let p = 0;
  for (const ch of pcm.channels) p = Math.max(p, samplePeak(ch));
  return linToDb(p);
}

/* ------------------------------------------------------------- stereo */

export interface StereoStats {
  correlation: number;
  sideToMidDb: number;
  width: number; // 0 (mono) .. ~1.5 (very wide)
  mono: boolean;
}

export function measureStereoStats(pcm: Pcm): StereoStats {
  if (pcm.channels.length < 2) return { correlation: 1, sideToMidDb: -120, width: 0, mono: true };
  const L = pcm.channels[0];
  const R = pcm.channels[1];
  const n = Math.min(L.length, R.length);
  let sLL = 0;
  let sRR = 0;
  let sLR = 0;
  let mid = 0;
  let side = 0;
  for (let i = 0; i < n; i++) {
    const l = L[i];
    const r = R[i];
    sLL += l * l;
    sRR += r * r;
    sLR += l * r;
    const m = (l + r) * 0.5;
    const s = (l - r) * 0.5;
    mid += m * m;
    side += s * s;
  }
  const corr = sLR / Math.sqrt(sLL * sRR + 1e-12);
  const sideToMidDb = 10 * Math.log10(Math.max(side, 1e-12) / Math.max(mid, 1e-12));
  const width = clamp(Math.sqrt(side / Math.max(mid + side, 1e-12)) * 1.8, 0, 1.5);
  return { correlation: corr, sideToMidDb, width, mono: false };
}

/** Mid/side stereo width (+ optional mono bass below `bassMonoHz`). */
export function stereoWidthPcm(pcm: Pcm, width: number, bassMonoHz = 0): Pcm {
  if (pcm.channels.length < 2) return clonePcm(pcm);
  const L = pcm.channels[0];
  const R = pcm.channels[1];
  const n = Math.min(L.length, R.length);
  const mid = new Float32Array(n);
  let side: Float32Array = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mid[i] = (L[i] + R[i]) * 0.5;
    side[i] = (L[i] - R[i]) * 0.5 * width;
  }
  if (bassMonoHz > 20) side = applyBiquadChain(side, [highPassBq(pcm.sampleRate, bassMonoHz, 0.7071)]);
  const oL = new Float32Array(n);
  const oR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    oL[i] = mid[i] + side[i];
    oR[i] = mid[i] - side[i];
  }
  return { sampleRate: pcm.sampleRate, channels: [oL, oR] };
}

/** Stereo doubler: one harmony take split into decorrelated L/R with a tiny Haas delay. */
export function stereoDoublePcm(pcm: Pcm, delayMs = 14, mix = 0.5): Pcm {
  const sr = pcm.sampleRate;
  const mono = toMonoPcm(pcm);
  const n = mono.length;
  const d1 = (delayMs / 1000) * sr;
  const d2 = ((delayMs * 1.55) / 1000) * sr;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const dry = 0.72;
  const wet = clamp(mix, 0.1, 0.7);
  // Fractional delay read with a slow ±1.5 ms modulation (opposite phase on L/R): the two
  // sides never stay phase-locked, so even a pure tone spreads out like a doubled take.
  const read = (pos: number): number => {
    if (pos < 0) return 0;
    const i0 = Math.floor(pos);
    const fr = pos - i0;
    const a = mono[Math.min(n - 1, i0)];
    const b = mono[Math.min(n - 1, i0 + 1)];
    return a + (b - a) * fr;
  };
  const modDepth = 0.0015 * sr;
  for (let i = 0; i < n; i++) {
    const mod = Math.sin((2 * Math.PI * 0.7 * i) / sr) * modDepth;
    const a = mono[i] * dry;
    const lDel = read(i - d1 - mod) * wet;
    const rDel = read(i - d2 + mod) * wet;
    L[i] = a + lDel;
    R[i] = a - rDel;
  }
  // keep the peak safe (doubling can add up to ~1.4×)
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  if (peak > 0.98) {
    const g = 0.98 / peak;
    for (let i = 0; i < n; i++) {
      L[i] *= g;
      R[i] *= g;
    }
  }
  return { sampleRate: sr, channels: [L, R] };
}

/* ------------------------------------------------------- soft clip · limiter */

export function softClipPcm(pcm: Pcm, driveDb: number, ceiling = 0.96): Pcm {
  const g = dbToLin(driveDb);
  const norm = Math.tanh(g);
  return {
    sampleRate: pcm.sampleRate,
    channels: pcm.channels.map((ch) => {
      const out = new Float32Array(ch.length);
      for (let i = 0; i < ch.length; i++) out[i] = (Math.tanh(ch[i] * g) / norm) * ceiling;
      return out;
    }),
  };
}

/**
 * Pure-JS look-ahead brickwall limiter (same algorithm as the `record-limiter` worklet).
 * Linear below the ceiling — verified by the THD+N unit test.
 */
export function lookaheadLimiterPcm(
  pcm: Pcm,
  opts: { ceiling: number; lookaheadMs?: number; releaseMs?: number },
): Pcm {
  const sr = pcm.sampleRate;
  const ceiling = Math.min(1, opts.ceiling);
  const delay = Math.max(4, Math.round(((opts.lookaheadMs ?? 3) / 1000) * sr));
  const release = Math.exp(-1 / (((opts.releaseMs ?? 120) / 1000) * sr));
  const chCount = pcm.channels.length;
  const n = pcm.channels[0].length;
  const lines = pcm.channels.map((ch) => new Float32Array(ch));
  const out = pcm.channels.map(() => new Float32Array(n));
  let gain = 1;
  // sliding window maximum over the look-ahead window
  const dqIdx = new Int32Array(n + 2);
  const dqVal = new Float32Array(n + 2);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < n; i++) {
    let peak = 0;
    for (let c = 0; c < chCount; c++) peak = Math.max(peak, Math.abs(pcm.channels[c][i]));
    while (tail > head && dqVal[tail - 1] <= peak) tail--;
    dqIdx[tail] = i;
    dqVal[tail] = peak;
    tail++;
    while (head < tail && dqIdx[head] <= i - delay) head++;
    const windowPeak = head < tail ? dqVal[head] : 0;
    const target = windowPeak > ceiling ? ceiling / windowPeak : 1;
    gain = target < gain ? target : gain * release + target * (1 - release);
    if (gain > 1) gain = 1;
    const read = i - delay;
    for (let c = 0; c < chCount; c++) {
      let y = read >= 0 ? lines[c][read] * gain : 0;
      if (y > ceiling) y = ceiling;
      else if (y < -ceiling) y = -ceiling;
      out[c][i] = y;
    }
  }
  return { sampleRate: sr, channels: out };
}

/** THD+N (%) of a sine segment (fundamental ±20 Hz removed from the energy). */
export function thdPlusNPercent(mono: Float32Array, sampleRate: number, f0: number, start = 0.6, dur = 1.0): number {
  const a = Math.floor(start * sampleRate);
  const b = Math.min(mono.length, Math.floor((start + dur) * sampleRate));
  const len = b - a;
  if (len < 512) return 0;
  const size = nearestPow2(len);
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const win = hannWin(len);
  let mean = 0;
  for (let i = 0; i < len; i++) mean += mono[a + i];
  mean /= len;
  for (let i = 0; i < len; i++) re[i] = (mono[a + i] - mean) * win[i];
  fft(re, im);
  const binHz = sampleRate / size;
  let total = 0;
  let fund = 0;
  const fundBin = f0 / binHz;
  for (let k = 1; k < size / 2; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    total += p;
    if (Math.abs(k - fundBin) <= Math.max(2, fundBin * 20 / f0)) fund += p;
  }
  return 100 * Math.sqrt(Math.max(total - fund, 1e-30) / Math.max(fund, 1e-30));
}

/* --------------------------------------------------------------- analysis */

/** Energy of a mono signal's FFT magnitude spectrum (averaged over spread windows). */
export function averageMagnitude(mono: Float32Array, sampleRate: number, size = 8192, frames = 10): Float32Array {
  const mag = new Float32Array(size / 2);
  const win = hannWin(size);
  const count = Math.min(frames, Math.max(1, Math.floor(mono.length / size)));
  let used = 0;
  for (let f = 0; f < count; f++) {
    const start = Math.floor((mono.length - size) * (count === 1 ? 0.5 : f / (count - 1)));
    if (start < 0) continue;
    const re = new Float32Array(size);
    const im = new Float32Array(size);
    for (let i = 0; i < size; i++) re[i] = mono[start + i] * win[i];
    fft(re, im);
    for (let i = 0; i < size / 2; i++) mag[i] += Math.hypot(re[i], im[i]);
    used++;
  }
  if (used > 0) for (let i = 0; i < mag.length; i++) mag[i] /= used;
  return mag;
}

/** Chroma vector (12 pitch classes, normalized) from a magnitude spectrum. */
export function chromaFromMag(mag: Float32Array, sampleRate: number): number[] {
  const chroma = new Array(12).fill(0);
  const binHz = sampleRate / (mag.length * 2);
  for (let i = 3; i < mag.length; i++) {
    const f = i * binHz;
    if (f < 55 || f > 5000) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    // fractional pitch-class split: a coarse FFT bin between two semitones (common at bass
    // frequencies) shares its energy by log-pitch distance instead of snapping to one class
    const fl = Math.floor(midi);
    const frac = midi - fl;
    const pc0 = ((fl % 12) + 12) % 12;
    const pc1 = (pc0 + 1) % 12;
    // low fundamentals carry the tonal centre → slightly higher weight
    const w = f < 260 ? 2 : 1;
    const e = w * mag[i] * mag[i];
    chroma[pc0] += e * (1 - frac);
    chroma[pc1] += e * frac;
  }
  const sum = chroma.reduce((a, b) => a + b, 0) || 1;
  return chroma.map((v) => v / sum);
}

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(a: number[], b: number[]): number {
  const ma = a.reduce((x, y) => x + y, 0) / a.length;
  const mb = b.reduce((x, y) => x + y, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db + 1e-12);
}

export interface KeyScaleGuess {
  key: string;
  scale: 'major' | 'minor';
  confidence: number;
}

/** Krumhansl-Schmuckler key/scale detection on a pure PCM signal. */
export function detectKeyScalePcm(pcm: Pcm): KeyScaleGuess {
  const mono = toMonoPcm(pcm);
  const mag = averageMagnitude(mono, pcm.sampleRate, 8192, 12);
  const chroma = chromaFromMag(mag, pcm.sampleRate);
  // Opening harmony usually states the tonic: a relative major/minor pair shares every scale note
  // (C major ↔ A minor), so the bass pitch class of the first ~1.2 s breaks the tie.
  const openLen = Math.min(mono.length, Math.round(1.2 * pcm.sampleRate));
  const openChroma = chromaFromMag(averageMagnitude(mono.subarray(0, openLen), pcm.sampleRate, 8192, 2), pcm.sampleRate);
  let openingPc = 0;
  for (let i = 1; i < 12; i++) if (openChroma[i] > openChroma[openingPc]) openingPc = i;
  let best: KeyScaleGuess = { key: 'C', scale: 'major', confidence: -1 };
  let bestRank = -Infinity;
  for (let root = 0; root < 12; root++) {
    const rotated = chroma.slice(root).concat(chroma.slice(0, root));
    const maj = correlate(rotated, MAJOR_PROFILE);
    const min = correlate(rotated, MINOR_PROFILE);
    const bonus = root === openingPc ? 0.09 : 0;
    if (maj + bonus > bestRank) {
      bestRank = maj + bonus;
      best = { key: NOTE_NAMES[root], scale: 'major', confidence: maj };
    }
    if (min + bonus > bestRank) {
      bestRank = min + bonus;
      best = { key: NOTE_NAMES[root], scale: 'minor', confidence: min };
    }
  }
  return { ...best, confidence: Math.max(0, Math.min(1, best.confidence)) };
}

export interface BpmGuess {
  bpm: number;
  confidence: number;
  /** onset envelope step (seconds) used for the estimate */
  hopSec: number;
}

/**
 * Tempo detection: spectral-flux onset envelope → autocorrelation → tempo prior with
 * octave (half/double) disambiguation. Handles 55–200 BPM; returns one decimal.
 */
export function detectBpmPcm(pcm: Pcm): BpmGuess {
  const sr = 11025;
  const mono16k = resampleMono(toMonoPcm(pcm), pcm.sampleRate, sr);
  const n = mono16k.length;
  const size = 1024;
  const hop = 256;
  const hopSec = hop / sr;
  const win = hannWin(size);
  const frames = Math.max(0, Math.floor((n - size) / hop) + 1);
  if (frames < 8) return { bpm: 120, confidence: 0, hopSec };

  const flux = new Float32Array(frames);
  let prevMag = new Float32Array(size / 2);
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    for (let i = 0; i < size; i++) re[i] = mono16k[start + i] * win[i];
    im.fill(0);
    fft(re, im);
    let sum = 0;
    for (let k = 1; k < size / 2; k++) {
      const m = Math.log1p(Math.hypot(re[k], im[k]) * 10);
      const d = m - prevMag[k];
      if (d > 0) sum += d;
      prevMag[k] = m;
    }
    flux[f] = sum;
  }
  // remove the local mean (adaptive threshold) → positive spikes at onsets
  const winLen = 16;
  const onset = new Float32Array(frames);
  let meanFlux = 0;
  for (let f = 0; f < frames; f++) {
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, f - winLen); j < Math.min(frames, f + winLen + 1); j++) {
      s += flux[j];
      c++;
    }
    const m = s / c;
    onset[f] = Math.max(0, flux[f] - m);
    meanFlux += onset[f];
  }
  meanFlux /= Math.max(1, frames);
  if (meanFlux < 1e-9) return { bpm: 120, confidence: 0, hopSec };
  // normalize
  let energy = 0;
  for (let f = 0; f < frames; f++) {
    onset[f] /= meanFlux;
    energy += onset[f] * onset[f];
  }

  const ac = (lag: number): number => {
    const L = Math.round(lag);
    if (L < 1 || L >= frames) return 0;
    let s = 0;
    for (let i = 0; i + L < frames; i++) s += onset[i] * onset[i + L];
    return s / Math.max(1e-9, energy);
  };
  // autocorrelation at fractional lag via linear interpolation
  const acF = (lagF: number): number => {
    const l0 = Math.floor(lagF);
    const fr = lagF - l0;
    return ac(l0) * (1 - fr) + ac(l0 + 1) * fr;
  };

  let bestBpm = 120;
  let bestScore = -Infinity;
  for (let bpm = 55; bpm <= 200; bpm += 0.5) {
    const lag = 60 / bpm / hopSec;
    let score = acF(lag);
    score += 0.5 * acF(lag * 2);
    if (lag / 2 >= 1) score += 0.4 * acF(lag / 2);
    // tempo prior: most music sits near 100-120; keeps half/double mistakes in check
    const prior = Math.exp(-Math.pow(Math.log2(bpm / 108) / 0.85, 2) / 2);
    score *= 0.55 + 0.45 * prior;
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }
  // Octave correction: a pulse train with eighth-note hats correlates strongly at half a beat
  // too, so only a *slow* candidate (< 74 BPM, the classic double-time ambiguity) is doubled
  // when its half-lag autocorrelation is nearly as strong (e.g. 60 → 120 BPM click track).
  let bpm = bestBpm;
  if (bpm < 74 && bpm * 2 <= 200) {
    const curLag = 60 / bpm / hopSec;
    const halfLag = 60 / (bpm * 2) / hopSec;
    if (halfLag >= 1 && acF(halfLag) > 0.55 * acF(curLag)) bpm *= 2;
  }
  // …and the reverse: a spurious double that has no autocorrelation at its own lag
  if (bpm > 150) {
    const l = 60 / bpm / hopSec;
    if (acF(l) < 0.35 && acF(l * 2) > acF(l) * 1.5) bpm /= 2;
  }
  // refine with parabolic interpolation of the autocorrelation peak
  const lagF = 60 / bpm / hopSec;
  const r0 = acF(lagF - 1);
  const r1 = acF(lagF);
  const r2 = acF(lagF + 1);
  const denom = r0 - 2 * r1 + r2;
  let refined = bpm;
  if (Math.abs(denom) > 1e-9) {
    const shift = 0.5 * (r0 - r2) / denom;
    const refinedLag = lagF + clamp(shift, -1, 1);
    refined = 60 / (refinedLag * hopSec);
  }
  const conf = clamp((bestScore - 0.15) * 1.4, 0, 1);
  return { bpm: Math.round(refined * 10) / 10, confidence: conf, hopSec };
}

/* ------------------------------------------------------ transient / timing */

export interface Transient {
  time: number; // seconds
  strength: number; // 0..1
}

/**
 * Onset / transient detector: energy + spectral flux on 5.3 ms hops; a transient is a sharp
 * attack where the flux rises above an adaptive threshold (min 90 ms apart).
 */
export function detectTransientsPcm(pcm: Pcm, opts: { sensitivity?: number; minGapMs?: number } = {}): Transient[] {
  const sr = pcm.sampleRate;
  const mono = toMonoPcm(pcm);
  const n = mono.length;
  const hop = 256;
  const size = 512;
  const hopSec = hop / sr;
  const win = hannWin(size);
  const frames = Math.max(0, Math.floor((n - size) / hop) + 1);
  if (frames < 4) return [];
  const flux = new Float32Array(frames);
  const energy = new Float32Array(frames);
  let prevMag = new Float32Array(size / 2);
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    let e = 0;
    for (let i = 0; i < size; i++) {
      const v = mono[start + i];
      e += v * v;
      re[i] = v * win[i];
    }
    energy[f] = Math.sqrt(e / size);
    im.fill(0);
    fft(re, im);
    let s = 0;
    for (let k = 2; k < size / 2; k++) {
      const m = Math.log1p(Math.hypot(re[k], im[k]) * 20);
      const d = m - prevMag[k];
      if (d > 0) s += d;
      prevMag[k] = m;
    }
    flux[f] = s;
  }
  let mean = 0;
  for (let f = 0; f < frames; f++) mean += flux[f];
  mean /= frames;
  let variance = 0;
  for (let f = 0; f < frames; f++) variance += (flux[f] - mean) ** 2;
  const std = Math.sqrt(variance / frames);
  const sens = opts.sensitivity ?? 1.25;
  const minGap = Math.max(1, Math.round(((opts.minGapMs ?? 90) / 1000) / hopSec));
  const maxEnergy = Math.max(...Array.from(energy), 1e-6);
  const out: Transient[] = [];
  let last = -minGap;
  for (let f = 1; f < frames - 1; f++) {
    const thresh = mean + std * sens;
    if (energy[f] < maxEnergy * 0.04) continue; // ignore silence / breaths
    // onsets are attacks: the energy must rise against the previous frames (note endings do not)
    if (energyRiseRatio(energy, f, 4) < 1.22) continue;
    if (flux[f] > thresh && flux[f] >= flux[f - 1] && flux[f] >= flux[f + 1] && f - last >= minGap) {
      // interpolate the peak position inside the hop
      const a = flux[f - 1];
      const b = flux[f];
      const c = flux[f + 1];
      const denom = a - 2 * b + c;
      const shift = Math.abs(denom) > 1e-9 ? clamp(0.5 * (a - c) / denom, -0.5, 0.5) : 0;
      const time = (f + shift) * hopSec + (size / 2) / sr; // onset ≈ window centre
      out.push({ time: Math.max(0, time), strength: clamp((flux[f] - thresh) / (std + 1e-9), 0, 1) });
      last = f;
    }
  }
  return out;
}

/**
 * Energy-rise onset detector supplement: a transient is an attack (energy jumps up), not the
 * tail of a decaying note. Used to filter out note endings the spectral flux also picks up.
 */
export function energyRiseRatio(energy: Float32Array, frame: number, lookback = 3): number {
  const prev = energy[Math.max(0, frame - lookback)];
  return energy[frame] / Math.max(prev, 1e-6);
}

/**
 * WSOLA time-scale of `input[start..end)` into an output of exactly `outLen` samples
 * (pitch preserved, natural phase continuity via similarity search).
 */
export function wsolaSlice(
  input: Float32Array[],
  sampleRate: number,
  start: number,
  end: number,
  outLen: number,
): Float32Array[] {
  const chCount = input.length;
  const srcLen = Math.max(1, end - start);
  const out = input.map(() => new Float32Array(Math.max(0, outLen)));
  if (outLen <= 0 || srcLen <= 0) return out;
  const ratio = srcLen / outLen;
  if (Math.abs(ratio - 1) < 0.002) {
    for (let c = 0; c < chCount; c++) {
      for (let i = 0; i < outLen; i++) {
        const p = Math.min(input[c].length - 1, start + i);
        out[c][i] = input[c][Math.max(0, p)];
      }
    }
    return out;
  }
  const frame = Math.max(64, Math.round(sampleRate * 0.032));
  const hop = Math.floor(frame / 2);
  const win = hannWin(frame);
  const search = Math.max(16, Math.round(sampleRate * 0.008));
  const frames = Math.max(1, Math.ceil(outLen / hop));
  const norm = new Float32Array(outLen);
  // we place frames at outPos = k*hop; gcd(hop, frame) normalisation makes the Hann sum smooth
  for (let c = 0; c < chCount; c++) {
    for (let k = 0; k < frames; k++) {
      const outPos = k * hop;
      if (outPos >= outLen) break;
      let ideal = start + Math.round(outPos * ratio);
      // keep the whole frame inside the source span (allow tiny overshoot into the neighbour)
      ideal = clamp(ideal, 0, Math.max(0, input[c].length - frame));
      let bestPos = ideal;
      if (k > 0) {
        // look for the position that best continues what the previous frame left after its hop
        const prevPos = (out as unknown as { _prev?: number[] })._prev?.[c] ?? ideal;
        const targetPos = Math.min(input[c].length - frame, prevPos + hop);
        let bestScore = -Infinity;
        const lo = Math.max(0, ideal - search);
        const hi = Math.min(input[c].length - frame, ideal + search);
        const stride = 4;
        for (let p = lo; p <= hi; p += stride) {
          let corr = 0;
          let ea = 0;
          let eb = 0;
          for (let i = 0; i < hop; i += 2) {
            const a = input[c][targetPos + i];
            const b = input[c][p + i];
            corr += a * b;
            ea += a * a;
            eb += b * b;
          }
          const score = corr / Math.sqrt(ea * eb + 1e-12);
          if (score > bestScore) {
            bestScore = score;
            bestPos = p;
          }
        }
      }
      const prev = (out as unknown as { _prev?: number[] })._prev;
      if (!prev) (out as unknown as { _prev?: number[] })._prev = new Array(chCount).fill(0);
      (out as unknown as { _prev: number[] })._prev[c] = bestPos;
      for (let i = 0; i < frame; i++) {
        const dp = outPos + i;
        if (dp >= outLen) break;
        const sp = bestPos + i;
        const s = sp >= 0 && sp < input[c].length ? input[c][sp] : 0;
        out[c][dp] += s * win[i];
        if (c === 0) norm[dp] += win[i];
      }
    }
  }
  // frames sit hop apart with 50% overlap → Hann sum is 1; near the end compensate the fade
  for (let c = 0; c < chCount; c++) {
    for (let i = 0; i < outLen; i++) {
      const nrm = norm[i];
      if (nrm > 0.2) out[c][i] /= nrm;
      else if (nrm > 0) out[c][i] /= Math.max(nrm, 0.2);
    }
  }
  return out;
}

export interface TimingAlignResult {
  pcm: Pcm;
  shiftsMs: number[];
  snapped: number;
  total: number;
}

/**
 * AI timing quantize: move each detected transient to its nearest grid line while keeping the
 * tail after it intact. The span before each transient is time-scaled (WSOLA, pitch preserved)
 * so the transient lands on the grid; the last span absorbs the residual to keep total length.
 */
export function timeWarpToGridPcm(
  pcm: Pcm,
  transients: number[],
  gridSec: number,
  opts: { maxShiftSec?: number; offsetSec?: number } = {},
): TimingAlignResult {
  const sr = pcm.sampleRate;
  const dur = pcmDuration(pcm);
  const offset = opts.offsetSec ?? 0;
  const maxShift = opts.maxShiftSec ?? gridSec * 0.5;
  const sorted = [...transients].filter((t) => t > 0.02 && t < dur - 0.02).sort((a, b) => a - b);

  type Anchor = { src: number; dst: number };
  const anchors: Anchor[] = [{ src: 0, dst: 0 }];
  const shiftsMs: number[] = [];
  let snapped = 0;
  for (const t of sorted) {
    const local = t - offset;
    if (local <= anchors[anchors.length - 1].src + 0.03) continue;
    const gridIndex = Math.round((local - anchors[anchors.length - 1].dst) / gridSec + anchors[anchors.length - 1].dst / gridSec);
    const target = Math.round(local / gridSec) * gridSec;
    void gridIndex;
    const shift = target - local;
    if (Math.abs(shift) < 0.008 || Math.abs(shift) > maxShift) {
      // keep as a non-moving anchor only if it is far enough from the previous one
      if (local > anchors[anchors.length - 1].src + 0.05) anchors.push({ src: local, dst: local });
      shiftsMs.push(0);
      continue;
    }
    anchors.push({ src: local, dst: target });
    shiftsMs.push(shift * 1000);
    snapped++;
  }
  if (snapped === 0) return { pcm: clonePcm(pcm), shiftsMs, snapped: 0, total: sorted.length };
  // end anchor keeps the total duration
  if (dur > anchors[anchors.length - 1].src + 0.02) anchors.push({ src: dur, dst: dur });
  else anchors[anchors.length - 1].dst = dur;

  const outLen = pcm.channels[0].length;
  const out = pcm.channels.map(() => new Float32Array(outLen));
  for (let a = 1; a < anchors.length; a++) {
    const prev = anchors[a - 1];
    const cur = anchors[a];
    const srcStart = Math.round(prev.src * sr);
    const srcEnd = Math.min(pcm.channels[0].length, Math.round(cur.src * sr));
    const dstStart = Math.round(prev.dst * sr);
    const dstEnd = Math.min(outLen, Math.round(cur.dst * sr));
    const segOutLen = Math.max(1, dstEnd - dstStart);
    const seg = wsolaSlice(pcm.channels, sr, srcStart, srcEnd, segOutLen);
    for (let c = 0; c < out.length; c++) out[c].set(seg[c].subarray(0, Math.min(segOutLen, outLen - dstStart)), dstStart);
  }
  return { pcm: { sampleRate: sr, channels: out }, shiftsMs, snapped, total: sorted.length };
}

/* -------------------------------------------------------- pitch tracking */

export interface PitchPoint {
  time: number;
  midi: number; // fractional MIDI
  freq: number;
  clarity: number;
}

/** Autocorrelation pitch tracker (mono, 8 kHz, 40 ms hop) — pure PMC variant. */
export function trackPitchPcm(pcm: Pcm): PitchPoint[] {
  const fs = 8000;
  const data = resampleMono(toMonoPcm(pcm), pcm.sampleRate, fs);
  const win = 1024;
  const hop = Math.floor(fs * 0.04);
  const minLag = Math.floor(fs / 1000);
  const maxLag = Math.floor(fs / 70);
  const out: PitchPoint[] = [];
  for (let start = 0; start + win < data.length; start += hop) {
    let energy = 0;
    for (let i = start; i < start + win; i++) energy += data[i] * data[i];
    const rms = Math.sqrt(energy / win);
    if (rms < 0.004) {
      out.push({ time: start / fs, midi: 0, freq: 0, clarity: 0 });
      continue;
    }
    const corrAt = (lag: number): number => {
      let sum = 0;
      let e1 = 0;
      let e2 = 0;
      for (let i = 0; i < win - lag; i++) {
        const a = data[start + i];
        const b = data[start + i + lag];
        sum += a * b;
        e1 += a * a;
        e2 += b * b;
      }
      return sum / Math.sqrt(e1 * e2 + 1e-12);
    };
    let bestR = 0;
    let bestLag = 0;
    const corrs = new Float32Array(maxLag + 1);
    for (let lag = minLag; lag <= maxLag; lag++) {
      const r = corrAt(lag);
      corrs[lag] = r;
      if (r > bestR) {
        bestR = r;
        bestLag = lag;
      }
    }
    // Octave guard: a periodic tone correlates just as well at 2×, 3× the period. Prefer the
    // smallest lag that is a local peak and reaches ≥ 92 % of the best correlation.
    for (let lag = minLag + 1; lag < bestLag - 1; lag++) {
      const r = corrs[lag];
      if (r >= bestR * 0.92 && r >= corrs[lag - 1] && r >= corrs[lag + 1]) {
        bestLag = lag;
        bestR = r;
        break;
      }
    }
    let freq = 0;
    if (bestLag > 0 && bestR > 0.5) {
      const r0 = corrAt(Math.max(minLag, bestLag - 1));
      const r2 = corrAt(Math.min(maxLag, bestLag + 1));
      const denom = r0 - 2 * bestR + r2;
      const shift = denom !== 0 ? (0.5 * (r0 - r2)) / denom : 0;
      const lagInterp = bestLag + clamp(shift, -0.5, 0.5);
      freq = fs / lagInterp;
    }
    const midi = freq > 0 ? 69 + 12 * Math.log2(freq / 440) : 0;
    out.push({ time: start / fs, midi, freq, clarity: bestR });
  }
  return out;
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

/* ------------------------------------------------------------- pitch shift */

/**
 * Two-grain delay-line pitch shifter (offline twin of the `pitch-shifter` worklet).
 * `ratios` is a per-`hopSec` pitch ratio array; output length == input length.
 */
export function shiftPitchPcm(pcm: Pcm, ratios: Float32Array | ((t: number) => number), hopSec = 0.01, grainSec = 0.03): Pcm {
  const sr = pcm.sampleRate;
  const n = pcm.channels[0].length;
  const grain = Math.max(128, Math.floor(sr * grainSec));
  const half = grain * 0.5;
  const ratioAt = (t: number): number => {
    if (typeof ratios === 'function') return ratios(t);
    if (!ratios.length) return 1;
    const x = t / hopSec;
    const i = Math.floor(x);
    if (i < 0) return ratios[0];
    if (i >= ratios.length - 1) return ratios[ratios.length - 1];
    const f = x - i;
    return ratios[i] * (1 - f) + ratios[i + 1] * f;
  };
  const out: Float32Array[] = [];
  for (const chIn of pcm.channels) {
    const ch = chIn;
    const size = nearestPow2(n + grain * 2);
    const mask = size - 1;
    const buf = new Float32Array(size);
    const o = new Float32Array(n);
    let w = 0;
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const ratio = ratioAt(i / sr);
      phase += 1 - ratio;
      if (phase >= grain) phase -= grain;
      else if (phase < 0) phase += grain;
      const ph1 = phase;
      const ph2 = phase < half ? phase + half : phase - half;
      const w1 = 0.5 - 0.5 * Math.cos((2 * Math.PI * ph1) / grain);
      const w2 = 1 - w1;
      buf[w] = ch[i];
      const read = (delay: number): number => {
        let pos = w - delay;
        pos = ((pos % size) + size) % size;
        const i0 = Math.floor(pos);
        const fr = pos - i0;
        const a = buf[i0 & mask];
        const b = buf[(i0 + 1) & mask];
        return a + (b - a) * fr;
      };
      o[i] = read(ph1) * w1 + read(ph2) * w2;
      w = (w + 1) & mask;
    }
    out.push(o);
  }
  return { sampleRate: sr, channels: out };
}

/* ----------------------------------------------------------- formant shift */

/**
 * Formant shifter: STFT spectral-envelope warp (cepstral liftering). Shifts the formants by
 * `semis` while the pitch (harmonics) stays exactly where it is — used for "Mira Formant"
 * vocal body control and harmony formant correction.
 */
export function formantShiftPcm(pcm: Pcm, semis: number): Pcm {
  if (Math.abs(semis) < 0.05) return clonePcm(pcm);
  const sr = pcm.sampleRate;
  const size = 1024;
  const hop = 256;
  const win = hannWin(size);
  const r = Math.pow(2, semis / 12);
  const lifter = 36; // quefrency bins kept for the envelope (≈ sr/36 ≈ 1.3 kHz resolution @48k)
  const out = pcm.channels.map(() => new Float32Array(pcm.channels[0].length));
  const norm = new Float32Array(pcm.channels[0].length);
  for (let c = 0; c < pcm.channels.length; c++) {
    const x = pcm.channels[c];
    for (let start = 0; start + size <= x.length; start += hop) {
      const re = new Float32Array(size);
      const im = new Float32Array(size);
      for (let i = 0; i < size; i++) re[i] = x[start + i] * win[i];
      fft(re, im);
      // log magnitude → real cepstrum → low-quefrency lifter → envelope
      const cr = new Float32Array(size);
      const ci = new Float32Array(size);
      for (let k = 0; k < size; k++) {
        const mag = k < size / 2 ? Math.hypot(re[k], im[k]) : Math.hypot(re[size - k], im[size - k]);
        cr[k] = Math.log(Math.max(mag, 1e-6));
      }
      // build a symmetric log-magnitude spectrum (real cepstrum via inverse FFT of the real log spectrum)
      const spec = new Float32Array(size);
      for (let k = 1; k < size / 2; k++) spec[k] = cr[k];
      spec[0] = cr[0];
      ifft(spec, new Float32Array(size));
      // spec now holds the real cepstrum
      for (let k = lifter; k < size - lifter; k++) spec[k] = 0;
      // window the kept quefrencies smoothly (decaying lifter)
      for (let k = 1; k < lifter; k++) {
        const w = 0.5 + 0.5 * Math.cos((Math.PI * k) / lifter);
        spec[k] *= w;
        spec[size - k] *= w;
      }
      const er = new Float32Array(spec);
      const ei = new Float32Array(size);
      fft(er, ei);
      // er = log envelope (real), reconstruct env
      const env = new Float32Array(size / 2 + 1);
      for (let k = 0; k <= size / 2; k++) env[k] = Math.exp(Math.min(20, er[k]));

      for (let k = 1; k < size / 2; k++) {
        const srcK = k / r;
        let envW: number;
        if (srcK <= size / 2) {
          const k0 = Math.floor(srcK);
          const k1 = Math.min(size / 2, k0 + 1);
          const f = srcK - k0;
          envW = env[k0] * (1 - f) + env[k1] * f;
        } else envW = env[size / 2];
        const ratio = clamp(envW / Math.max(env[k], 1e-9), 0.2, 5);
        re[k] *= ratio;
        im[k] *= ratio;
        re[size - k] = re[k];
        im[size - k] = -im[k];
      }
      ifft(re, im);
      for (let i = 0; i < size; i++) {
        const p = start + i;
        out[c][p] += re[i] * win[i];
        if (c === 0) norm[p] += win[i] * win[i];
      }
    }
  }
  for (let c = 0; c < out.length; c++) {
    for (let i = 0; i < out[c].length; i++) out[c][i] /= Math.max(norm[i], 1e-3);
  }
  return { sampleRate: sr, channels: out };
}

/* --------------------------------------------------------------- harmony */

export type { HarmonyInterval };

export const HARMONY_INTERVALS: { value: HarmonyInterval; label: string; steps: number }[] = [
  { value: 'third-below', label: '3도 아래', steps: -2 },
  { value: 'third-above', label: '3도 위', steps: 2 },
  { value: 'fourth-above', label: '4도 위', steps: 3 },
  { value: 'fifth-below', label: '5도 아래', steps: -4 },
  { value: 'fifth-above', label: '5도 위', steps: 4 },
  { value: 'sixth-above', label: '6도 위', steps: 5 },
  { value: 'octave-below', label: '옥타브 아래', steps: -7 },
  { value: 'octave-above', label: '옥타브 위', steps: 7 },
];

const SCALE_SETS: Record<ScaleName, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
};

/** Move a fractional MIDI pitch by `steps` scale degrees (diatonic, scale-aware). */
export function diatonicShiftMidi(midi: number, keyPc: number, scale: ScaleName, steps: number): number {
  const set = SCALE_SETS[scale];
  const deg = set.length;
  // index of the scale note at/below the input pitch, in global degree space
  const rounded = Math.round(midi);
  let belowIdx = -1;
  let belowMidi = rounded;
  for (let m = rounded; m >= rounded - 4; m--) {
    const rel = (((m - keyPc) % 12) + 12) % 12;
    if (set.includes(rel)) {
      belowIdx = m;
      belowMidi = m;
      break;
    }
  }
  if (belowIdx < 0) return midi;
  const rel0 = (((belowMidi - keyPc) % 12) + 12) % 12;
  const degree0 = set.indexOf(rel0);
  const octave0 = Math.floor((belowMidi - keyPc - rel0) / 12);
  const absDegree = octave0 * deg + degree0;
  const targetDegree = absDegree + steps;
  const oct = Math.floor(targetDegree / deg);
  const d = ((targetDegree % deg) + deg) % deg;
  return keyPc + oct * 12 + set[d];
}

export interface HarmonyResult {
  pcm: Pcm;
  ratioCurve: Float32Array;
  hopSec: number;
  voicedRatio: number;
  meanShiftSemis: number;
}

/**
 * Scale-based artificial harmony: tracks the vocal pitch every 40 ms, maps it to the diatonic
 * interval and pitch-shifts the *same take* along a smoothed ratio curve (no new voice, no new
 * lyrics), then applies formant correction.
 */
export function generateHarmonyPcm(
  pcm: Pcm,
  opts: { key: string; scale: ScaleName; interval: HarmonyInterval; formantSemis?: number; hopSec?: number },
): HarmonyResult {
  const hopSec = opts.hopSec ?? 0.01;
  const keyPc = Math.max(0, NOTE_NAMES.indexOf(opts.key));
  const steps = HARMONY_INTERVALS.find((h) => h.value === opts.interval)?.steps ?? 2;
  const frames = trackPitchPcm(pcm);
  const dur = pcmDuration(pcm);
  const len = Math.ceil(dur / hopSec) + 2;
  const ratios = new Float32Array(len).fill(1);
  let voiced = 0;
  let framed = 0;
  let shiftSum = 0;
  let shiftCount = 0;
  let idx = 0;
  for (let i = 0; i < len; i++) {
    const t = i * hopSec;
    while (idx + 1 < frames.length && frames[idx + 1].time <= t) idx++;
    const f = frames[idx];
    if (!f || f.clarity < 0.55 || f.freq <= 0) continue;
    const target = diatonicShiftMidi(f.midi, keyPc, opts.scale, steps);
    const semis = target - f.midi;
    ratios[i] = Math.pow(2, semis / 12);
    voiced++;
    shiftSum += Math.abs(semis);
    shiftCount++;
    framed++;
  }
  void framed;
  // smooth the ratio curve (removes sudden jumps between frames)
  const smooth = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let s = 0;
    let n = 0;
    for (let j = -3; j <= 3; j++) {
      const k = i + j;
      if (k >= 0 && k < len) {
        s += ratios[k];
        n++;
      }
    }
    smooth[i] = s / n;
  }
  let shifted = shiftPitchPcm(pcm, smooth, hopSec);
  const formantSemis = opts.formantSemis ?? 0;
  if (Math.abs(formantSemis) >= 0.1) shifted = formantShiftPcm(shifted, formantSemis);
  return {
    pcm: shifted,
    ratioCurve: smooth,
    hopSec,
    voicedRatio: frames.length ? voiced / Math.max(1, len) : 0,
    meanShiftSemis: shiftCount ? shiftSum / shiftCount : 0,
  };
}

/* ---------------------------------------------------------------- dynamic EQ */

export function defaultEq8Bands(): Eq8Band[] {
  const freqs = [110, 220, 440, 880, 1400, 2600, 4800, 8500];
  return freqs.map((freq, i) => ({
    freq,
    q: i >= 6 ? 1.4 : 1.8,
    gainDb: 0,
    dynThresholdDb: -24,
    dynRatio: 2.5,
    dynRangeDb: 4,
    on: true,
    reason: '',
  }));
}

/**
 * 8-band dynamic EQ: for each active band a peaking filter carries the static gain and an
 * envelope-following dynamic cut (up to `dynRangeDb`) engages when the band energy rises above
 * `dynThresholdDb` — a boomy resonance is trimmed only while it rings.
 */
export function dynamicEqPcm(pcm: Pcm, bands: Eq8Band[]): Pcm {
  const sr = pcm.sampleRate;
  let current: Pcm = clonePcm(pcm);
  for (const band of bands) {
    if (!band.on) continue;
    if (Math.abs(band.gainDb) < 0.01 && band.dynRangeDb < 0.01) continue;
    const detector = bandPass(sr, band.freq, band.q);
    const att = Math.exp(-1 / (0.004 * sr));
    const rel = Math.exp(-1 / (0.09 * sr));
    const knee = 3;
    const next: Pcm = { sampleRate: sr, channels: [] };
    for (const ch of current.channels) {
      const out = new Float32Array(ch.length);
      let dz1 = 0;
      let dz2 = 0;
      let env = 0;
      let bq: Biquad | null = null;
      let lastGain = 999;
      let x1 = 0;
      let x2 = 0;
      let y1 = 0;
      let y2 = 0;
      for (let i = 0; i < ch.length; i++) {
        const x = ch[i];
        // detector band envelope
        const d = detector.b0 * x + dz1;
        dz1 = detector.b1 * x - detector.a1 * d + dz2;
        dz2 = detector.b2 * x - detector.a2 * d;
        const abs = Math.abs(d);
        env = abs > env ? att * env + (1 - att) * abs : rel * env + (1 - rel) * abs;
        const envDb = linToDb(env);
        let over = envDb - band.dynThresholdDb;
        let dynCut = 0;
        if (over > -knee) {
          if (over < knee) over = ((over + knee) * (over + knee)) / (4 * knee); // soft knee
          dynCut = Math.min(band.dynRangeDb, over * (1 - 1 / Math.max(1.01, band.dynRatio)));
        }
        const g = clamp(band.gainDb - dynCut, -24, 12);
        if (!bq || Math.abs(g - lastGain) > 0.05) {
          bq = peaking(sr, band.freq, g, band.q);
          lastGain = g;
        }
        // transposed direct form II with state carried across coefficient updates
        const y = bq.b0 * x + x1;
        x1 = bq.b1 * x - bq.a1 * y + x2;
        x2 = bq.b2 * x - bq.a2 * y;
        out[i] = y;
      }
      next.channels.push(out);
    }
    current = next;
  }
  return current;
}

export interface ResonanceHit {
  freq: number;
  q: number;
  excessDb: number;
}

/** Find the strongest resonant peak inside each of the 8 default vocal bands. */
export function detectResonancesPcm(pcm: Pcm): ResonanceHit[] {
  const mono = toMonoPcm(pcm);
  const sr = pcm.sampleRate;
  const mag = averageMagnitude(mono, sr, 8192, 12);
  const binHz = sr / (mag.length * 2);
  const bands = defaultEq8Bands();
  const hits: ResonanceHit[] = [];
  const pow = (i: number) => mag[i] * mag[i];
  for (const b of bands) {
    const lo = Math.max(2, Math.floor((b.freq / 1.55) / binHz));
    const hi = Math.min(mag.length - 1, Math.ceil((b.freq * 1.55) / binHz));
    // local noise floor: median of the band's power
    const vals: number[] = [];
    for (let k = lo; k <= hi; k++) vals.push(pow(k));
    vals.sort((a, c) => a - c);
    const floor = Math.max(vals[Math.floor(vals.length / 2)] ?? 1e-12, 1e-12);
    let peakK = lo;
    let peakV = 0;
    for (let k = lo; k <= hi; k++) {
      const v = pow(k);
      if (v > peakV) {
        peakV = v;
        peakK = k;
      }
    }
    const excessDb = Math.max(0, 10 * Math.log10(Math.max(peakV, 1e-12) / floor));
    hits.push({ freq: Math.round(peakK * binHz), q: 2.2, excessDb: Math.round(excessDb * 10) / 10 });
  }
  return hits;
}

/** Build the 8-band dynamic EQ setting from the measured resonances (auto cuts). */
export function autoEq8FromPcm(pcm: Pcm, strength = 0.55): Eq8Band[] {
  const hits = detectResonancesPcm(pcm);
  const bands = defaultEq8Bands();
  const rmsDb = linToDb(rmsOfPcm(pcm));
  return bands.map((b, i) => {
    const h = hits[i];
    const excess = h?.excessDb ?? 0;
    // only clearly sticking-out resonances get a cut (≥ 3.5 dB above the local floor)
    const cut = excess >= 3.5 ? Math.round(clamp(-excess * strength, -7, -1) * 10) / 10 : 0;
    return {
      ...b,
      freq: h && excess >= 3.5 ? h.freq : b.freq,
      q: h && excess >= 3.5 ? h.q : b.q,
      gainDb: cut,
      dynThresholdDb: Math.round(clamp(rmsDb - 6, -40, -8)),
      dynRatio: 3,
      dynRangeDb: excess >= 3.5 ? Math.round(clamp(excess * 0.35, 0, 6) * 10) / 10 : 0,
      on: cut < 0 || excess >= 5,
      reason: excess >= 3.5 ? `공진 ${h.freq}Hz (+${excess.toFixed(1)}dB)` : '',
    };
  });
}

/* ------------------------------------------------------------- compressor */

export type CompType = 'opto' | 'fet';

export interface CompOptions {
  thresholdDb: number;
  ratio: number;
  makeupDb: number;
  attackMs: number;
  releaseMs: number;
  kneeDb: number;
  /** gentle post-comp saturation (0..1) — FET colour */
  saturation: number;
}

/** OPTO = slow, soft vocal glue; FET = fast, punchy, slightly saturated rap/vocal comp. */
export function compOptionsForType(type: CompType, base: { threshold: number; ratio: number; makeup: number }): CompOptions {
  if (type === 'fet') {
    return {
      thresholdDb: base.threshold,
      ratio: Math.min(20, base.ratio * 1.25),
      makeupDb: base.makeup,
      attackMs: 2,
      releaseMs: 90,
      kneeDb: 2,
      saturation: 0.22,
    };
  }
  return {
    thresholdDb: base.threshold,
    ratio: base.ratio,
    makeupDb: base.makeup,
    attackMs: 20,
    releaseMs: 250,
    kneeDb: 12,
    saturation: 0.04,
  };
}

/** Feed-forward stereo-linked compressor with soft knee and optional saturation. */
export function compressPcm(pcm: Pcm, opts: CompOptions): Pcm {
  const sr = pcm.sampleRate;
  const att = Math.exp(-1 / ((opts.attackMs / 1000) * sr));
  const rel = Math.exp(-1 / ((opts.releaseMs / 1000) * sr));
  const chCount = pcm.channels.length;
  const n = pcm.channels[0].length;
  const out = pcm.channels.map(() => new Float32Array(n));
  const makeup = dbToLin(opts.makeupDb);
  let env = 0;
  for (let i = 0; i < n; i++) {
    let peak = 0;
    for (let c = 0; c < chCount; c++) peak = Math.max(peak, Math.abs(pcm.channels[c][i]));
    env = peak > env ? att * env + (1 - att) * peak : rel * env + (1 - rel) * peak;
    const envDb = linToDb(env);
    const over = envDb - opts.thresholdDb;
    let gainDb = 0;
    if (over > -opts.kneeDb / 2) {
      let effOver = over;
      if (opts.kneeDb > 0 && over < opts.kneeDb / 2) {
        effOver = ((over + opts.kneeDb / 2) ** 2) / (2 * opts.kneeDb);
      }
      gainDb = -effOver * (1 - 1 / Math.max(1.01, opts.ratio));
    }
    const g = dbToLin(gainDb) * makeup;
    for (let c = 0; c < chCount; c++) {
      let y = pcm.channels[c][i] * g;
      if (opts.saturation > 0) {
        const k = 1 + opts.saturation * 2;
        y = Math.tanh(y * k) / k;
      }
      out[c][i] = y;
    }
  }
  return { sampleRate: sr, channels: out };
}

/* --------------------------------------------------------------- de-esser */

export interface DeEsserOptions {
  freq: number; // Hz
  threshold: number; // dB
  amount: number; // max reduction dB
  ratio?: number;
}

/** Zero-phase high-band isolation (forward + backward biquad) for a clean split-band de-esser. */
function zeroPhaseHighBand(x: Float32Array, hp: Biquad): Float32Array {
  const n = x.length;
  const fwd = new Float32Array(n);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    const y = hp.b0 * v + z1;
    z1 = hp.b1 * v - hp.a1 * y + z2;
    z2 = hp.b2 * v - hp.a2 * y;
    fwd[i] = y;
  }
  const out = new Float32Array(n);
  let w1 = 0;
  let w2 = 0;
  for (let i = n - 1; i >= 0; i--) {
    const v = fwd[i];
    const y = hp.b0 * v + w1;
    w1 = hp.b1 * v - hp.a1 * y + w2;
    w2 = hp.b2 * v - hp.a2 * y;
    out[i] = y;
  }
  return out;
}

/** Split-band de-esser: zero-phase high band (sibilance) is pulled down only while it exceeds threshold. */
export function deEssPcm(pcm: Pcm, opts: DeEsserOptions): Pcm {
  const sr = pcm.sampleRate;
  const hp = highPassBq(sr, clamp(opts.freq, 3000, 12000), 0.7071);
  const att = Math.exp(-1 / (0.0015 * sr));
  const rel = Math.exp(-1 / (0.06 * sr));
  const ratio = opts.ratio ?? 4;
  const out = pcm.channels.map(() => new Float32Array(pcm.channels[0].length));
  for (let c = 0; c < pcm.channels.length; c++) {
    const x = pcm.channels[c];
    const o = out[c];
    const highBand = zeroPhaseHighBand(x, hp);
    let env = 0;
    for (let i = 0; i < x.length; i++) {
      const high = highBand[i];
      const a = Math.abs(high);
      env = a > env ? att * env + (1 - att) * a : rel * env + (1 - rel) * a;
      const over = linToDb(env) - opts.threshold;
      const reduction = over > 0 ? Math.min(opts.amount, over * (1 - 1 / ratio)) : 0;
      const g = dbToLin(-reduction);
      // low band = input − high; only the high band gets the reduction (phase-aligned)
      o[i] = x[i] + (g - 1) * high;
    }
  }
  return { sampleRate: sr, channels: out };
}

/* ----------------------------------------------------------- vocal riding */

export interface VocalRideOptions {
  targetDb?: number;
  strength?: number; // 0..1 how much of the measured deviation is corrected
  maxRangeDb?: number;
  hopSec?: number;
  floorDb?: number;
}

export interface VocalRideResult {
  pcm: Pcm;
  curveDb: Float32Array;
  hopSec: number;
  beforeRmsDb: number;
  afterRmsDb: number;
  beforeSpreadDb: number;
  afterSpreadDb: number;
}

export function applyGainCurvePcm(pcm: Pcm, curveDb: Float32Array, hopSec = 0.01): Pcm {
  const sr = pcm.sampleRate;
  const out = pcm.channels.map(() => new Float32Array(pcm.channels[0].length));
  for (let c = 0; c < pcm.channels.length; c++) {
    const x = pcm.channels[c];
    const o = out[c];
    for (let i = 0; i < x.length; i++) {
      const pos = i / sr / hopSec;
      const i0 = Math.floor(pos);
      const f = pos - i0;
      const a = curveDb[Math.max(0, Math.min(curveDb.length - 1, i0))] ?? 0;
      const b = curveDb[Math.max(0, Math.min(curveDb.length - 1, i0 + 1))] ?? a;
      o[i] = x[i] * dbToLin(a + (b - a) * f);
    }
  }
  return { sampleRate: sr, channels: out };
}

/** Vocal riding: section-level automatic volume levelling (10 ms gain curve, smoothed). */
export function vocalRidePcm(pcm: Pcm, opts: VocalRideOptions = {}): VocalRideResult {
  const hopSec = opts.hopSec ?? 0.01;
  const strength = clamp(opts.strength ?? 0.7, 0, 1);
  const maxRange = opts.maxRangeDb ?? 9;
  const floorDb = opts.floorDb ?? -55;
  const sr = pcm.sampleRate;
  const mono = toMonoPcm(pcm);
  const dur = mono.length / sr;
  const blocks = Math.max(1, Math.ceil(dur / hopSec));
  const blockLen = Math.max(1, Math.round(hopSec * sr));
  const rmsDb = new Float32Array(blocks).fill(-120);
  const rmsVals: number[] = [];
  for (let b = 0; b < blocks; b++) {
    const a = b * blockLen;
    const z = Math.min(mono.length, a + blockLen);
    let sum = 0;
    for (let i = a; i < z; i++) sum += mono[i] * mono[i];
    const db = 10 * Math.log10(Math.max(sum / Math.max(1, z - a), 1e-12));
    rmsDb[b] = db;
    if (db > floorDb) rmsVals.push(db);
  }
  const targetDb = opts.targetDb ?? (rmsVals.length ? percentile(rmsVals, 0.6) : -18);
  // needed gain per block (0 on silent blocks)
  const raw = new Float32Array(blocks);
  for (let b = 0; b < blocks; b++) {
    if (rmsDb[b] <= floorDb) continue;
    raw[b] = clamp((targetDb - rmsDb[b]) * strength, -maxRange, maxRange);
  }
  // fill silent gaps from nearest voiced neighbour (no pumping on breaths)
  let prev = 0;
  for (let b = 0; b < blocks; b++) {
    if (rmsDb[b] <= floorDb) raw[b] = prev;
    else prev = raw[b];
  }
  // smooth over ~180 ms so the gain moves like a fader ride, not a compressor
  const radius = Math.max(1, Math.round(0.18 / hopSec));
  const smooth = new Float32Array(blocks);
  for (let b = 0; b < blocks; b++) {
    let s = 0;
    let n = 0;
    for (let j = b - radius; j <= b + radius; j++) {
      if (j < 0 || j >= blocks) continue;
      s += raw[j];
      n++;
    }
    smooth[b] = n ? s / n : 0;
  }
  const out = applyGainCurvePcm(pcm, smooth, hopSec);
  const spread = (dbs: number[]): number => {
    if (!dbs.length) return 0;
    dbs.sort((x, y) => x - y);
    return percentile(dbs, 0.9) - percentile(dbs, 0.1);
  };
  const afterDbs: number[] = [];
  for (let b = 0; b < blocks; b++) if (rmsDb[b] > floorDb) afterDbs.push(rmsDb[b] + smooth[b]);
  return {
    pcm: out,
    curveDb: smooth,
    hopSec,
    beforeRmsDb: rmsVals.length ? rmsVals.reduce((x, y) => x + y, 0) / rmsVals.length : -120,
    afterRmsDb: afterDbs.length ? afterDbs.reduce((x, y) => x + y, 0) / afterDbs.length : -120,
    beforeSpreadDb: spread(rmsVals),
    afterSpreadDb: spread(afterDbs),
  };
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const s = [...sorted].sort((a, b) => a - b);
  const idx = clamp(p, 0, 1) * (s.length - 1);
  const i0 = Math.floor(idx);
  const i1 = Math.min(s.length - 1, i0 + 1);
  return s[i0] + (s[i1] - s[i0]) * (idx - i0);
}

/* ---------------------------------------------------------- diagnostics */

export interface ClippingStats {
  peakDb: number;
  rmsDb: number;
  clippedSamples: number;
  clippedRuns: number;
  clippedRatio: number;
  lowLevel: boolean;
  durationSec: number;
}

/** Detect hard clipping (flat-topped runs near full scale) and a too-quiet take. */
export function detectClippingPcm(pcm: Pcm): ClippingStats {
  let peak = 0;
  let sum = 0;
  let count = 0;
  let clippedSamples = 0;
  let clippedRuns = 0;
  for (const ch of pcm.channels) {
    let run = 0;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      const a = Math.abs(v);
      if (a > peak) peak = a;
      sum += v * v;
      count++;
      if (a >= 0.985) {
        clippedSamples++;
        run++;
      } else {
        if (run >= 3) clippedRuns++;
        run = 0;
      }
    }
    if (run >= 3) clippedRuns++;
  }
  const peakDb = linToDb(peak);
  const rmsDb = 10 * Math.log10(Math.max(sum / Math.max(1, count), 1e-12));
  const durationSec = (pcm.channels[0]?.length ?? 0) / pcm.sampleRate;
  return {
    peakDb,
    rmsDb,
    clippedSamples,
    clippedRuns,
    clippedRatio: clippedSamples / Math.max(1, count),
    lowLevel: peakDb < -32 || rmsDb < -46,
    durationSec,
  };
}

export interface OverlapHit {
  trackId: string;
  trackName: string;
  aId: string;
  aName: string;
  bId: string;
  bName: string;
  start: number;
  end: number;
  seconds: number;
}

/** Overlapping audio events on the same track (two clips sounding at once). */
export function findOverlaps(
  tracks: { id: string; name: string; clips: { id: string; name: string; start: number; duration: number; layer?: number }[] }[],
  minOverlapSec = 0.06,
): OverlapHit[] {
  const hits: OverlapHit[] = [];
  for (const track of tracks) {
    const clips = [...track.clips].sort((a, b) => a.start - b.start);
    for (let i = 0; i < clips.length; i++) {
      for (let j = i + 1; j < clips.length; j++) {
        const a = clips[i];
        const b = clips[j];
        if (b.start >= a.start + a.duration - 0.001) break;
        const start = Math.max(a.start, b.start);
        const end = Math.min(a.start + a.duration, b.start + b.duration);
        const seconds = end - start;
        if (seconds > minOverlapSec) {
          hits.push({
            trackId: track.id,
            trackName: track.name,
            aId: a.id,
            aName: a.name,
            bId: b.id,
            bName: b.name,
            start,
            end,
            seconds,
          });
        }
      }
    }
  }
  return hits;
}

/* ------------------------------------------------------------- misc utils */

export function bassMonoPcm(pcm: Pcm, hz = 120): Pcm {
  if (pcm.channels.length < 2) return clonePcm(pcm);
  const L = pcm.channels[0];
  const R = pcm.channels[1];
  const n = Math.min(L.length, R.length);
  const side = new Float32Array(n);
  const mid = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mid[i] = (L[i] + R[i]) * 0.5;
    side[i] = (L[i] - R[i]) * 0.5;
  }
  const sideHp = applyBiquadChain(side, [highPassBq(pcm.sampleRate, hz, 0.7071)]);
  const oL = new Float32Array(n);
  const oR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    oL[i] = mid[i] + sideHp[i];
    oR[i] = mid[i] - sideHp[i];
  }
  return { sampleRate: pcm.sampleRate, channels: [oL, oR] };
}

export { dbToLin, linToDb, clamp };

/** Frequency response magnitude (dB) of a 3-band EQ setting at a given frequency (for previews). */
export function eqResponseDb(eq: EqSettings, freq: number): number {
  const l = eq.low / (1 + Math.pow(freq / 200, 2));
  const bell = Math.exp(-Math.pow(Math.log2(freq / 1800) / 0.85, 2) / 2);
  const m = eq.mid * bell;
  const ratio = Math.pow(freq / 7000, 2);
  const h = eq.high * (ratio / (1 + ratio));
  return l + m + h;
}

/** Convert a linear gain to dB with an em dash for zero. */
export function fmtMs(seconds: number): string {
  return `${Math.round(seconds * 1000)}ms`;
}

export { nearestPow2 };
