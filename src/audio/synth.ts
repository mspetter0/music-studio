/** Virtual instruments & test material generation (fully synthesized, no samples). */
import { NOTE_NAMES, SCALES, midiToFreq } from './analysis';
import type { InstrumentKind, PatternState, ScaleName } from '../types';

export interface PatternShape {
  rows: number;
  cols: number;
  stepLabel: string;
}

export function patternShape(instrument: InstrumentKind): PatternShape {
  switch (instrument) {
    case 'piano':
      return { rows: 8, cols: 16, stepLabel: '16분음표 · 1마디' };
    case 'pad':
      return { rows: 4, cols: 4, stepLabel: '1마디' };
    case 'drums':
      return { rows: 3, cols: 16, stepLabel: '16분음표 · 1마디' };
  }
}

export function patternLabels(instrument: InstrumentKind, key: string, scale: ScaleName): string[] {
  const rootPc = Math.max(0, NOTE_NAMES.indexOf(key));
  if (instrument === 'piano') {
    return Array.from({ length: 8 }, (_, i) => {
      const iv = SCALES[scale][i % 7] + (i >= 7 ? 12 : 0);
      const midi = 60 + rootPc + iv;
      return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
    });
  }
  if (instrument === 'pad') {
    const prog = scale === 'minor' ? [0, 8, 3, 10] : [0, 7, 9, 5];
    return prog.map((semi) => `${NOTE_NAMES[(rootPc + semi) % 12]}${scale === 'minor' ? ['m', '', '', ''][0] : ''}`.concat(
      scale === 'minor' && semi === 0 ? '' : '',
    )).map((s, i) => `${s}${chordSuffix(i, scale)}`);
  }
  return ['킥', '스네어', '하이햇'];
}

function chordSuffix(i: number, scale: ScaleName): string {
  if (scale === 'minor') return ['m', '', '', ''][i] ?? '';
  return ['', '', 'm', ''][i] ?? '';
}

export function defaultPattern(instrument: InstrumentKind): PatternState['steps'] {
  const shape = patternShape(instrument);
  const grid = Array.from({ length: shape.rows }, () => new Array(shape.cols).fill(false));
  if (instrument === 'piano') {
    const hits: [number, number][] = [
      [0, 0], [2, 2], [4, 4], [2, 6], [5, 8], [4, 10], [2, 12], [0, 14],
    ];
    hits.forEach(([row, col]) => (grid[row][col] = true));
  } else if (instrument === 'pad') {
    grid[0][0] = true;
    grid[1][1] = true;
    grid[2][2] = true;
    grid[3][3] = true;
  } else {
    [0, 6, 8].forEach((s) => (grid[0][s] = true));
    [4, 12].forEach((s) => (grid[1][s] = true));
    for (let s = 0; s < 16; s += 2) grid[2][s] = true;
  }
  return grid;
}

/* ------------------------------------------------------------------ utils */

function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Mixer {
  sr: number;
  L: Float32Array;
  R: Float32Array;
}

function makeMixer(seconds: number, sr: number): Mixer {
  const n = Math.ceil(seconds * sr);
  return { sr, L: new Float32Array(n), R: new Float32Array(n) };
}

function addTone(
  m: Mixer,
  t0: number,
  dur: number,
  freq: number,
  amp: number,
  opts: { pan?: number; harmonics?: number[]; attack?: number; release?: number; decay?: number; vibrato?: number; detuneCents?: number } = {},
) {
  const { sr } = m;
  const pan = opts.pan ?? 0;
  const harm = opts.harmonics ?? [1, 0.45, 0.22, 0.1, 0.05];
  const attack = opts.attack ?? 0.008;
  const release = opts.release ?? 0.12;
  const decay = opts.decay ?? 0;
  const vib = opts.vibrato ?? 0;
  const detune = Math.pow(2, (opts.detuneCents ?? 0) / 1200);
  const start = Math.floor(t0 * sr);
  const total = Math.floor(dur * sr);
  const lg = Math.cos(((pan + 1) * Math.PI) / 4);
  const rg = Math.sin(((pan + 1) * Math.PI) / 4);
  const f0 = freq * detune;
  const nyq = sr / 2;
  for (let i = 0; i < total; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= m.L.length) continue;
    const t = i / sr;
    let env = 1;
    if (t < attack) env = t / attack;
    const relStart = dur - release;
    if (t > relStart) env *= Math.max(0, (dur - t) / release);
    if (decay > 0) env *= Math.exp(-t / decay);
    if (env <= 0) continue;
    const vibPhase = vib > 0 ? 1 + 0.0035 * Math.sin(2 * Math.PI * 5.2 * t) * vib : 1;
    let s = 0;
    for (let h = 0; h < harm.length; h++) {
      const f = f0 * vibPhase * (h + 1);
      if (f > nyq * 0.95) break;
      s += harm[h] * Math.sin(2 * Math.PI * f * t + h * 0.3);
    }
    const v = s * amp * env * 0.32;
    m.L[idx] += v * lg;
    m.R[idx] += v * rg;
  }
}

function addNoise(m: Mixer, t0: number, dur: number, amp: number, hp = 0.6, decay = 0.08, seed = 1) {
  const { sr } = m;
  const start = Math.floor(t0 * sr);
  const total = Math.floor(dur * sr);
  const rnd = mulberry32(seed);
  let prev = 0;
  for (let i = 0; i < total; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= m.L.length) continue;
    const t = i / sr;
    const env = Math.exp(-t / decay) * Math.min(1, t / 0.002);
    const n = rnd() * 2 - 1;
    const filtered = n - prev * hp;
    prev = n;
    const v = filtered * amp * env;
    m.L[idx] += v;
    m.R[idx] += v * 0.92;
  }
}

function addKick(m: Mixer, t0: number, amp = 0.9) {
  const { sr } = m;
  const dur = 0.42;
  const start = Math.floor(t0 * sr);
  const total = Math.floor(dur * sr);
  for (let i = 0; i < total; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= m.L.length) continue;
    const t = i / sr;
    const f = 118 * Math.exp(-t * 26) + 44;
    const env = Math.exp(-t * 8.5) * Math.min(1, t / 0.004);
    const v = Math.sin(2 * Math.PI * f * t) * amp * env * 0.7;
    m.L[idx] += v;
    m.R[idx] += v;
  }
}

function addSnare(m: Mixer, t0: number, amp = 0.55) {
  const { sr } = m;
  const dur = 0.24;
  const start = Math.floor(t0 * sr);
  const total = Math.floor(dur * sr);
  const rnd = mulberry32(Math.floor(t0 * 1000) + 7);
  let prev = 0;
  for (let i = 0; i < total; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= m.L.length) continue;
    const t = i / sr;
    const env = Math.exp(-t * 18);
    const n = rnd() * 2 - 1;
    const hp = n - prev * 0.85;
    prev = n;
    const v = (hp * 0.8 + Math.sin(2 * Math.PI * 185 * t) * 0.35) * amp * env * 0.5;
    m.L[idx] += v;
    m.R[idx] += v * 0.95;
  }
}

function addHat(m: Mixer, t0: number, amp = 0.22, open = false) {
  const { sr } = m;
  const dur = open ? 0.22 : 0.06;
  const start = Math.floor(t0 * sr);
  const total = Math.floor(dur * sr);
  const rnd = mulberry32(Math.floor(t0 * 1000) + 31);
  let prev = 0;
  for (let i = 0; i < total; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= m.L.length) continue;
    const t = i / sr;
    const env = Math.exp(-t * (open ? 22 : 70));
    const n = rnd() * 2 - 1;
    const hp = n - prev * 0.95;
    prev = n;
    const v = hp * amp * env * 0.5;
    m.L[idx] += v * 0.9;
    m.R[idx] += v;
  }
}

function toBuffer(m: Mixer, sampleRate: number, tailSeconds = 0.5): AudioBuffer {
  const buf = new AudioBuffer({ numberOfChannels: 2, length: m.L.length + Math.floor(tailSeconds * sampleRate), sampleRate });
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  for (let i = 0; i < m.L.length; i++) {
    L[i] = Math.max(-1, Math.min(1, m.L[i]));
    R[i] = Math.max(-1, Math.min(1, m.R[i]));
  }
  return buf;
}

function chordNotes(rootMidi: number, quality: 'maj' | 'min'): number[] {
  // absolute MIDI notes of the triad (+ octave) rooted at rootMidi — callers pass midiToFreq(n)
  const intervals = quality === 'maj' ? [0, 4, 7, 12] : [0, 3, 7, 12];
  return intervals.map((iv) => rootMidi + iv);
}

/* ------------------------------------------------------------ instruments */

export interface RenderOptions {
  bpm: number;
  key: string;
  scale: ScaleName;
  sampleRate?: number;
}

const degreeSemis = (scale: ScaleName) => SCALES[scale];

/** Render a 1-bar (piano/drums) or 4-bar (pad) pattern, repeated 4 times. */
export function renderPattern(steps: boolean[][], instrument: InstrumentKind, opts: RenderOptions): AudioBuffer {
  const sr = opts.sampleRate ?? 48000;
  const rootPc = Math.max(0, NOTE_NAMES.indexOf(opts.key));
  const beat = 60 / opts.bpm;
  const bar = beat * 4;
  const bars = instrument === 'pad' ? 4 : 4;
  const m = makeMixer(bar * bars + 0.8, sr);

  if (instrument === 'piano') {
    const stepDur = bar / 16;
    const scale = degreeSemis(opts.scale);
    for (let rep = 0; rep < bars; rep++) {
      steps.forEach((row, r) =>
        row.forEach((on, c) => {
          if (!on) return;
          const iv = scale[r % 7] + (r >= 7 ? 12 : 0);
          const midi = 60 + rootPc + iv;
          addTone(m, rep * bar + c * stepDur, Math.min(0.75, 0.28 + stepDur * 2.4), midiToFreq(midi), 0.5, {
            pan: ((midi % 12) - 6) / 18,
            harmonics: [1, 0.5, 0.28, 0.14, 0.07, 0.035],
            decay: 0.9,
            release: 0.25,
          });
        }),
      );
    }
  } else if (instrument === 'pad') {
    const prog = opts.scale === 'minor' ? [0, 8, 3, 10] : [0, 7, 9, 5];
    steps.forEach((row, r) => {
      row.forEach((on, c) => {
        if (!on) return;
        const semi = prog[r];
        const quality: 'maj' | 'min' = opts.scale === 'minor' ? (r === 0 ? 'min' : 'maj') : (r === 2 ? 'min' : 'maj');
        const root = 48 + rootPc + semi;
        chordNotes(root, quality).forEach((n, i) => {
          addTone(m, c * bar + 0.01, bar * 0.98, midiToFreq(n), 0.2, {
            attack: 0.35,
            release: 0.5,
            pan: (i - 1.5) / 4,
            harmonics: [1, 0.35, 0.18, 0.08],
            detuneCents: i % 2 === 0 ? 4 : -4,
          });
        });
      });
    });
  } else {
    const stepDur = bar / 16;
    for (let rep = 0; rep < bars; rep++) {
      steps.forEach((row, r) => {
        row.forEach((on, c) => {
          if (!on) return;
          const t = rep * bar + c * stepDur;
          if (r === 0) addKick(m, t);
          else if (r === 1) addSnare(m, t);
          else addHat(m, t, c % 4 === 0 ? 0.26 : 0.18);
        });
      });
    }
  }

  return toBuffer(m, sr, 0.6);
}

/** A complete 8-bar backing track: pad + bass + drums + arpeggio. */
export function renderBackingTrack(opts: RenderOptions): AudioBuffer {
  const sr = opts.sampleRate ?? 48000;
  const rootPc = Math.max(0, NOTE_NAMES.indexOf(opts.key));
  const beat = 60 / opts.bpm;
  const bar = beat * 4;
  const bars = 8;
  const m = makeMixer(bar * bars + 0.8, sr);
  const prog = opts.scale === 'minor' ? [0, 8, 3, 10] : [0, 7, 9, 5];
  const quality: ('maj' | 'min')[] =
    opts.scale === 'minor' ? ['min', 'maj', 'maj', 'maj'] : ['maj', 'maj', 'min', 'maj'];

  for (let b = 0; b < bars; b++) {
    const ci = b % 4;
    // C3-based root: key A minor → A2/A3.. (the old 45+rootPc anchor played a semitone-shifted key)
    const root = 48 + rootPc + prog[ci];
    const t = b * bar;
    // pad
    chordNotes(root, quality[ci]).forEach((n, i) =>
      addTone(m, t, bar * 0.99, midiToFreq(n), 0.16, {
        attack: 0.25,
        release: 0.45,
        pan: (i - 1.5) / 5,
        harmonics: [1, 0.3, 0.15, 0.06],
        detuneCents: i % 2 ? -5 : 5,
      }),
    );
    // bass eighths
    for (let e = 0; e < 8; e++) {
      const note = root - 12 + (e === 7 ? 7 : 0);
      addTone(m, t + e * (beat / 2), beat * 0.42, midiToFreq(note), 0.4, {
        harmonics: [1, 0.35, 0.12],
        decay: 0.35,
        release: 0.06,
      });
    }
    // drums
    [0, 2].forEach((bt) => addKick(m, t + bt * beat));
    addKick(m, t + 2.5 * beat, 0.65);
    [1, 3].forEach((bt) => addSnare(m, t + bt * beat));
    for (let s = 0; s < 8; s++) addHat(m, t + s * (beat / 2), s % 2 ? 0.12 : 0.2, s === 7);
    // arpeggio
    const arp = chordNotes(root + 12, quality[ci]);
    for (let s = 0; s < 8; s++) {
      const n = arp[s % arp.length] + (s >= 4 ? 12 : 0);
      addTone(m, t + s * (beat / 2), beat * 0.4, midiToFreq(n), 0.12, {
        harmonics: [1, 0.3, 0.12],
        pan: s % 2 ? -0.3 : 0.3,
        decay: 0.4,
      });
    }
  }
  return toBuffer(m, sr, 0.8);
}

/** A deliberately imperfect "vocal" take: melody + vibrato + drift + breath noise. */
export function renderVocalTake(opts: RenderOptions & { bars?: number; seed?: number }): AudioBuffer {
  const sr = opts.sampleRate ?? 48000;
  const rootPc = Math.max(0, NOTE_NAMES.indexOf(opts.key));
  const beat = 60 / opts.bpm;
  const bars = opts.bars ?? 4;
  const m = makeMixer(beat * 4 * bars + 0.8, sr);
  const scale = SCALES[opts.scale];
  const degrees = [4, 2, 0, 2, 4, 4, 2, 7, 5, 4, 2, 0, 2, 4, 2, 0];
  const rnd = mulberry32(opts.seed ?? 12);
  for (let b = 0; b < bars; b++) {
    for (let q = 0; q < 4; q++) {
      const idx = (b * 4 + q) % degrees.length;
      const deg = degrees[idx];
      // C4-based melody: key A minor → A4.. (matches the selected key/scale)
      const midi = 60 + rootPc + scale[deg % 7] + (deg >= 7 ? 12 : 0);
      const t = b * 4 * beat + q * beat;
      const detune = (rnd() * 2 - 1) * 38; // intentional drift for the corrector
      addTone(m, t + 0.02, beat * 0.94, midiToFreq(midi), 0.42, {
        attack: 0.05,
        release: 0.18,
        harmonics: [1, 0.55, 0.3, 0.16, 0.08, 0.04],
        vibrato: 1,
        detuneCents: detune,
      });
      // consonant-ish breath layer
      addNoise(m, t + 0.02, Math.min(beat * 0.9, 0.35), 0.05, 0.3, 0.12, Math.floor(t * 100) + 5);
    }
  }
  // constant room noise floor
  const rnd2 = mulberry32(99);
  for (let i = 0; i < m.L.length; i++) {
    const v = (rnd2() * 2 - 1) * 0.0022;
    m.L[i] += v;
    m.R[i] += v;
  }
  return toBuffer(m, sr, 0.6);
}

/** Neutral test audio: chord bed + melody, modest level, a little hiss. */
export function renderTestTone(opts: RenderOptions): AudioBuffer {
  const sr = opts.sampleRate ?? 48000;
  const rootPc = Math.max(0, NOTE_NAMES.indexOf(opts.key));
  const beat = 60 / opts.bpm;
  const bar = beat * 4;
  const m = makeMixer(bar * 4 + 0.8, sr);
  const scale = SCALES[opts.scale];
  for (let b = 0; b < 4; b++) {
    const root = 57 + rootPc + (opts.scale === 'minor' ? [0, 3, 0, 4][b] : [0, 7, 0, 5][b]);
    [0, 3, 7].forEach((semi, i) =>
      addTone(m, b * bar, bar * 0.9, midiToFreq(root + semi - 12), 0.18, {
        attack: 0.15,
        release: 0.3,
        pan: (i - 1) / 3,
        harmonics: [1, 0.25, 0.1],
      }),
    );
    for (let q = 0; q < 4; q++) {
      const deg = (b * 2 + q) % 7;
      addTone(m, b * bar + q * beat, beat * 0.7, midiToFreq(57 + rootPc + scale[deg] + 12), 0.22, {
        decay: 0.4,
        release: 0.1,
      });
    }
  }
  const rnd = mulberry32(5);
  for (let i = 0; i < m.L.length; i++) {
    const v = (rnd() * 2 - 1) * 0.0015;
    m.L[i] += v;
    m.R[i] += v;
  }
  return toBuffer(m, sr, 0.6);
}
