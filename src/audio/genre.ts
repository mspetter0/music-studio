/**
 * Genre presets and reference-track matching for the mixing/mastering column.
 *
 * - `GENRES` holds a complete mix/master target per genre (EQ, compressor, limiter, LUFS,
 *   pitch strength, vocal FX) plus its characteristic reference profile.
 * - A real audio reference (uploaded file or generated sample) is measured with the same
 *   FFT / BS.1770 code the mastering chain uses (`spectrumStats`, `measureLufs`,
 *   `measureLevels`), then compared band-by-band to the current mix.
 * - A text reference ("폴킴 - 너를 만나", "빌 에반스 재즈") is turned into a reference
 *   profile from the genre character plus keyword rules, then matched the same way.
 */
import { measureLevels, measureLufs, spectrumStats } from './analysis';
import { measureStereoStats, pcmFromAudioBuffer } from './dsp';
import type { GenreKey, GenrePreset, GenreTarget, RefStats } from '../types';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const round1 = (v: number) => Math.round(v * 10) / 10;
export const fmtDb = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;

/* --------------------------------------------------------------- presets */

const BALLAD: GenrePreset = {
  key: 'ballad',
  label: '발라드',
  en: 'BALLAD',
  hint: '피아노·스트링 중심 · 보컬 전면 · 부드러운 고역',
  target: {
    eq: { low: 1.0, mid: 0.6, high: 1.2 },
    comp: { on: true, threshold: -20, ratio: 2, makeup: 2 },
    limiterOn: true,
    ceilingDb: -1,
    targetLufs: -14,
    gainDb: 3.5,
    pitchStrength: 70,
    vocalEq: { low: -1.5, mid: 1.8, high: 1.6 },
    vocalComp: { on: true, threshold: -26, ratio: 3, makeup: 4 },
    vocalReverb: 0.22,
    vocalDelay: 0.1,
    vocalHighpass: 95,
    vocalGate: -52,
    vocalVolume: 0.95,
    mrVolume: 0.8,
  },
  reference: { lufs: -13.5, crestDb: 13.0, low: 0.28, mid: 0.48, high: 0.24 },
  keywords: ['발라드', 'ballad', '슬로우', '감성', '발라드곡'],
};

const HIPHOP: GenrePreset = {
  key: 'hiphop',
  label: '랩 / 힙합',
  en: 'RAP · HIPHOP',
  hint: '808·킥 강조 · 단단한 리미터 · 낮은 음정 보정',
  target: {
    eq: { low: 3.0, mid: -1.2, high: 0.8 },
    comp: { on: true, threshold: -24, ratio: 3.2, makeup: 2 },
    limiterOn: true,
    ceilingDb: -0.8,
    targetLufs: -11.5,
    gainDb: 6,
    pitchStrength: 30,
    vocalEq: { low: -2.5, mid: 2.2, high: 1.0 },
    vocalComp: { on: true, threshold: -30, ratio: 4, makeup: 5 },
    vocalReverb: 0.08,
    vocalDelay: 0.06,
    vocalHighpass: 110,
    vocalGate: -48,
    vocalVolume: 1,
    mrVolume: 0.78,
  },
  reference: { lufs: -10.5, crestDb: 9.5, low: 0.4, mid: 0.38, high: 0.22 },
  keywords: ['랩', '힙합', 'hiphop', 'hip-hop', 'rap', '래퍼', '붐뱁', '트랩', 'trap', '빈지노', '지코'],
};

const JAZZ: GenrePreset = {
  key: 'jazz',
  label: '재즈',
  en: 'JAZZ',
  hint: '따뜻한 중역 · 넓은 다이내믹 · 자연스러운 룸',
  target: {
    eq: { low: 0.4, mid: 0.2, high: 0.6 },
    comp: { on: true, threshold: -14, ratio: 1.6, makeup: 1 },
    limiterOn: true,
    ceilingDb: -1.2,
    targetLufs: -16,
    gainDb: 1.5,
    pitchStrength: 45,
    vocalEq: { low: -0.5, mid: 0.8, high: 0.4 },
    vocalComp: { on: true, threshold: -20, ratio: 2.2, makeup: 2.5 },
    vocalReverb: 0.3,
    vocalDelay: 0.12,
    vocalHighpass: 80,
    vocalGate: -56,
    vocalVolume: 0.9,
    mrVolume: 0.86,
  },
  reference: { lufs: -16, crestDb: 15.0, low: 0.3, mid: 0.44, high: 0.26 },
  keywords: ['재즈', 'jazz', '빌 에반스', '스윙', '보사노바', '빅밴드', '트리오'],
};

const RNB: GenrePreset = {
  key: 'rnb',
  label: 'R&B / 소울',
  en: 'R&B · SOUL',
  hint: '두툼한 저역 · 실키한 고역 · 넓은 공간감',
  target: {
    eq: { low: 1.8, mid: -0.4, high: 1.6 },
    comp: { on: true, threshold: -22, ratio: 2.6, makeup: 2 },
    limiterOn: true,
    ceilingDb: -1,
    targetLufs: -13,
    gainDb: 4.5,
    pitchStrength: 65,
    vocalEq: { low: -1, mid: 1.2, high: 2 },
    vocalComp: { on: true, threshold: -27, ratio: 3.2, makeup: 3.5 },
    vocalReverb: 0.26,
    vocalDelay: 0.18,
    vocalHighpass: 90,
    vocalGate: -50,
    vocalVolume: 0.98,
    mrVolume: 0.8,
  },
  reference: { lufs: -13, crestDb: 11.0, low: 0.34, mid: 0.4, high: 0.26 },
  keywords: ['r&b', '알앤비', '소울', 'soul', 'rnb', '네오소울', 'neo soul'],
};

const INDIE: GenrePreset = {
  key: 'indie',
  label: '인디 / 팝',
  en: 'INDIE · POP',
  hint: '밝고 공기감 있는 고역 · 또렷한 보컬',
  target: {
    eq: { low: 0, mid: 1.0, high: 2.2 },
    comp: { on: true, threshold: -18, ratio: 2.4, makeup: 2 },
    limiterOn: true,
    ceilingDb: -1,
    targetLufs: -12.5,
    gainDb: 4,
    pitchStrength: 75,
    vocalEq: { low: -1.8, mid: 1.6, high: 2.2 },
    vocalComp: { on: true, threshold: -25, ratio: 3, makeup: 3.5 },
    vocalReverb: 0.18,
    vocalDelay: 0.09,
    vocalHighpass: 100,
    vocalGate: -52,
    vocalVolume: 0.94,
    mrVolume: 0.82,
  },
  reference: { lufs: -12.5, crestDb: 10.5, low: 0.26, mid: 0.46, high: 0.28 },
  keywords: ['인디', 'indie', '팝', 'pop', '어쿠스틱', '포크', 'folk'],
};

const ROCK: GenrePreset = {
  key: 'rock',
  label: '록',
  en: 'ROCK',
  hint: '단단한 중저역 · 파워 보컬 · 타이트한 리미터',
  target: {
    eq: { low: 1.6, mid: 0.8, high: 1.4 },
    comp: { on: true, threshold: -20, ratio: 2.8, makeup: 2.5 },
    limiterOn: true,
    ceilingDb: -1,
    targetLufs: -12,
    gainDb: 5,
    pitchStrength: 50,
    vocalEq: { low: -2, mid: 2.4, high: 1.2 },
    vocalComp: { on: true, threshold: -28, ratio: 3.6, makeup: 4 },
    vocalReverb: 0.14,
    vocalDelay: 0.07,
    vocalHighpass: 105,
    vocalGate: -48,
    vocalVolume: 1,
    mrVolume: 0.85,
  },
  reference: { lufs: -12, crestDb: 10.0, low: 0.31, mid: 0.45, high: 0.24 },
  keywords: ['록', '락', 'rock', '밴드', 'punk', '메탈', '기타'],
};

export const GENRES: GenrePreset[] = [BALLAD, HIPHOP, JAZZ, RNB, INDIE, ROCK];

export function genrePreset(key: GenreKey): GenrePreset {
  return GENRES.find((g) => g.key === key) ?? BALLAD;
}

export function inferGenre(text: string): GenreKey {
  const s = text.toLowerCase();
  for (const g of GENRES) if (g.keywords.some((k) => s.includes(k.toLowerCase()))) return g.key;
  return 'ballad';
}

function cloneTarget(t: GenreTarget): GenreTarget {
  return {
    ...t,
    eq: { ...t.eq },
    comp: { ...t.comp },
    vocalEq: { ...t.vocalEq },
    vocalComp: { ...t.vocalComp },
  };
}

/* ------------------------------------------------------------ measurements */

/** Band balance (energy shares), BS.1770 loudness, crest factor and stereo width of a buffer. */
export function analyzeReference(buffer: AudioBuffer): RefStats {
  const spec = spectrumStats(buffer);
  const lufs = measureLufs(buffer);
  const levels = measureLevels(buffer);
  const st = measureStereoStats(pcmFromAudioBuffer(buffer));
  return {
    lowShare: spec.low,
    midShare: spec.mid,
    highShare: spec.high,
    lufs,
    crestDb: clamp(levels.peakDb - lufs, 0, 30),
    centroidHz: spec.centroidHz,
    tiltDb: spec.tiltDb,
    duration: buffer.duration,
    stereoWidth: Math.round(st.width * 100) / 100,
    stereoCorr: Math.round(st.correlation * 100) / 100,
  };
}

/* --------------------------------------------------------- text references */

interface KeywordRule {
  keys: string[];
  tag: string;
  low?: number; // master EQ delta dB
  mid?: number;
  high?: number;
  reverb?: number;
  delay?: number;
  lufs?: number; // reference loudness delta
  crest?: number; // reference crest delta
  pitch?: number; // pitch correction delta
  comp?: number; // compressor ratio delta
}

const KEYWORD_RULES: KeywordRule[] = [
  { keys: ['감성', '새벽', '슬픔', '눈물', '애절', 'emotional', '서정'], tag: '감성', low: 0.3, mid: 0.5, high: -0.2, reverb: 0.05, lufs: -0.4, pitch: 6 },
  { keys: ['어쿠스틱', 'acoustic', '통기타', '기타', '포크', 'folk'], tag: '어쿠스틱', mid: 0.6, high: -0.3, reverb: 0.02, crest: 1.2, comp: -0.4 },
  { keys: ['트랩', 'trap', '808'], tag: '트랩', low: 1.6, mid: -0.4, lufs: 0.6, crest: -1.2, comp: 0.6 },
  { keys: ['붐뱁', 'boom bap', '붐뱅'], tag: '붐뱁', low: 0.9, mid: 0.4, high: -0.6, crest: 0.8 },
  { keys: ['빈티지', 'vintage', '레트로', 'retro', '로파이', 'lo-fi', 'lofi'], tag: '로파이', high: -1.6, low: 0.5, lufs: -1, reverb: 0.03, pitch: -5 },
  { keys: ['파워보컬', '고음', 'power', '폭발', '아드립', 'ad-lib'], tag: '파워보컬', mid: 1, pitch: 8, comp: 0.4, reverb: -0.02 },
  { keys: ['공간감', 'spacious', 'ambient', '잔향', '리버브', 'reverb'], tag: '공간감', high: 0.4, reverb: 0.12, delay: 0.06 },
  { keys: ['드라이', 'dry', '타이트', 'tight'], tag: '드라이', reverb: -0.09, delay: -0.04 },
  { keys: ['따뜻', 'warm', '아날로그', 'analog'], tag: '따뜻함', low: 0.8, mid: 0.3, high: -0.7 },
  { keys: ['청량', '밝은', 'bright', '시티팝', 'city pop'], tag: '청량함', high: 1.4, mid: -0.2, reverb: 0.03 },
  { keys: ['클럽', '댄스', 'dance', 'edm', '일렉', 'electronics'], tag: '댄스', low: 1.2, high: 0.9, lufs: 0.8, crest: -1.5, comp: 0.5 },
  { keys: ['발라드', 'ballad'], tag: '발라드 무드', mid: 0.4, reverb: 0.04, lufs: -0.2 },
];

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export interface TextProfile {
  target: GenreTarget;
  ref: RefStats;
  keywords: string[];
  notes: string[];
}

/** Turn a free-text reference ("폴킴 - 너를 만나") into a reference profile. */
export function buildTextProfile(genre: GenreKey, text: string): TextProfile {
  const def = genrePreset(genre);
  const target = cloneTarget(def.target);
  const ref: RefStats = {
    lowShare: def.reference.low,
    midShare: def.reference.mid,
    highShare: def.reference.high,
    lufs: def.reference.lufs,
    crestDb: def.reference.crestDb,
    centroidHz: 0,
    tiltDb: 10 * Math.log10(def.reference.high / def.reference.low),
    duration: 0,
  };
  const lower = text.toLowerCase();
  const hits: string[] = [];
  // the genre word itself counts as a keyword hit (e.g. "빌 에반스 재즈")
  if (def.keywords.some((k) => lower.includes(k.toLowerCase()))) hits.push(`${def.label} 무드`);
  for (const rule of KEYWORD_RULES) {
    if (!rule.keys.some((k) => lower.includes(k.toLowerCase()))) continue;
    if (!hits.includes(rule.tag)) hits.push(rule.tag);
    target.eq.low += rule.low ?? 0;
    target.eq.mid += rule.mid ?? 0;
    target.eq.high += rule.high ?? 0;
    target.vocalReverb += rule.reverb ?? 0;
    target.vocalDelay += rule.delay ?? 0;
    target.pitchStrength += rule.pitch ?? 0;
    target.comp.ratio += rule.comp ?? 0;
    ref.lufs += rule.lufs ?? 0;
    ref.crestDb += rule.crest ?? 0;
    // band deltas are dB, so scale the energy share
    ref.lowShare *= Math.pow(10, (rule.low ?? 0) / 10);
    ref.midShare *= Math.pow(10, (rule.mid ?? 0) / 10);
    ref.highShare *= Math.pow(10, (rule.high ?? 0) / 10);
  }
  // small deterministic jitter so different song titles give a slightly different curve
  const jitter = (hashString(text) % 1000) / 1000 - 0.5;
  target.eq.low += jitter * 0.5;
  target.eq.mid -= jitter * 0.3;
  target.eq.high += jitter * 0.7;
  ref.crestDb += jitter * 0.6;
  ref.lufs += jitter * 0.3;

  const sum = ref.lowShare + ref.midShare + ref.highShare;
  ref.lowShare /= sum;
  ref.midShare /= sum;
  ref.highShare /= sum;
  ref.tiltDb = 10 * Math.log10(Math.max(ref.highShare, 1e-6) / Math.max(ref.lowShare, 1e-6));

  target.eq = { low: round1(clamp(target.eq.low, -10, 10)), mid: round1(clamp(target.eq.mid, -10, 10)), high: round1(clamp(target.eq.high, -10, 10)) };
  target.vocalReverb = clamp(round1(target.vocalReverb), 0.04, 0.45);
  target.vocalDelay = clamp(round1(target.vocalDelay), 0.02, 0.4);
  target.comp.ratio = round1(clamp(target.comp.ratio, 1.2, 6));
  target.pitchStrength = Math.round(clamp(target.pitchStrength, 20, 95));
  ref.lufs = round1(clamp(ref.lufs, -18, -9));
  ref.crestDb = round1(clamp(ref.crestDb, 6, 20));
  target.targetLufs = ref.lufs;

  const notes = [
    hits.length ? `키워드 반영: ${hits.join(' · ')}` : '키워드 없음 · 장르 기본 성향으로 계산',
    `해석된 레퍼런스: ${ref.lufs.toFixed(1)} LUFS · 크레스트 ${ref.crestDb.toFixed(1)}dB · 저/중/고 ${Math.round(ref.lowShare * 100)}/${Math.round(ref.midShare * 100)}/${Math.round(ref.highShare * 100)}%`,
  ];
  return { target, ref, keywords: hits, notes };
}

/* ------------------------------------------------------------ the matching */

export interface MatchResult {
  target: GenreTarget;
  lowDb: number;
  midDb: number;
  highDb: number;
  gainDb: number;
  crestDb: number;
  notes: string[];
}

/**
 * Compare the measured reference with the measured current mix and build the mastering
 * settings that move the mix toward it. The genre preset supplies the musical character
 * (45%) and the reference/▫mix band difference supplies the rest.
 */
export function matchReference(base: GenreTarget, ref: RefStats, mine: RefStats): MatchResult {
  // The reference is compared by band *share*, but hair-thin high-band shares are scaled
  // down so the resulting shelf stays musical instead of slamming into the clamp.
  const bandDb = (r: number, m: number, weight: number, limit: number) =>
    round1(clamp(10 * Math.log10(Math.max(r, 1e-4) / Math.max(m, 1e-4)) * weight, -limit, limit));
  const lowDb = bandDb(ref.lowShare, mine.lowShare, 0.55, 5);
  const midDb = bandDb(ref.midShare, mine.midShare, 0.55, 4);
  const highDb = bandDb(ref.highShare, mine.highShare, 0.3, 4);

  const target = cloneTarget(base);
  target.eq = {
    low: round1(clamp(base.eq.low * 0.45 + lowDb, -10, 10)),
    mid: round1(clamp(base.eq.mid * 0.45 + midDb, -10, 10)),
    high: round1(clamp(base.eq.high * 0.45 + highDb, -10, 10)),
  };
  // density: a denser reference (lower crest) asks for more compression
  const density = round1(clamp(mine.crestDb - ref.crestDb, -8, 8));
  target.comp = {
    on: true,
    threshold: Math.round(clamp(base.comp.threshold + density * 0.9, -36, -6)),
    ratio: round1(clamp(base.comp.ratio - density * 0.1, 1.2, 6)),
    makeup: base.comp.makeup,
  };
  target.limiterOn = true;
  target.ceilingDb = base.ceilingDb;
  target.targetLufs = round1(clamp(ref.lufs, -18, -9));
  const gainDb = round1(clamp(target.targetLufs - mine.lufs, -18, 18));
  target.gainDb = gainDb;
  // space: brighter / more reverberant reference → slightly larger vocal space
  target.vocalReverb = round1(clamp(base.vocalReverb + density * 0.004 + (ref.highShare - mine.highShare) * 0.5, 0.04, 0.44));
  target.vocalDelay = round1(clamp(base.vocalDelay + density * 0.002 + (ref.midShare - mine.midShare) * 0.08, 0.02, 0.4));
  target.pitchStrength = Math.round(clamp(base.pitchStrength, 20, 95));

  // stereo width: side/mid energy of the reference matched with the imager (width ×0.8–1.3)
  const refW = ref.stereoWidth ?? mine.stereoWidth ?? 0;
  const mineW = mine.stereoWidth ?? 0;
  const widthDelta = refW - mineW;
  target.imagerWidth = round1(clamp(1 + widthDelta * 1.8, 0.8, 1.3) * 100) / 100;
  // loud targets (denser masters) engage the premaster soft clipper
  target.softClip = target.targetLufs > -13.5;

  const notes = [
    `레퍼런스 밸런스: 저역 ${fmtDb(lowDb)}dB · 중역 ${fmtDb(midDb)}dB · 고역 ${fmtDb(highDb)}dB 보정`,
    `다이내믹스: 크레스트 ${ref.crestDb.toFixed(1)}dB (내 믹스 ${mine.crestDb.toFixed(1)}dB) → 컴프 ${target.comp.threshold}dB / ${target.comp.ratio}:1`,
    `라우드니스: ${mine.lufs.toFixed(1)} → ${target.targetLufs.toFixed(1)} LUFS · 게인 ${fmtDb(gainDb)}dB · 실링 ${target.ceilingDb.toFixed(1)}dBFS`,
    `스테레오 폭: 레퍼런스 ${refW.toFixed(2)} (L/R 상관 ${(ref.stereoCorr ?? 0).toFixed(2)}) · 내 믹스 ${mineW.toFixed(2)} → 이미저 ×${(target.imagerWidth ?? 1).toFixed(2)}${target.softClip ? ' · 소프트 클리퍼 ON' : ''}`,
    `보컬: EQ 저 ${fmtDb(target.vocalEq.low)} / 중 ${fmtDb(target.vocalEq.mid)} / 고 ${fmtDb(target.vocalEq.high)}dB · 리버브 ${Math.round(target.vocalReverb * 100)}% · 딜레이 ${Math.round(target.vocalDelay * 100)}% · 음정 ${target.pitchStrength}%`,
  ];
  return { target, lowDb, midDb, highDb, gainDb, crestDb: ref.crestDb, notes };
}

/* --------------------------------------------- generated sample reference */

function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A short synthetic "reference track" for the selected genre so the file-matching path can be
 * tried without an upload. Band weights follow the genre's reference profile; a soft limiter
 * loop then pushes peak-to-loudness toward the genre crest factor.
 */
export function renderReferenceTrack(genre: GenreKey, opts: { sampleRate?: number; bpm?: number } = {}): AudioBuffer {
  const def = genrePreset(genre);
  const sr = opts.sampleRate ?? 48000;
  const bpm = opts.bpm ?? (genre === 'hiphop' ? 88 : genre === 'jazz' ? 108 : 96);
  const beat = 60 / bpm;
  const bars = 8;
  const seconds = beat * 4 * bars + 1;
  const len = Math.ceil(seconds * sr);
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  const rnd = mulberry32(hashString(genre) * 7 + 13);
  const scale = (share: number) => Math.pow(share / 0.33, 0.55);
  const lowG = scale(def.reference.low);
  const midG = scale(def.reference.mid);
  const highG = scale(def.reference.high);
  const rootPc = 0;

  const tone = (t0: number, dur: number, freq: number, amp: number, opts2: { decay?: number; attack?: number; pan?: number; harmonics?: number[] } = {}) => {
    const start = Math.floor(t0 * sr);
    const total = Math.floor(dur * sr);
    const attack = opts2.attack ?? 0.006;
    const decay = opts2.decay ?? 0;
    const pan = opts2.pan ?? 0;
    const harm = opts2.harmonics ?? [1, 0.4, 0.18, 0.08];
    const lg = Math.cos(((pan + 1) * Math.PI) / 4);
    const rg = Math.sin(((pan + 1) * Math.PI) / 4);
    for (let i = 0; i < total; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= len) continue;
      const t = i / sr;
      let env = Math.min(1, t / attack);
      env *= Math.max(0, Math.min(1, (dur - t) / Math.min(0.25, dur * 0.4)));
      if (decay > 0) env *= Math.exp(-t / decay);
      let s = 0;
      for (let h = 0; h < harm.length; h++) {
        const f = freq * (h + 1);
        if (f > sr * 0.45) break;
        s += harm[h] * Math.sin(2 * Math.PI * f * t + h * 0.4);
      }
      const v = s * amp * env * 0.3;
      L[idx] += v * lg;
      R[idx] += v * rg;
    }
  };
  const noise = (t0: number, dur: number, amp: number, decay: number, black = 0.6) => {
    const start = Math.floor(t0 * sr);
    const total = Math.floor(dur * sr);
    let prev = 0;
    for (let i = 0; i < total; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= len) continue;
      const t = i / sr;
      const env = Math.exp(-t / decay) * Math.min(1, t / 0.002);
      const n = rnd() * 2 - 1;
      const hp = n - prev * black;
      prev = n;
      const v = hp * amp * env;
      L[idx] += v * 0.95;
      R[idx] += v;
    }
  };

  for (let b = 0; b < bars; b++) {
    const t0 = b * beat * 4;
    const root = 45 + rootPc + [0, 8, 3, 10][b % 4];
    // kick + bass (low band)
    for (const bt of [0, 2, 2.5]) {
      const start = Math.floor((t0 + bt * beat) * sr);
      for (let i = 0; i < Math.floor(0.4 * sr); i++) {
        const idx = start + i;
        if (idx < 0 || idx >= len) continue;
        const t = i / sr;
        const f = 112 * Math.exp(-t * 26) + 44;
        const env = Math.exp(-t * 8) * Math.min(1, t / 0.004);
        const v = Math.sin(2 * Math.PI * f * t) * 0.3 * lowG * env;
        L[idx] += v;
        R[idx] += v;
      }
    }
    for (const bt of [0, 1.5, 2, 3.5]) {
      tone(t0 + bt * beat, beat * 0.46, 55 * Math.pow(2, ((root - 45) % 12) / 12), 0.22 * lowG, { decay: 0.32, harmonics: [1, 0.28, 0.08] });
    }
    // chord pad + arpeggio (mid band)
    [0, 3, 7, 12].forEach((semi, i) => {
      tone(t0, beat * 3.95, 220 * Math.pow(2, (root - 45 + semi) / 12), 0.17 * midG, {
        attack: 0.12,
        pan: (i - 1.5) / 4,
        harmonics: [1, 0.35, 0.15, 0.06],
      });
    });
    for (let s = 0; s < 8; s++) {
      tone(t0 + s * (beat / 2), beat * 0.4, 440 * Math.pow(2, (root - 45 + [0, 3, 7, 12][s % 4]) / 12), 0.1 * midG, {
        decay: 0.22,
        pan: s % 2 ? -0.25 : 0.25,
      });
    }
    // hats + air (high band)
    for (let s = 0; s < 8; s++) noise(t0 + s * (beat / 2), 0.06, 0.17 * highG, s % 2 ? 0.02 : 0.035, 0.9);
    noise(t0, beat * 3.9, 0.022 * highG, 1.4, 0.2);
  }

  const buffer = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: sr });
  const chL = buffer.getChannelData(0);
  const chR = buffer.getChannelData(1);
  const peak = 0.891;
  // start from a sensible peak level so the limiter loop only shapes dynamics
  let rawPeak = 0;
  for (let i = 0; i < len; i++) rawPeak = Math.max(rawPeak, Math.abs(L[i]), Math.abs(R[i]));
  if (rawPeak > 0) {
    const norm = peak / rawPeak;
    for (let i = 0; i < len; i++) {
      L[i] *= norm;
      R[i] *= norm;
    }
  }
  // soft limiter loop: push peak-to-loudness toward the genre's crest factor
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < len; i++) {
      chL[i] = L[i];
      chR[i] = R[i];
    }
    const lufs = measureLufs(buffer);
    const crest = 20 * Math.log10(peak) - lufs;
    const diff = crest - def.reference.crestDb;
    if (Math.abs(diff) < 0.4) break;
    const g = Math.pow(10, diff / 20);
    for (let i = 0; i < len; i++) {
      chL[i] = peak * Math.tanh((L[i] * g) / peak);
      chR[i] = peak * Math.tanh((R[i] * g) / peak);
    }
    for (let i = 0; i < len; i++) {
      L[i] = chL[i] > 1 ? 1 : chL[i] < -1 ? -1 : chL[i];
      R[i] = chR[i] > 1 ? 1 : chR[i] < -1 ? -1 : chR[i];
    }
  }
  for (let i = 0; i < len; i++) {
    chL[i] = Math.max(-1, Math.min(1, L[i]));
    chR[i] = Math.max(-1, Math.min(1, R[i]));
  }
  return buffer;
}
