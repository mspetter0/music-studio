/** Audio analysis: loudness (LUFS), spectrum, key detection, pitch tracking, pitch-correction curve. */
import type { ScaleName } from '../types';
import { detectBpmPcm, detectKeyScalePcm, pcmFromAudioBuffer } from './dsp';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const SCALES: Record<ScaleName, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
};

export const KEY_OPTIONS = NOTE_NAMES;

/* ------------------------------------------------------------------ biquads */

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function highShelf(fs: number, f0: number, gainDb: number, q = 0.7071): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / fs;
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

function highPass(fs: number, f0: number, q = 0.7071): Biquad {
  const w0 = (2 * Math.PI * f0) / fs;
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

function applyBiquad(input: Float32Array, c: Biquad): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
  return out;
}

/* ------------------------------------------------------------------- FFT */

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

function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

/** Average magnitude spectrum over up to `frames` windows spread across the buffer. */
function averageSpectrum(buffer: AudioBuffer, size = 8192, frames = 10): { mag: Float32Array; sampleRate: number } {
  const data = buffer.getChannelData(0);
  const win = hann(size);
  const mag = new Float32Array(size / 2);
  const count = Math.min(frames, Math.max(1, Math.floor(data.length / size)));
  let used = 0;
  for (let f = 0; f < count; f++) {
    const start = Math.floor((data.length - size) * (count === 1 ? 0.5 : f / (count - 1)));
    if (start < 0) continue;
    const re = new Float32Array(size);
    const im = new Float32Array(size);
    for (let i = 0; i < size; i++) re[i] = data[start + i] * win[i];
    fft(re, im);
    for (let i = 0; i < size / 2; i++) mag[i] += Math.hypot(re[i], im[i]);
    used++;
  }
  if (used > 0) for (let i = 0; i < mag.length; i++) mag[i] /= used;
  return { mag, sampleRate: buffer.sampleRate };
}

/* --------------------------------------------------------------- loudness */

export function measureLufs(buffer: AudioBuffer): number {
  const fs = buffer.sampleRate;
  const shelf = highShelf(fs, 1681.9744509555319, 3.99984385397, 0.7071752);
  const hp = highPass(fs, 38.13547087602444, 0.5003270373);
  const chans: Float32Array[] = [];
  for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
    chans.push(applyBiquad(applyBiquad(buffer.getChannelData(c), shelf), hp));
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

export function measureLevels(buffer: AudioBuffer): { peakDb: number; rmsDb: number } {
  let peak = 0;
  let sum = 0;
  let n = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) {
      const v = Math.abs(d[i]);
      if (v > peak) peak = v;
      sum += d[i] * d[i];
      n++;
    }
  }
  return {
    peakDb: 20 * Math.log10(Math.max(peak, 1e-8)),
    rmsDb: 10 * Math.log10(Math.max(sum / Math.max(1, n), 1e-12)),
  };
}

/* --------------------------------------------------------------- spectrum */

export interface SpectrumStats {
  low: number; // 0..1 share of energy
  mid: number;
  high: number;
  centroidHz: number;
  tiltDb: number; // high vs low balance in dB
}

export function spectrumStats(buffer: AudioBuffer): SpectrumStats {
  const { mag, sampleRate } = averageSpectrum(buffer);
  const binHz = sampleRate / (mag.length * 2);
  let low = 0;
  let mid = 0;
  let high = 0;
  let centroidNum = 0;
  let total = 0;
  for (let i = 1; i < mag.length; i++) {
    const f = i * binHz;
    if (f < 30 || f > 18000) continue;
    const e = mag[i] * mag[i];
    total += e;
    centroidNum += f * e;
    if (f < 250) low += e;
    else if (f < 3000) mid += e;
    else high += e;
  }
  total = Math.max(total, 1e-12);
  const l = low / total;
  const m = mid / total;
  const h = high / total;
  return {
    low: l,
    mid: m,
    high: h,
    centroidHz: total > 0 ? centroidNum / total : 0,
    tiltDb: 10 * Math.log10(Math.max(h, 1e-9) / Math.max(l, 1e-9)),
  };
}

/* ------------------------------------------------------------- key detect */

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function chromaFromSpectrum(mag: Float32Array, sampleRate: number): number[] {
  const chroma = new Array(12).fill(0);
  const binHz = sampleRate / (mag.length * 2);
  for (let i = 3; i < mag.length; i++) {
    const f = i * binHz;
    if (f < 55 || f > 5000) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    chroma[pc] += mag[i] * mag[i];
  }
  const sum = chroma.reduce((a, b) => a + b, 0) || 1;
  return chroma.map((v) => v / sum);
}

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

export function detectKey(buffer: AudioBuffer): { key: string; scale: 'major' | 'minor'; confidence: number } {
  const { mag, sampleRate } = averageSpectrum(buffer, 8192, 12);
  const chroma = chromaFromSpectrum(mag, sampleRate);
  let best = { key: 'C', scale: 'major' as 'major' | 'minor', confidence: -1 };
  for (let root = 0; root < 12; root++) {
    const rotated = chroma.slice(root).concat(chroma.slice(0, root));
    const maj = correlate(rotated, MAJOR_PROFILE);
    const min = correlate(rotated, MINOR_PROFILE);
    if (maj > best.confidence) best = { key: NOTE_NAMES[root], scale: 'major', confidence: maj };
    if (min > best.confidence) best = { key: NOTE_NAMES[root], scale: 'minor', confidence: min };
  }
  return { ...best, confidence: Math.max(0, best.confidence) };
}

/* ----------------------------------------------------------- pitch track */

export interface PitchFrame {
  time: number;
  freq: number;
  clarity: number;
}

function resampleTo(data: Float32Array, from: number, to: number): Float32Array {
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

/** Autocorrelation pitch tracking, mono, decimated to 8 kHz. */
export function detectPitchFrames(buffer: AudioBuffer): PitchFrame[] {
  const src = buffer.getChannelData(0);
  const fs = 8000;
  const data = resampleTo(src, buffer.sampleRate, fs);
  const win = 1024;
  const hop = Math.floor(fs * 0.04); // 40ms
  const minLag = Math.floor(fs / 1000);
  const maxLag = Math.floor(fs / 70);
  const frames: PitchFrame[] = [];
  for (let start = 0; start + win < data.length; start += hop) {
    let energy = 0;
    for (let i = start; i < start + win; i++) energy += data[i] * data[i];
    const rms = Math.sqrt(energy / win);
    if (rms < 0.004) {
      frames.push({ time: start / fs, freq: 0, clarity: 0 });
      continue;
    }
    let bestR = 0;
    let bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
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
      const r = sum / Math.sqrt(e1 * e2 + 1e-12);
      if (r > bestR) {
        bestR = r;
        bestLag = lag;
      }
    }
    let freq = 0;
    if (bestLag > 0 && bestR > 0.5) {
      const corrAt = (l: number) => {
        let sum = 0;
        let e1 = 0;
        let e2 = 0;
        for (let i = 0; i < win - l; i++) {
          const a = data[start + i];
          const b = data[start + i + l];
          sum += a * b;
          e1 += a * a;
          e2 += b * b;
        }
        return sum / Math.sqrt(e1 * e2 + 1e-12);
      };
      // parabolic refinement around the best lag
      const r0 = corrAt(Math.max(minLag, bestLag - 1));
      const r2 = corrAt(Math.min(maxLag, bestLag + 1));
      const denom = r0 - 2 * bestR + r2;
      const shift = denom !== 0 ? (0.5 * (r0 - r2)) / denom : 0;
      const lagInterp = bestLag + Math.max(-0.5, Math.min(0.5, shift));
      freq = fs / lagInterp;
    }
    frames.push({ time: start / fs, freq, clarity: bestR });
  }
  return frames;
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function nearestInScale(midi: number, key: string, scale: ScaleName): number {
  const rootPc = NOTE_NAMES.indexOf(key);
  const intervals = SCALES[scale];
  let best = Math.round(midi);
  let bestDist = 999;
  for (let oct = -2; oct <= 2; oct++) {
    for (const iv of intervals) {
      const cand = oct * 12 + rootPc + iv;
      const base = Math.round((midi - cand) / 12) * 12 + cand;
      for (const m of [base - 12, base, base + 12]) {
        const d = Math.abs(m - midi);
        if (d < bestDist) {
          bestDist = d;
          best = m;
        }
      }
    }
  }
  return best;
}

export interface PitchAnalysis {
  frames: PitchFrame[];
  cents: Float32Array; // per frame deviation from scale, 0 where unclear
  meanAbsCents: number;
  voicedRatio: number;
}

export function analyzePitch(buffer: AudioBuffer, key: string, scale: ScaleName): PitchAnalysis {
  const frames = detectPitchFrames(buffer);
  const cents = new Float32Array(frames.length);
  let sum = 0;
  let voiced = 0;
  frames.forEach((f, i) => {
    if (f.clarity < 0.6 || f.freq <= 0) return;
    const midi = 69 + 12 * Math.log2(f.freq / 440);
    const target = nearestInScale(midi, key, scale);
    const c = (target - midi) * 100;
    cents[i] = c;
    sum += Math.abs(c);
    voiced++;
  });
  return {
    frames,
    cents,
    meanAbsCents: voiced ? sum / voiced : 0,
    voicedRatio: frames.length ? voiced / frames.length : 0,
  };
}

/** Build a per-10ms pitch-shift ratio curve for the whole buffer. */
export function buildCorrectionCurve(
  buffer: AudioBuffer,
  key: string,
  scale: ScaleName,
  strength: number,
): { ratios: Float32Array; hop: number; meanAbsCents: number } {
  const hop = 0.01;
  const len = Math.ceil(buffer.duration / hop) + 2;
  const ratios = new Float32Array(len).fill(1);
  const analysis = analyzePitch(buffer, key, scale);
  const frames = analysis.frames;
  const amt = Math.max(0, Math.min(1, strength / 100));
  let idx = 0;
  for (let i = 0; i < len; i++) {
    const t = i * hop;
    while (idx + 1 < frames.length && frames[idx + 1].time <= t) idx++;
    const f = frames[idx];
    if (!f || f.clarity < 0.6 || f.freq <= 0) continue;
    const midi = 69 + 12 * Math.log2(f.freq / 440);
    const target = nearestInScale(midi, key, scale);
    let cents = (target - midi) * 100;
    cents = Math.max(-120, Math.min(120, cents)) * amt;
    ratios[i] = Math.pow(2, cents / 1200);
  }
  // smooth to avoid zipper artefacts
  const smooth = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let s = 0;
    let n = 0;
    for (let j = -2; j <= 2; j++) {
      const k = i + j;
      if (k >= 0 && k < len) {
        s += ratios[k];
        n++;
      }
    }
    smooth[i] = s / n;
  }
  return { ratios: smooth, hop, meanAbsCents: analysis.meanAbsCents };
}

export function noteLabel(freq: number): string {
  if (!freq) return '—';
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

/* -------------------------------------------- MR auto analysis (BPM · Key · Scale) */

export interface MrAnalysisResult {
  bpm: number;
  bpmConfidence: number;
  key: string;
  scale: 'major' | 'minor';
  keyConfidence: number;
  duration: number;
}

/** Tempo + key/scale of an MR take (autocorrelation onset tempo + Krumhansl chroma key). */
export function analyzeMr(buffer: AudioBuffer): MrAnalysisResult {
  const pcm = pcmFromAudioBuffer(buffer);
  const tempo = detectBpmPcm(pcm);
  const key = detectKeyScalePcm(pcm);
  return {
    bpm: tempo.bpm,
    bpmConfidence: tempo.confidence,
    key: key.key,
    scale: key.scale,
    keyConfidence: key.confidence,
    duration: buffer.duration,
  };
}

export function detectBpm(buffer: AudioBuffer): { bpm: number; confidence: number } {
  const r = detectBpmPcm(pcmFromAudioBuffer(buffer));
  return { bpm: r.bpm, confidence: r.confidence };
}
