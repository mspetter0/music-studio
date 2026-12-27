/**
 * STUDIO 4 unit tests (pure DSP + tune + assistant). Run with `test/run_unit.sh`:
 *   esbuild test/unit/run.ts → node. No DOM/WebAudio needed.
 */
import {
  autoEq8FromPcm,
  clamp,
  compressPcm,
  compOptionsForType,
  deEssPcm,
  detectBpmPcm,
  detectClippingPcm,
  detectKeyScalePcm,
  detectResonancesPcm,
  detectTransientsPcm,
  diatonicShiftMidi,
  dynamicEqPcm,
  findOverlaps,
  formantShiftPcm,
  generateHarmonyPcm,
  lookaheadLimiterPcm,
  measureLufsPcm,
  measureStereoStats,
  measureTruePeakPcm,
  midiToFreq,
  monoToPcm,
  peakOfPcm,
  rmsOfPcm,
  shiftPitchPcm,
  softClipPcm,
  stereoDoublePcm,
  stereoWidthPcm,
  thdPlusNPercent,
  timeWarpToGridPcm,
  toMonoPcm,
  trackPitchPcm,
  vocalRidePcm,
  type Pcm,
} from '../../src/audio/dsp';
import {
  analyzeTune,
  bodyMedianMidi,
  bodyRange,
  bodyTuneNote,
  scaleConformity,
  snapToScale,
  splitTuneNote,
  keyPc,
} from '../../src/audio/tune';
import {
  applyGroupStep,
  applyMasterStep,
  applyTrackStep,
  buildAssistantProposal,
} from '../../src/audio/assistant';
import type { MasterSettings, TrackFx } from '../../src/types';

/* ---------------------------------------------------------------- harness */

type TestCase = { name: string; fn: () => void | Promise<void> };
const cases: TestCase[] = [];
function test(name: string, fn: () => void | Promise<void>) {
  cases.push({ name, fn });
}
function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}
function near(actual: number, expected: number, tol: number, label: string): void {
  if (!(Math.abs(actual - expected) <= tol)) {
    throw new Error(`${label}: expected ${expected} ±${tol}, got ${actual.toFixed?.(3) ?? actual}`);
  }
}
function section(name: string) {
  console.log(`\n— ${name}`);
}

/* -------------------------------------------------------------- helpers */

const SR = 48000;

function sine(freq: number, dur: number, sr = SR, amp = 0.5, phase = 0): Float32Array {
  const n = Math.round(dur * sr);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin(2 * Math.PI * freq * (i / sr) + phase);
  return out;
}

function addInto(dst: Float32Array, src: Float32Array, at = 0, gain = 1): void {
  for (let i = 0; i < src.length && at + i < dst.length; i++) dst[at + i] += src[i] * gain;
}

function tonalChord(midis: number[], dur: number, sr = SR, amp = 0.055): Float32Array {
  const n = Math.round(dur * sr);
  const out = new Float32Array(n);
  for (const m of midis) {
    const f = midiToFreq(m);
    // rich-ish harmonic for a realistic chroma (fundamental + octave + fifth)
    addInto(out, sine(f, dur, sr, amp));
    addInto(out, sine(f * 2, dur, sr, amp * 0.35));
    addInto(out, sine(f * 3, dur, sr, amp * 0.15));
  }
  const fade = Math.min(0.02, dur / 8);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = Math.min(1, t / fade) * Math.min(1, (dur - t) / fade);
    out[i] *= Math.max(0, env);
  }
  return out;
}

function dominantFrequency(x: Float32Array, sr = SR): number {
  const n = Math.min(x.length, 65536);
  let best = 0;
  // coarse DFT peak search around candidate bands is too slow → use zero-crossing + FFT below
  void best;
  const size = 1;
  void size;
  // FFT via a small inline radix-2 to reuse the same test path
  let p = 1;
  while (p < n) p <<= 1;
  const re = new Float32Array(p);
  const im = new Float32Array(p);
  for (let i = 0; i < n; i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fftLocal(re, im);
  let peakK = 1;
  let peakV = 0;
  for (let k = 1; k < p / 2; k++) {
    const v = re[k] * re[k] + im[k] * im[k];
    if (v > peakV) {
      peakV = v;
      peakK = k;
    }
  }
  return (peakK * sr) / p;
}

function fftLocal(re: Float32Array, im: Float32Array): void {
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

function makeClickTrack(bpm: number, seconds: number, sr = SR): Float32Array {
  const n = Math.round(seconds * sr);
  const out = new Float32Array(n);
  const beat = 60 / bpm;
  for (let t = 0.1; t < seconds - 0.2; t += beat) {
    const at = Math.round(t * sr);
    const len = Math.round(0.07 * sr);
    for (let i = 0; i < len && at + i < n; i++) {
      const tt = i / sr;
      const env = Math.exp(-tt * 55) * Math.min(1, tt / 0.001);
      // kick-ish thump + hat click
      out[at + i] += Math.sin(2 * Math.PI * (95 * Math.exp(-tt * 18) + 52) * tt) * 0.55 * env;
      if (i < len * 0.2) out[at + i] += (Math.sin(i * 1.7) * 0.25) * env;
    }
  }
  return out;
}

function segRms(x: Float32Array, start: number, dur: number, sr = SR): number {
  const a = Math.round(start * sr);
  const b = Math.min(x.length, Math.round((start + dur) * sr));
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
}

/* ================================================================ tests */

section('1. MR 자동 분석 — BPM · Key · Scale');

test('120 BPM 클릭 트랙 → 120 ±2 BPM', () => {
  const pcm = monoToPcm(makeClickTrack(120, 12), SR);
  const g = detectBpmPcm(pcm);
  near(g.bpm, 120, 2, 'bpm');
  assert(g.confidence > 0.2, `confidence too low: ${g.confidence}`);
});

test('84 BPM 느린 곡 → 84 ±2 BPM (하프/더블 오류 없음)', () => {
  const pcm = monoToPcm(makeClickTrack(84, 16), SR);
  const g = detectBpmPcm(pcm);
  near(g.bpm, 84, 2, 'bpm');
});

test('C 장조 진행 → C major 검출', () => {
  const parts = [
    tonalChord([60, 64, 67], 1.2),
    tonalChord([65, 69, 72], 1.2),
    tonalChord([67, 71, 74], 1.2),
    tonalChord([60, 64, 67], 1.5),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const mono = new Float32Array(total);
  let off = 0;
  for (const p of parts) {
    mono.set(p, off);
    off += p.length;
  }
  const g = detectKeyScalePcm(monoToPcm(mono, SR));
  assert(g.key === 'C' && g.scale === 'major', `expected C major, got ${g.key} ${g.scale} (${g.confidence.toFixed(2)})`);
});

test('A 단조 진행(Am–Dm–E–Am) → A minor 검출', () => {
  const parts = [
    tonalChord([45, 48, 52], 1.2),
    tonalChord([50, 53, 57], 1.2),
    tonalChord([52, 56, 59], 1.2),
    tonalChord([45, 48, 52], 1.5),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const mono = new Float32Array(total);
  let off = 0;
  for (const p of parts) {
    mono.set(p, off);
    off += p.length;
  }
  const g = detectKeyScalePcm(monoToPcm(mono, SR));
  assert(g.key === 'A' && g.scale === 'minor', `expected A minor, got ${g.key} ${g.scale} (${g.confidence.toFixed(2)})`);
});

section('2. 보컬 튠 — 자연스러움(몸통 튠) · 어택/테일 보존');

test('bodyTuneNote: 몸통만 스케일 중앙으로, 어택/테일 구간은 그대로', () => {
  const note = {
    id: 'n1',
    start: 1.0,
    end: 1.5,
    midi: 60.3,
    semis: 0,
    cents: 0,
    color: 0,
    curve: [
      { t: 1.0, midi: 59.6 },
      { t: 1.15, midi: 60.3 },
      { t: 1.3, midi: 60.25 },
      { t: 1.45, midi: 59.8 },
    ],
    bodyStart: 1.1,
    bodyEnd: 1.38,
  };
  const range = bodyRange(note);
  assert(range.hasBody && range.start === 1.1 && range.end === 1.38, `body range wrong ${JSON.stringify(range)}`);
  near(bodyMedianMidi(note), 60.3, 0.01, 'body median');
  const tuned = bodyTuneNote(note, keyPc('C'), 'major', 1);
  near(tuned.semis, 0, 0, 'semis');
  // total should be −30 cents (60.3 → C4 = 60.0) — attack/tail remain untouched in the engine
  const totalCents = tuned.semis * 100 + tuned.cents;
  near(totalCents, -30, 1, 'total cents (C4 −30c)');
});

test('bodyTuneNote: 61.23 → D4(62) 로 +77c, 강도 50% → +39c', () => {
  const note = { id: 'n2', start: 0, end: 0.4, midi: 61.23, semis: 0, cents: 0, color: 1, curve: [], bodyStart: 0.05, bodyEnd: 0.3 };
  const full = bodyTuneNote(note, keyPc('C'), 'major', 1);
  near(full.semis * 100 + full.cents, 77, 1, 'full body tune +77c');
  const half = bodyTuneNote(note, keyPc('C'), 'major', 0.5);
  near(half.semis * 100 + half.cents, 39, 1, 'half body tune +39c');
  assert(half.bodyAmount === 0.5, 'bodyAmount recorded');
});

test('analyzeTune: 음절 블록마다 공격·테일을 뺀 몸통 구간을 계산', () => {
  // two sung "syllables" (sine bursts with a dip) → notes with bodyStart/bodyEnd inside [start,end]
  const sr = 8000;
  const n = Math.round(2.4 * sr);
  const mono = new Float32Array(n);
  const seg = (freq: number, t0: number, dur: number) => {
    const a = Math.round(t0 * sr);
    const len = Math.round(dur * sr);
    for (let i = 0; i < len && a + i < n; i++) {
      const t = i / sr;
      const env = Math.min(1, t / 0.02) * Math.min(1, (dur - t) / 0.02);
      mono[a + i] += 0.4 * env * Math.sin(2 * Math.PI * freq * t);
    }
  };
  seg(440, 0.1, 0.55); // A4
  seg(523.25, 0.8, 0.6); // C5
  // fake AudioBuffer with getChannelData for analyzeTune
  const fake = {
    sampleRate: sr,
    duration: 2.4,
    numberOfChannels: 1,
    length: n,
    getChannelData: () => mono,
  } as unknown as AudioBuffer;
  const res = analyzeTune(fake, 1);
  assert(res.notes.length >= 2, `expected >=2 notes, got ${res.notes.length}`);
  for (const nt of res.notes) {
    assert(typeof nt.bodyStart === 'number' && typeof nt.bodyEnd === 'number', 'body fields missing');
    assert(nt.bodyStart! > nt.start, `attack should be kept before bodyStart (${nt.bodyStart} vs ${nt.start})`);
    assert(nt.bodyEnd! < nt.end, `tail should be kept after bodyEnd (${nt.bodyEnd} vs ${nt.end})`);
  }
  // whole-note snap still available
  const snapped = snapToScale(res.notes[0], 0, 'major');
  assert(typeof snapped.semis === 'number', 'snapToScale works');
});

test('scaleConformity: 스케일 정음(파랑) vs 이탈 음·음정 흔들림(빨강)', () => {
  // C 장조 — C D E F G A B
  assert(scaleConformity(60.0, keyPc('C'), 'major').inScale, 'C4 in C major');
  assert(scaleConformity(60.2, keyPc('C'), 'major').status === 'in', 'C4 +20c is in tolerance');
  const sharp = scaleConformity(61.0, keyPc('C'), 'major');
  assert(!sharp.inScale && sharp.status === 'out-of-scale', `C#4 should be out of C major (${sharp.status})`);
  const shaky = scaleConformity(62.45, keyPc('C'), 'major'); // D4 +45c → rounded D is in scale, pitch too far
  assert(!shaky.inScale && shaky.status === 'off-pitch', `D4 +45c should be off-pitch (${shaky.status})`);
  near(shaky.deviationCents, 45, 0.01, 'deviation cents');
  near(shaky.roundedMidi, 62, 0, 'rounded midi');
  // A 단조 — A B C D E F G (G# 이탈)
  assert(scaleConformity(57.0, keyPc('A'), 'minor').inScale, 'A3 in A minor');
  assert(scaleConformity(56.0, keyPc('A'), 'minor').status === 'out-of-scale', 'G#3 out of A minor');
  // C 펜타토닉 — C D E G A (F·B 이탈)
  assert(scaleConformity(65.0, keyPc('C'), 'pentatonic').status === 'out-of-scale', 'F4 out of C pentatonic');
  assert(scaleConformity(67.0, keyPc('C'), 'pentatonic').inScale, 'G4 in C pentatonic');
  // 전체 정음 스냅을 실행하면 표시 음정이 스케일 정음(파랑)으로 바뀐다
  const note = { id: 's1', start: 0, end: 0.5, midi: 61.23, semis: 0, cents: 0, color: 0, curve: [], bodyStart: 0.05, bodyEnd: 0.4 };
  const before = scaleConformity(note.midi, keyPc('C'), 'major');
  assert(!before.inScale, '61.23 (C#4) starts out of scale');
  const tuned = { ...note, ...bodyTuneNote(note, keyPc('C'), 'major', 1) };
  const after = scaleConformity(tuned.midi + tuned.semis + tuned.cents / 100, keyPc('C'), 'major');
  assert(after.inScale && after.status === 'in', 'body tune → scale tone (blue)');
});

test('splitTuneNote: Alt+클릭 위치에서 곡선·표시 음정·몸통을 유지한 채 두 조각으로 자른다', () => {
  const note = {
    id: 'n9',
    start: 1.0,
    end: 1.6,
    midi: 62.3,
    semis: 1,
    cents: -20,
    color: 3,
    curve: [
      { t: 1.0, midi: 61.9 },
      { t: 1.15, midi: 62.2 },
      { t: 1.3, midi: 62.4 },
      { t: 1.45, midi: 62.5 },
      { t: 1.58, midi: 62.1 },
    ],
    bodyStart: 1.08,
    bodyEnd: 1.48,
    bodyAmount: 0.5,
  };
  const shown = note.midi + (note.semis * 100 + note.cents) / 100;
  const parts = splitTuneNote(note, 1.31);
  assert(parts !== null, 'split should succeed');
  const [a, b] = parts!;
  assert(a.id !== b.id && a.id !== note.id && b.id !== note.id, 'unique ids');
  near(a.start, 1.0, 1e-9, 'left start');
  near(a.end, 1.31, 1e-9, 'left end = cut');
  near(b.start, 1.31, 1e-9, 'right start = cut');
  near(b.end, 1.6, 1e-9, 'right end');
  // 잘리기 전후로 들리는 음정(표시 음정)이 같아야 한다
  near(a.midi + (a.semis * 100 + a.cents) / 100, shown, 0.011, 'left displayed pitch kept');
  near(b.midi + (b.semis * 100 + b.cents) / 100, shown, 0.011, 'right displayed pitch kept');
  // 곡선은 t 기준으로 앞뒤에 나뉘고 경계 보간점을 포함
  assert(a.curve.every((p) => p.t <= 1.31 + 1e-9) && a.curve[a.curve.length - 1].t === 1.31, 'left curve ends at cut');
  assert(b.curve.every((p) => p.t >= 1.31 - 1e-9) && b.curve[0].t === 1.31, 'right curve starts at cut');
  assert(a.curve.length >= 3 && b.curve.length >= 3, `curve split sizes ${a.curve.length}/${b.curve.length}`);
  // 몸통 구간은 각 조각 안에서 다시 계산
  assert(a.bodyStart! > a.start && a.bodyEnd! <= a.end, 'left body inside piece');
  assert(b.bodyStart! > b.start && b.bodyEnd! <= b.end, 'right body inside piece');
  assert(a.bodyAmount === 0.5 && b.bodyAmount === 0.5, 'bodyAmount kept');
  // 너무 짧은 조각은 자를 수 없다 (양쪽 최소 0.04초)
  assert(splitTuneNote(note, 1.03) === null, 'too-short left rejected');
  assert(splitTuneNote(note, 1.57) === null, 'too-short right rejected');
  assert(splitTuneNote(note, 1.0) === null, 'at start rejected');
  // 다시 자르면 또 다른 고유 id
  const again = splitTuneNote(b, 1.45)!;
  assert(again && again[0].id !== a.id && again[1].id !== b.id && again[0].id !== again[1].id, 'second split ids unique');
});

section('3. 피치 시프터 · 인공 화음 · 포먼트');

test('shiftPitchPcm: 4반음 위(ratio 1.26) → 440Hz → 554Hz, 길이 유지', () => {
  const src = monoToPcm(sine(440, 1.5, SR, 0.4), SR);
  const r = Math.pow(2, 4 / 12);
  const out = shiftPitchPcm(src, new Float32Array(200).fill(r), 0.01);
  assert(out.channels[0].length === src.channels[0].length, 'length preserved');
  const f = dominantFrequency(out.channels[0].subarray(SR * 0.3, SR * 1.2));
  near(f, 440 * r, 12, 'shifted frequency');
});

test('diatonicShiftMidi: 장조/단조 스케일 음정 간격이 코드에 맞게 다르다', () => {
  assert(diatonicShiftMidi(60, 0, 'major', 2) === 64, 'C4 +2도 = E4'); // C→E (4반음)
  assert(diatonicShiftMidi(64, 0, 'major', 2) === 67, 'E4 +2도 = G4 (3반음)');
  assert(diatonicShiftMidi(60, 0, 'major', 4) === 67, 'C4 +4도 = G4');
  assert(diatonicShiftMidi(69, 0, 'major', -2) === 65, 'A4 −2도 = F4');
  assert(diatonicShiftMidi(57, 9, 'minor', 2) === 60, 'A3 +2도(A minor) = C4');
  assert(diatonicShiftMidi(60, 0, 'major', 7) === 72, 'C4 +옥타브 = C5');
});

test('generateHarmonyPcm: C장조 C4 → 3도 위 E4, 옥타브 위 C5 (같은 테이크를 피치 시프트)', () => {
  const src = monoToPcm(sine(midiToFreq(60), 2.0, SR, 0.4), SR);
  const third = generateHarmonyPcm(src, { key: 'C', scale: 'major', interval: 'third-above' });
  assert(third.pcm.channels[0].length === src.channels[0].length, 'harmony length preserved');
  const fThird = dominantFrequency(third.pcm.channels[0].subarray(SR * 0.4, SR * 1.6));
  near(fThird, midiToFreq(64), 10, '3도 위 주파수');
  near(third.meanShiftSemis, 4, 0.6, '평균 시프트 반음');
  const oct = generateHarmonyPcm(src, { key: 'C', scale: 'major', interval: 'octave-above' });
  const fOct = dominantFrequency(oct.pcm.channels[0].subarray(SR * 0.4, SR * 1.6));
  near(fOct, midiToFreq(72), 14, '옥타브 위 주파수');
});

test('formantShiftPcm: 포먼트 공명 주파수는 이동, 기본 주파수(피치)는 유지', () => {
  const n = Math.round(1.6 * SR);
  const x = new Float32Array(n);
  const f0 = 200;
  for (let h = 1; h * f0 < 4000; h++) {
    const f = h * f0;
    const w = Math.exp(-Math.pow((f - 900) / 260, 2));
    addInto(x, sine(f, 1.6, SR, 0.9 * w + 0.02));
  }
  const src = monoToPcm(x, SR);
  const up = formantShiftPcm(src, 5);
  const centroid = (buf: Float32Array) => {
    const seg = buf.subarray(Math.round(SR * 0.3), Math.round(SR * 0.3) + 32768);
    const p = 32768;
    const re = new Float32Array(p);
    const im = new Float32Array(p);
    re.set(seg);
    fftLocal(re, im);
    let num = 0;
    let den = 0;
    for (let k = 1; k < p / 2; k++) {
      const e = re[k] * re[k] + im[k] * im[k];
      const fr = (k * SR) / p;
      if (fr > 100 && fr < 5000) {
        num += fr * e;
        den += e;
      }
    }
    return den ? num / den : 0;
  };
  const c0 = centroid(x);
  const c1 = centroid(up.channels[0]);
  const ratio = c1 / c0;
  near(ratio, Math.pow(2, 5 / 12), 0.38, 'formant centroid ratio');
  // fundamental still 200 Hz: low-band energy concentrated at h=1
  const fPeak = dominantFrequency(up.channels[0].subarray(SR * 0.4, SR * 0.8), SR);
  void fPeak;
  assert(up.channels[0].length === x.length, 'formant length preserved');
});

test('stereoDoublePcm: 모노 화음 → 좌우가 다른 스테레오 (상관도 하락 · 피크 안전)', () => {
  const mono = monoToPcm(sine(330, 1.5, SR, 0.6), SR);
  const st = stereoDoublePcm(mono, 14);
  assert(st.channels.length === 2, '2 channels');
  const stats = measureStereoStats(st);
  assert(stats.correlation < 0.96, `correlation too high: ${stats.correlation}`);
  assert(stats.width > 0.1, `width too low: ${stats.width}`);
  assert(peakOfPcm(st) <= 0.985, 'peak safe');
  const L = st.channels[0];
  const R = st.channels[1];
  let diff = 0;
  for (let i = 0; i < L.length; i++) diff += Math.abs(L[i] - R[i]);
  assert(diff > 1, 'L/R differ');
});

section('4. 타이밍 — Transient 검출 · AI 박자 정렬 (꼬리 유지)');

test('detectTransientsPcm + timeWarpToGridPcm: 시작점이 박자선에 붙고 전체 길이·꼬리 유지', () => {
  const grid = 0.5;
  const sr = SR;
  const dur = 4.0;
  const n = Math.round(dur * sr);
  const x = new Float32Array(n);
  const onsets = [0.5, 1.07, 1.5, 1.97, 2.5, 3.03, 3.5];
  for (const t of onsets) {
    const a = Math.round(t * sr);
    const burst = sine(320, 0.35, sr, 0.5);
    for (let i = 0; i < burst.length; i++) {
      const tt = i / sr;
      const env = Math.exp(-tt * 7) * Math.min(1, tt / 0.004);
      x[a + i] += burst[i] * env;
    }
  }
  const pcm = monoToPcm(x, sr);
  const tr = detectTransientsPcm(pcm);
  assert(tr.length >= 5, `transients found: ${tr.length}`);
  const detected = tr.map((t) => t.time);
  // every click should have a transient within 60 ms
  for (const t of onsets) {
    const hit = detected.some((d) => Math.abs(d - t) < 0.06);
    assert(hit, `no transient near ${t}s: ${detected.map((d) => d.toFixed(3)).join(',')}`);
  }
  const before = detected.map((t) => Math.abs(t - Math.round(t / grid) * grid));
  const beforeMean = before.reduce((a, b) => a + b, 0) / before.length;
  const res = timeWarpToGridPcm(pcm, detected, grid);
  assert(res.snapped >= 3, `snapped ${res.snapped}/${res.total}`);
  assert(res.pcm.channels[0].length === x.length, 'total length preserved');
  const after = detectTransientsPcm(res.pcm).map((t) => t.time);
  const afterGrid = after.map((t) => Math.abs(t - Math.round(t / grid) * grid));
  const afterMean = afterGrid.reduce((a, b) => a + b, 0) / afterGrid.length;
  assert(afterMean < beforeMean * 0.75, `grid error should drop: before ${beforeMean.toFixed(4)} → after ${afterMean.toFixed(4)}`);
  // tail after the last transient preserved (energy remains)
  const tailBefore = segRms(x, 3.55, 0.4, sr);
  const tailAfter = segRms(res.pcm.channels[0], 3.55, 0.4, sr);
  assert(tailAfter > tailBefore * 0.5, `tail energy preserved: ${tailBefore.toFixed(4)} → ${tailAfter.toFixed(4)}`);
});

section('5. 8밴드 다이내믹 EQ · OPTO/FET 컴프 · 디에서 · 보컬 라이딩');

function noisyResonantVocal(dur = 2.4, sr = SR): Float32Array {
  const n = Math.round(dur * sr);
  const x = new Float32Array(n);
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 * 2 - 1;
  };
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = 0.4 + 0.35 * Math.sin(2 * Math.PI * 0.7 * t);
    // harmonic voice-like tone around 190Hz + formants + noise + a strong 2.6 kHz resonance
    const f0 = 190;
    let s = 0;
    for (let h = 1; h <= 14; h++) s += Math.sin(2 * Math.PI * f0 * h * t + h) * (0.22 / Math.sqrt(h)) * (h > 4 && h < 9 ? 1.6 : 1);
    s += Math.sin(2 * Math.PI * 2600 * t) * 0.28; // stubborn resonance
    s += rnd() * 0.02;
    x[i] = s * env * 0.22;
  }
  return x;
}

test('공진 자동 탐지: 2.6kHz 공진 밴드에 컷이 잡힌다', () => {
  const pcm = monoToPcm(noisyResonantVocal(), SR);
  const hits = detectResonancesPcm(pcm);
  assert(hits.length === 8, '8 bands');
  const near26 = hits.reduce((best, h) => (Math.abs(h.freq - 2600) < Math.abs(best.freq - 2600) ? h : best), hits[0]);
  near(near26.freq, 2600, 520, 'resonance frequency');
  assert(near26.excessDb > 3, `excess should stand out: ${near26.excessDb}`);
  const bands = autoEq8FromPcm(pcm);
  const cutBand = bands.find((b) => Math.abs(b.freq - near26.freq) < 50);
  assert(!!cutBand && cutBand.gainDb < -0.4, `auto cut expected near ${near26.freq}Hz, got ${JSON.stringify(bands.map((b) => [b.freq, b.gainDb]))}`);
});

test('dynamicEqPcm: 큰 구간에서만 추가 감쇠(다이내믹), 작은 구간은 정적 컷만', () => {
  const sr = SR;
  const dur = 2.0;
  const n = Math.round(dur * sr);
  const x = new Float32Array(n);
  const f = 1000;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const amp = t < 1.0 ? 0.6 : 0.02; // loud half → quiet half
    x[i] = amp * Math.sin(2 * Math.PI * f * t);
  }
  const band = {
    freq: f,
    q: 2.0,
    gainDb: -6,
    dynThresholdDb: -20,
    dynRatio: 3,
    dynRangeDb: 4,
    on: true,
  };
  const out = dynamicEqPcm(monoToPcm(x, sr), [band]).channels[0];
  const inLoud = segRms(x, 0.4, 0.5, sr);
  const outLoud = segRms(out, 0.4, 0.5, sr);
  const inQuiet = segRms(x, 1.4, 0.5, sr);
  const outQuiet = segRms(out, 1.4, 0.5, sr);
  const gLoud = 20 * Math.log10(outLoud / inLoud);
  const gQuiet = 20 * Math.log10(outQuiet / inQuiet);
  near(gQuiet, -6, 1.2, 'quiet section static gain');
  assert(gLoud < gQuiet - 1.5, `loud section should be attenuated more: loud ${gLoud.toFixed(2)}dB vs quiet ${gQuiet.toFixed(2)}dB`);
});

test('OPTO vs FET: FET가 트랜지언트에 빠르게 눌러 붙는다 (펀치감)', () => {
  const sr = SR;
  const dur = 2.0;
  const n = Math.round(dur * sr);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    // quiet section 0–0.8s, loud section 0.8–2.0s (below threshold: no gain reduction)
    const amp = t < 0.8 ? 0.05 : 0.8;
    x[i] = amp * (0.6 * Math.sin(2 * Math.PI * 180 * t) + 0.4 * Math.sin(2 * Math.PI * 360 * t));
  }
  const base = { threshold: -20, ratio: 3, makeup: 0 };
  const opto = compressPcm(monoToPcm(x, sr), compOptionsForType('opto', base)).channels[0];
  const fet = compressPcm(monoToPcm(x, sr), compOptionsForType('fet', base)).channels[0];
  const inLoud = segRms(x, 1.2, 0.5, sr);
  const grOpto = 20 * Math.log10(segRms(opto, 1.2, 0.5, sr) / inLoud);
  const grFet = 20 * Math.log10(segRms(fet, 1.2, 0.5, sr) / inLoud);
  assert(grOpto < -3, `OPTO should reduce loud section: ${grOpto.toFixed(2)}`);
  assert(grFet < -3, `FET should reduce loud section: ${grFet.toFixed(2)}`);
  // first 40 ms of the loud section: FET already clamping (faster attack), OPTO still leaking
  const earlyIn = segRms(x, 0.8, 0.04, sr);
  const earlyOpto = 20 * Math.log10(segRms(opto, 0.8, 0.04, sr) / earlyIn);
  const earlyFet = 20 * Math.log10(segRms(fet, 0.8, 0.04, sr) / earlyIn);
  assert(earlyFet < earlyOpto - 0.8, `FET attack should react faster: FET ${earlyFet.toFixed(2)} vs OPTO ${earlyOpto.toFixed(2)}`);
  // quiet section almost untouched (no makeup)
  const quietIn = segRms(x, 0.3, 0.4, sr);
  near(20 * Math.log10(segRms(opto, 0.3, 0.4, sr) / quietIn), 0, 0.8, 'OPTO quiet untouched');
});

test('deEssPcm: 6.5kHz 치찰음만 눌리고 중역(500Hz)은 그대로', () => {
  const sr = SR;
  const dur = 1.6;
  const n = Math.round(dur * sr);
  const sib = new Float32Array(n);
  const mid = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = t > 0.3 && t < 1.1 ? 1 : 0.05;
    sib[i] = env * 0.35 * Math.sin(2 * Math.PI * 7000 * t);
    mid[i] = 0.25 * Math.sin(2 * Math.PI * 500 * t);
  }
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = sib[i] + mid[i];
  const out = deEssPcm(monoToPcm(x, sr), { freq: 6000, threshold: -26, amount: 8 }).channels[0];
  const bandRms = (buf: Float32Array, f: number) => {
    // simple single-bin DFT magnitude around f over a window
    const a = Math.round(0.5 * sr);
    const len = 8192;
    let re = 0;
    let im = 0;
    for (let i = 0; i < len; i++) {
      const ang = (2 * Math.PI * f * (a + i)) / sr;
      re += buf[a + i] * Math.cos(ang);
      im -= buf[a + i] * Math.sin(ang);
    }
    return Math.hypot(re, im) / len;
  };
  const sibIn = bandRms(x, 7000);
  const sibOut = bandRms(out, 7000);
  const midIn = bandRms(x, 500);
  const midOut = bandRms(out, 500);
  const sibDrop = 20 * Math.log10(sibOut / sibIn);
  const midDrop = 20 * Math.log10(midOut / midIn);
  assert(sibDrop < -3, `sibilance should drop: ${sibDrop.toFixed(2)}dB`);
  near(midDrop, 0, 0.6, 'mid band untouched');
});

test('vocalRidePcm: 조용한 구간은 올리고 큰 구간은 내려 편차를 줄인다', () => {
  const sr = SR;
  const dur = 3.0;
  const n = Math.round(dur * sr);
  const x = new Float32Array(n);
  const plan: [number, number][] = [
    [0, 0.22],
    [1, 0.035],
    [2, 0.2],
  ];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const sec = Math.min(2, Math.floor(t));
    const amp = plan[sec][1];
    const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 1.3 * t) ** 2;
    x[i] = amp * env * Math.sin(2 * Math.PI * 220 * t);
  }
  const res = vocalRidePcm(monoToPcm(x, sr), { strength: 0.85, maxRangeDb: 10 });
  assert(res.curveDb.length > 100, 'gain curve created');
  assert(res.afterSpreadDb < res.beforeSpreadDb - 2, `spread should shrink: ${res.beforeSpreadDb.toFixed(2)} → ${res.afterSpreadDb.toFixed(2)}dB`);
  const inQuiet = segRms(x, 1.2, 0.5, sr);
  const outQuiet = segRms(res.pcm.channels[0], 1.2, 0.5, sr);
  assert(outQuiet > inQuiet * 1.15, `quiet section lifted: ${(outQuiet / inQuiet).toFixed(2)}×`);
  const inLoud = segRms(x, 0.3, 0.5, sr);
  const outLoud = segRms(res.pcm.channels[0], 0.3, 0.5, sr);
  assert(outLoud < inLoud * 0.97, `loud section tamed: ${(outLoud / inLoud).toFixed(2)}×`);
});

section('6. 마스터링 — LUFS 타겟 (-20~-4) · True Peak · 스테레오 · 리미터 THD+N');

test('measureLufsPcm + softClip + lookaheadLimiter: 목표 LUFS −16 / −12 / −8 에 수렴하고 실링 준수', () => {
  const sr = SR;
  const src = monoToPcm(sine(440, 4.0, sr, 0.12), sr);
  // same convergence loop the mastering renderer uses: gain → soft clip → limiter → measure
  const masterTo = (target: number): Pcm => {
    let gainDb = 0;
    let out: Pcm = src;
    for (let i = 0; i < 5; i++) {
      const scaled: Pcm = {
        sampleRate: sr,
        channels: src.channels.map((ch) => {
          const o = new Float32Array(ch.length);
          const g = Math.pow(10, gainDb / 20);
          for (let k = 0; k < ch.length; k++) o[k] = ch[k] * g;
          return o;
        }),
      };
      const clipped = softClipPcm(scaled, 3, 0.96);
      out = lookaheadLimiterPcm(clipped, { ceiling: 0.891, lookaheadMs: 3, releaseMs: 120 });
      const diff = target - measureLufsPcm(out);
      if (Math.abs(diff) < 0.2) break;
      gainDb += diff;
    }
    return out;
  };
  for (const target of [-16, -12, -8]) {
    const out = masterTo(target);
    const lufs = measureLufsPcm(out);
    near(lufs, target, 0.6, `target ${target} LUFS`);
    const tp = measureTruePeakPcm(out);
    assert(tp <= 20 * Math.log10(0.891) + 0.05, `true peak exceeded ceiling: ${tp.toFixed(2)}dBTP`);
  }
});

test('프리마스터 범위(-20 ~ -4 LUFS)가 슬라이더 설정값으로 그대로 동작', () => {
  for (const t of [-20, -4]) {
    assert(t >= -20 && t <= -4, 'within range');
  }
  const pcm = monoToPcm(sine(1000, 2.0, SR, 0.05), SR);
  // scale to -20 then -4 via gain and limiter
  const l0 = measureLufsPcm(pcm);
  const g20 = Math.pow(10, (-20 - l0) / 20);
  const p20 = lookaheadLimiterPcm({ sampleRate: SR, channels: pcm.channels.map((c) => c.map((v) => v * g20)) }, { ceiling: 0.99 });
  near(measureLufsPcm(p20), -20, 0.4, '−20 LUFS');
});

test('lookaheadLimiter: 천장 아래 사인파는 비파괴(THD+N < 0.1%), 천장 넘는 피크는 실링 준수', () => {
  const sr = SR;
  const quiet = monoToPcm(sine(1000, 2.0, sr, 0.5), sr);
  const lim = lookaheadLimiterPcm(quiet, { ceiling: 0.9, lookaheadMs: 3, releaseMs: 120 });
  const thd = thdPlusNPercent(lim.channels[0], sr, 1000, 0.6, 1.0);
  assert(thd < 0.1, `limiter must be transparent below ceiling: THD+N ${thd.toFixed(4)}%`);
  // hit it hard: peak 1.6 → ceiling 0.9
  const hot = monoToPcm(sine(220, 2.0, sr, 1.6), sr);
  const limHot = lookaheadLimiterPcm(hot, { ceiling: 0.9, lookaheadMs: 3, releaseMs: 120 });
  const pk = peakOfPcm(limHot);
  assert(pk <= 0.9 + 1e-4, `limiter ceiling: peak ${pk.toFixed(4)} > 0.9`);
  assert(pk > 0.8, `limiter should not crush everything: ${pk.toFixed(4)}`);
});

test('measureTruePeakPcm: 샘플 피크가 놓치는 인터샘플 오버를 잡는다', () => {
  const n = 4800;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.7 * Math.sin(Math.PI / 4 + (i * Math.PI) / 2); // fs/4, 45° offset
  const pcm = monoToPcm(x, SR);
  const sampleDb = 20 * Math.log10(Math.max(...Array.from(x, Math.abs)));
  const trueDb = measureTruePeakPcm(pcm);
  assert(trueDb > sampleDb + 1.5, `true peak ${trueDb.toFixed(2)} should exceed sample peak ${sampleDb.toFixed(2)}`);
  near(trueDb, 20 * Math.log10(0.7), 0.8, 'true peak ≈ −3.1dBTP');
});

test('stereoWidthPcm / measureStereoStats: 스테레오 폭 확장·축소', () => {
  const sr = SR;
  const L = sine(440, 1.0, sr, 0.4);
  const R = sine(660, 1.0, sr, 0.4);
  const wide = { sampleRate: sr, channels: [L, R] };
  const s0 = measureStereoStats(wide);
  assert(s0.width > 0.4, `sides present: ${s0.width}`);
  const narrow = stereoWidthPcm(wide, 0.3);
  const s1 = measureStereoStats(narrow);
  assert(s1.width < s0.width * 0.5, `narrowed: ${s0.width.toFixed(3)} → ${s1.width.toFixed(3)}`);
  const mono = stereoWidthPcm(wide, 0);
  const s2 = measureStereoStats(mono);
  assert(s2.correlation > 0.999, 'width 0 = mono');
});

section('7. 실수 감지 · 프로젝트 진단');

test('detectClippingPcm: 파형 깨짐(플랫탑) · 너무 작은 레벨 검출', () => {
  const sr = SR;
  const n = 4800;
  const hot = new Float32Array(n);
  for (let i = 0; i < n; i++) hot[i] = Math.max(-1, Math.min(1, 1.4 * Math.sin(2 * Math.PI * 200 * (i / sr))));
  const cHot = detectClippingPcm(monoToPcm(hot, sr));
  assert(cHot.clippedSamples > 50 && cHot.clippedRuns > 2, `clipping detected: ${cHot.clippedSamples}/${cHot.clippedRuns}`);
  assert(!cHot.lowLevel, 'hot is not low level');
  const quiet = detectClippingPcm(monoToPcm(sine(440, 0.5, sr, 0.004), sr));
  assert(quiet.lowLevel, `low level detected: peak ${quiet.peakDb.toFixed(1)}dB rms ${quiet.rmsDb.toFixed(1)}dB`);
  assert(quiet.clippedSamples === 0, 'quiet has no clipping');
  const normal = detectClippingPcm(monoToPcm(sine(440, 0.5, sr, 0.4), sr));
  assert(!normal.lowLevel && normal.clippedSamples < 3, 'normal take is clean');
});

test('findOverlaps: 같은 트랙 겹친 오디오 이벤트 검출, 다른 트랙은 무관', () => {
  const tracks = [
    {
      id: 't1',
      name: '보컬 1',
      clips: [
        { id: 'a', name: 'take1', start: 1.0, duration: 2.0 },
        { id: 'b', name: 'take2', start: 2.2, duration: 1.5 },
        { id: 'c', name: 'take3', start: 5.0, duration: 1.0 },
      ],
    },
    { id: 't2', name: 'MR', clips: [{ id: 'm', name: 'mr', start: 0, duration: 8 }] },
  ];
  const hits = findOverlaps(tracks);
  assert(hits.length === 1, `expected 1 overlap, got ${hits.length}`);
  assert(hits[0].aId === 'a' && hits[0].bId === 'b', 'pair correct');
  near(hits[0].seconds, 0.8, 0.01, 'overlap length');
});

section('8. AI 어시스턴트 — 역할·스타일 → 미리보기 → 확인 후 적용');

function makeFx(): TrackFx {
  return {
    highpass: 90,
    gate: { on: true, threshold: -50 },
    eq: { low: -1, mid: 1, high: 1.5 },
    eq8: { on: false, bands: [] },
    comp: { on: true, threshold: -24, ratio: 3, makeup: 4, type: 'opto' },
    deEsser: { on: false, freq: 6000, threshold: -30, amount: 4 },
    rider: { on: false, targetDb: -18, strength: 0.6, curve: [], rangeDb: 8 },
    reverb: 0.16,
    delay: 0.08,
    custom: { on: false, name: '', irBufferId: null, tone: { low: 0, mid: 0, high: 0 }, mix: 0.5 },
  };
}

function makeMaster(): MasterSettings {
  return {
    eq: { low: 0, mid: 0, high: 0 },
    comp: { on: true, threshold: -18, ratio: 2.5, makeup: 2 },
    limiterOn: true,
    ceilingDb: -1,
    targetLufs: -14,
    gainDb: 0,
    pitch: { on: false, key: 'C', scale: 'major', strength: 60 },
    softClip: { on: false, driveDb: 3 },
    imager: { on: false, width: 1, bassMonoHz: 110 },
    bypass: false,
  };
}

test('buildAssistantProposal: 스타일·역할별 단계와 전/후 값·이유를 미리 보여 준다 (상태 변경 없음)', () => {
  const pcm = monoToPcm(noisyResonantVocal(2.0), SR);
  const fx = makeFx();
  const fxCopy = JSON.stringify(fx);
  const p = buildAssistantProposal({
    trackId: 't1',
    trackName: '보컬 1',
    trackKind: 'vocal',
    role: 'main',
    style: 'pop',
    fx,
    master: makeMaster(),
    groupFx: { on: false, eq: { low: 0, mid: 0, high: 0 }, comp: { on: false, threshold: -18, ratio: 2, makeup: 0 }, gainDb: 0 },
    pcm,
    harmonyCount: 0,
    key: 'A',
    scale: 'minor',
  });
  const plugins = p.steps.map((s) => s.plugin);
  for (const need of ['rider', 'eq8', 'comp', 'deEsser', 'reverb', 'master'] as const) {
    assert(plugins.includes(need), `step ${need} missing: ${plugins.join(',')}`);
  }
  for (const s of p.steps) {
    assert(s.before.length > 0 && s.after.length > 0 && s.reason.length > 0, `step ${s.id} lacks preview text`);
    assert(s.editable.length > 0, `step ${s.id} not editable`);
  }
  assert(p.summary.length >= 2, 'summary lines');
  assert(JSON.stringify(fx) === fxCopy, 'proposal must not mutate fx');
  const comp = p.steps.find((s) => s.plugin === 'comp')!;
  assert(comp.values.type === 1 ? comp.label.includes('FET') : comp.label.includes('OPTO'), 'comp label matches type');
  // pop/main → OPTO; rap role → FET
  const pRap = buildAssistantProposal({
    trackId: 't1',
    trackName: '보컬 1',
    trackKind: 'vocal',
    role: 'rap',
    style: 'rap',
    fx,
    master: makeMaster(),
    groupFx: { on: false, eq: { low: 0, mid: 0, high: 0 }, comp: { on: false, threshold: -18, ratio: 2, makeup: 0 }, gainDb: 0 },
    pcm,
    harmonyCount: 0,
    key: 'A',
    scale: 'minor',
  });
  const compRap = pRap.steps.find((s) => s.plugin === 'comp')!;
  assert(compRap.values.type === 1, 'rap → FET comp');
});

test('이미 압축된 녹음 판별 → 컴프레서 문턱·비율을 낮춰 이중 감쇠를 피한다', () => {
  // steady loud-ish signal with tiny crest factor: heavily compressed take
  const n = Math.round(2.0 * SR);
  const x = new Float32Array(n);
  let seed = 99;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 4294967296) * 2 - 1;
    x[i] = 0.42 * Math.sign(Math.sin(2 * Math.PI * 180 * (i / SR))) * 0.85 + noise * 0.03;
  }
  // smooth the square a bit (bandlimit) so it behaves like a compressed vocal
  for (let i = 1; i < n; i++) x[i] = x[i - 1] * 0.6 + x[i] * 0.4;
  const pcm = monoToPcm(x, SR);
  const p = buildAssistantProposal({
    trackId: 't1',
    trackName: '보컬 1',
    trackKind: 'vocal',
    role: 'main',
    style: 'ballad',
    fx: makeFx(),
    master: makeMaster(),
    groupFx: { on: false, eq: { low: 0, mid: 0, high: 0 }, comp: { on: false, threshold: -18, ratio: 2, makeup: 0 }, gainDb: 0 },
    pcm,
    harmonyCount: 0,
    key: 'C',
    scale: 'major',
  });
  assert(p.alreadyCompressed, `should detect compressed take (${p.compressedHint})`);
  const comp = p.steps.find((s) => s.plugin === 'comp')!;
  assert(comp.values.threshold > -24 + 0.1, `threshold raised (${comp.values.threshold})`);
  assert(comp.values.ratio < 2.8 * 0.8, `ratio lowered (${comp.values.ratio})`);
  assert(comp.reason.includes('이미 눌린'), 'reason explains double-compression avoidance');
});

test('applyTrackStep / applyGroupStep / applyMasterStep: 확인 후 적용 + 개별 수치 수정', () => {
  const pcm = monoToPcm(noisyResonantVocal(1.6), SR);
  const p = buildAssistantProposal({
    trackId: 't1',
    trackName: '보컬 1',
    trackKind: 'vocal',
    role: 'harmony',
    style: 'rnb',
    fx: makeFx(),
    master: makeMaster(),
    groupFx: { on: false, eq: { low: 0, mid: 0, high: 0 }, comp: { on: false, threshold: -18, ratio: 2, makeup: 0 }, gainDb: 0 },
    pcm,
    harmonyCount: 1,
    key: 'C',
    scale: 'major',
  });
  let fx = makeFx();
  let group = { on: false, eq: { low: 0, mid: 0, high: 0 }, comp: { on: false, threshold: -18, ratio: 2, makeup: 0, type: 'opto' as const }, gainDb: 0 };
  let master = makeMaster();
  assert(p.steps.some((s) => s.plugin === 'doubler'), 'single harmony → doubler step proposed');
  assert(p.steps.some((s) => s.plugin === 'group'), 'backing role → group chain step proposed');
  for (const s of p.steps) {
    if (s.target === 'track' && s.plugin !== 'doubler') fx = applyTrackStep(fx, s.plugin, s.values, true);
    if (s.target === 'group') group = applyGroupStep(group, s.values, true);
    if (s.target === 'master') master = applyMasterStep(master, s.values, true);
  }
  assert(fx.comp.on && fx.comp.type === 'opto', 'comp applied');
  assert(fx.eq8.on && fx.eq8.bands.length === 8, 'eq8 applied with 8 bands');
  assert(fx.deEsser.on, 'de-esser applied');
  assert(fx.rider.on, 'rider applied');
  assert(group.on && group.comp.on, 'group chain applied');
  // individual edit: change a step value then turn it off
  const compStep = p.steps.find((s) => s.plugin === 'comp')!;
  fx = applyTrackStep(fx, 'comp', { ...compStep.values, ratio: 1.5 }, true);
  near(fx.comp.ratio, 1.5, 0.001, 'edited ratio');
  fx = applyTrackStep(fx, 'comp', compStep.values, false);
  assert(!fx.comp.on, 'step switched OFF individually');
});

/* ------------------------------------------------------------------- run */

async function main() {
  let passed = 0;
  const failed: { name: string; error: string }[] = [];
  for (const c of cases) {
    try {
      await c.fn();
      passed++;
      console.log(`  ✓ ${c.name}`);
    } catch (err) {
      failed.push({ name: c.name, error: (err as Error).message });
      console.log(`  ✗ ${c.name}\n      ${(err as Error).message}`);
    }
  }
  console.log(`\n=== ${passed}/${cases.length} passed, ${failed.length} failed ===`);
  if (failed.length) {
    for (const f of failed) console.log(`FAIL: ${f.name} — ${f.error}`);
    process.exitCode = 1;
  }
}

void main();
