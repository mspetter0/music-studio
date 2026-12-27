/**
 * Melodyne-style tune analysis: turns a vocal take into syllable blobs (start / end /
 * average pitch / pitch contour) that the graphic pitch editor draws and edits.
 *
 * The analysis is deterministic per audio buffer, so its result is cached and the editor
 * only has to clone it before the user starts dragging blobs.
 */
import { detectPitchFrames } from './analysis';
import { NOTE_NAMES } from './analysis';
import type { ScaleName, TuneNote, TunePoint } from '../types';

/** Blob palette (Melodyne-ish pastel fills); the editor maps `note.color % length`. */
export const BLOB_PALETTE = [
  { fill: '#f7b267', edge: '#c2741f', ink: '#4a2a06' }, // amber
  { fill: '#f2e06a', edge: '#bda514', ink: '#443b03' }, // yellow
  { fill: '#c4e46a', edge: '#87a52a', ink: '#2c3a05' }, // lime
  { fill: '#7cc8f5', edge: '#2b8ec4', ink: '#062a40' }, // blue
  { fill: '#f79ec4', edge: '#c4507f', ink: '#420b22' }, // pink
  { fill: '#7fdcc8', edge: '#2f9c86', ink: '#00352b' }, // teal
  { fill: '#f79a7c', edge: '#c45a3a', ink: '#43160a' }, // salmon
  { fill: '#bfa2f2', edge: '#7b5cc4', ink: '#241040' }, // violet
];

export interface TuneAnalysis {
  /** syllable blobs in local timeline seconds (already divided by the clip speed) */
  notes: TuneNote[];
  /** constant-ish pitch deviation of the take, useful as a "before" number */
  meanAbsCents: number;
  voicedRatio: number;
  duration: number;
}

const HOP = 0.04; // detectPitchFrames hop (seconds)
const FRAME_WIN = 0.05; // extra tail of the last frame

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export function midiToLabel(midi: number): string {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  return `${NOTE_NAMES[pc]}${Math.floor(rounded / 12) - 1}`;
}

export function centsFromNearest(midi: number): number {
  return (midi - Math.round(midi)) * 100;
}

/** Reads a take and returns coloured syllable blobs with their original pitch contour. */
export function analyzeTune(buffer: AudioBuffer, speed = 1): TuneAnalysis {
  const frames = detectPitchFrames(buffer);
  const ratio = speed > 0 ? speed : 1;
  let voiced = 0;

  type Seg = TunePoint[];
  const segs: Seg[] = [];
  let cur: Seg = [];
  let gap = 0;
  let devRun: TunePoint[] = [];

  for (const f of frames) {
    const ok = f.clarity >= 0.55 && f.freq > 0;
    if (!ok) {
      gap += HOP;
      if (cur.length && gap > 0.12) {
        segs.push(cur);
        cur = [];
        devRun = [];
      }
      continue;
    }
    voiced++;
    gap = 0;
    const p: TunePoint = { t: f.time, midi: 69 + 12 * Math.log2(f.freq / 440) };
    if (!cur.length) {
      cur.push(p);
      continue;
    }
    // a syllable moves when the pitch settles ~a semitone away for two frames in a row
    const ref = median(cur.slice(-7).map((c) => c.midi));
    if (Math.abs(p.midi - ref) > 0.8) {
      devRun.push(p);
      if (devRun.length >= 3) {
        segs.push(cur);
        cur = devRun;
        devRun = [];
      }
    } else {
      if (devRun.length) {
        cur.push(...devRun);
        devRun = [];
      }
      cur.push(p);
    }
  }
  if (devRun.length) cur.push(...devRun);
  if (cur.length) segs.push(cur);

  // merge micro segments (pitch-tracker flicker) into a neighbour
  const merged: Seg[] = [];
  for (const seg of segs) {
    if (merged.length && seg.length <= 1) {
      merged[merged.length - 1] = merged[merged.length - 1].concat(seg);
    } else {
      merged.push(seg);
    }
  }

  // absorb octave glitches: a 1-frame jump of 12 semitones at a note onset is a tracker error
  const cleaned: Seg[] = [];
  for (const seg of merged) {
    const prev = cleaned[cleaned.length - 1];
    if (prev) {
      const prevMidi = median(prev.map((p) => p.midi));
      const segMidi = median(seg.map((p) => p.midi));
      const jump = Math.abs(segMidi - prevMidi);
      const gap = seg[0].t - prev[prev.length - 1].t;
      if (gap < 0.06 && jump > 11 && jump < 13) {
        if (seg.length > prev.length) cleaned[cleaned.length - 1] = seg;
        continue;
      }
      // the same syllable caught again after a short dip (a glide / consonant break)
      if (gap < 0.1 && jump < 0.45) {
        cleaned[cleaned.length - 1] = prev.concat(seg);
        continue;
      }
    }
    cleaned.push(seg);
  }

  // a very long blob that steps to a new pitch halfway is two syllables sung legato
  const lengths = cleaned.map((s) => s[s.length - 1].t - s[0].t).sort((a, b) => a - b);
  const medianLen = lengths.length ? lengths[lengths.length >> 1] : 0.4;
  const split: Seg[] = [];
  for (const seg of cleaned) {
    const span = seg[seg.length - 1].t - seg[0].t;
    if (span > Math.max(0.55, medianLen * 1.35) && seg.length >= 6) {
      let bestIdx = -1;
      let bestDiff = 0;
      for (let i = 2; i <= seg.length - 3; i++) {
        const a = median(seg.slice(Math.max(0, i - 3), i).map((p) => p.midi));
        const b = median(seg.slice(i, Math.min(seg.length, i + 3)).map((p) => p.midi));
        const d = Math.abs(b - a);
        if (d > bestDiff) {
          bestDiff = d;
          bestIdx = i;
        }
      }
      if (bestIdx > 0 && bestDiff >= 0.6) {
        split.push(seg.slice(0, bestIdx), seg.slice(bestIdx));
        continue;
      }
    }
    split.push(seg);
  }

  // drop fragments that only exist while gliding between two syllables (tracker transition noise)
  const steady = split.filter((seg, i) => {
    const dur = seg[seg.length - 1].t - seg[0].t;
    if (dur >= 0.2) return true;
    const prev = split[i - 1];
    const next = split[i + 1];
    if (!prev || !next) return true;
    const before = seg[0].t - prev[prev.length - 1].t;
    const after = next[0].t - seg[seg.length - 1].t;
    return !(before < 0.14 && after < 0.14);
  });

  const usable = steady.filter((s) => s.length >= 2 && s[s.length - 1].t - s[0].t >= 0.06);
  const source = usable.length ? usable : steady;
  const notes: TuneNote[] = source.map((seg, index) => {
    const med = median(seg.map((p) => p.midi));
    const first = seg[0];
    const last = seg[seg.length - 1];
    const start = Math.max(0, first.t - 0.012) / ratio;
    const end = Math.min(buffer.duration, last.t + FRAME_WIN) / ratio;
    const dur = Math.max(0.06, end - start);
    // Natural body tune: the attack (word start / consonant bend) and the tail (release into the
    // next syllable) carry the expression, so only the sustained body in the middle is tunable.
    const attack = Math.min(0.085, dur * 0.28);
    const tail = Math.min(0.12, dur * 0.3);
    const bodyStart = Math.round((start + attack) * 1000) / 1000;
    const bodyEnd = Math.round(Math.max(bodyStart + 0.04, end - tail) * 1000) / 1000;
    const curve: TunePoint[] = seg.map((p) => ({
      t: p.t / ratio,
      // one octave-glitch frame must not draw a spike down the canvas
      midi: Math.max(med - 1.2, Math.min(med + 1.2, p.midi)),
    }));
    return {
      id: `tn${index}_${Math.round(start * 1000)}`,
      start,
      end: Math.max(start + 0.06, end),
      midi: Math.round(med * 100) / 100,
      semis: 0,
      cents: 0,
      color: (index * 3 + Math.floor(med / 12)) % BLOB_PALETTE.length,
      curve,
      bodyStart,
      bodyEnd,
    };
  });

  let devSum = 0;
  let devCount = 0;
  for (const n of notes) {
    devSum += Math.abs(centsFromNearest(n.midi));
    devCount++;
  }

  return {
    notes,
    meanAbsCents: devCount ? devSum / devCount : 0,
    voicedRatio: frames.length ? voiced / frames.length : 0,
    duration: buffer.duration / ratio,
  };
}

/** Offset that maps a blob onto the nearest perfect semitone of `notes`' take. */
export function perfectTune(note: TuneNote): Pick<TuneNote, 'semis' | 'cents'> {
  const displayed = note.midi + note.semis + note.cents / 100;
  const target = Math.round(displayed);
  const total = Math.round((target - note.midi) * 100);
  const semis = Math.trunc(total / 100);
  return { semis, cents: total - semis * 100 };
}

/** Nearest note of a key/scale for the currently displayed pitch (used by All Auto-Tune). */
export function snapToScale(
  note: TuneNote,
  keyPc: number,
  scale: ScaleName,
): Pick<TuneNote, 'semis' | 'cents'> {
  const displayed = note.midi + note.semis + note.cents / 100;
  const target = nearestScaleMidi(displayed, keyPc, scale);
  const total = Math.round((target - note.midi) * 100);
  const semis = Math.trunc(total / 100);
  return { semis, cents: total - semis * 100 };
}

export const SCALE_SETS: Record<ScaleName, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
};

/** 음정이 반올림된 반음에서 이만큼(센트) 안에 있으면 '음정이 맞는' 것으로 본다. */
export const SCALE_TOLERANCE_CENTS = 35;

export type ScaleStatus = 'in' | 'out-of-scale' | 'off-pitch';

export interface ScaleConformity {
  /** 반올림한 반음이 현재 키·스케일 구성음이고 피치 편차도 허용 범위 안 → 파랑(정상) */
  inScale: boolean;
  status: ScaleStatus;
  /** 반올림한 반음 (MIDI) */
  roundedMidi: number;
  /** 표시 음정과 가장 가까운 반음과의 편차 (cents) */
  deviationCents: number;
  /** 현재 키·스케일에서 가장 가까운 구성음 (MIDI) */
  nearestScaleMidi: number;
}

/**
 * 현재 키(`keyPcValue`)·스케일(`scale`) 기준으로 표시 음정이 스케일에 맞는지 판별한다.
 * - 반올림한 반음이 스케일 구성음이 아니면 `out-of-scale` (이탈 음)
 * - 구성음이지만 피치가 허용 범위를 벗어나면 `off-pitch` (음정 흔들림)
 * - 둘 다 만족하면 `in` (스케일 정음)
 */
export function scaleConformity(
  displayedMidi: number,
  keyPcValue: number,
  scale: ScaleName,
  toleranceCents = SCALE_TOLERANCE_CENTS,
): ScaleConformity {
  const rounded = Math.round(displayedMidi);
  const pc = ((rounded % 12) + 12) % 12;
  const rel = (((pc - keyPcValue) % 12) + 12) % 12;
  const deviationCents = Math.abs(displayedMidi - rounded) * 100;
  const set = SCALE_SETS[scale] ?? SCALE_SETS.major;
  const status: ScaleStatus = !set.includes(rel)
    ? 'out-of-scale'
    : deviationCents > toleranceCents
      ? 'off-pitch'
      : 'in';
  return {
    inScale: status === 'in',
    status,
    roundedMidi: rounded,
    deviationCents,
    nearestScaleMidi: nearestScaleMidi(displayedMidi, keyPcValue, scale),
  };
}

function nearestScaleMidi(midi: number, keyPc: number, scale: ScaleName): number {
  const set = SCALE_SETS[scale];
  const base = Math.floor(midi);
  let best = Math.round(midi);
  let bestDist = Infinity;
  for (let m = base - 6; m <= base + 6; m++) {
    const pc = ((m % 12) + 12) % 12;
    const rel = ((pc - keyPc) % 12 + 12) % 12;
    if (!set.includes(rel)) continue;
    const d = Math.abs(m - midi);
    if (d < bestDist) {
      bestDist = d;
      best = m;
    }
  }
  return best;
}

export function keyPc(key: string): number {
  const i = NOTE_NAMES.indexOf(key);
  return i < 0 ? 0 : i;
}

/** Body range (local seconds) — older notes without body fields use the whole note. */
export function bodyRange(note: TuneNote): { start: number; end: number; hasBody: boolean } {
  const hasBody = typeof note.bodyStart === 'number' && typeof note.bodyEnd === 'number' && note.bodyEnd - note.bodyStart >= 0.03;
  if (!hasBody) return { start: note.start, end: note.end, hasBody: false };
  return { start: note.bodyStart as number, end: note.bodyEnd as number, hasBody: true };
}

/**
 * 자연스러움(몸통 튠): move only the sustained body of the syllable onto the nearest scale
 * pitch, by `strength` (0..1) of the measured deviation. Attack & tail are left untouched —
 * the engine applies this offset only inside [bodyStart, bodyEnd].
 */
export function bodyTuneNote(
  note: TuneNote,
  keyPcValue: number,
  scale: ScaleName,
  strength = 1,
): Pick<TuneNote, 'semis' | 'cents' | 'bodyAmount'> {
  const target = nearestScaleMidi(note.midi, keyPcValue, scale);
  const amount = Math.max(0, Math.min(1, strength));
  const total = Math.round((target - note.midi) * 100 * amount);
  const semis = Math.trunc(total / 100);
  return { semis, cents: total - semis * 100, bodyAmount: amount };
}

/** Median pitch of the frames inside the body only (used for the displayed body target). */
export function bodyMedianMidi(note: TuneNote): number {
  const b = bodyRange(note);
  const vals = note.curve.filter((p) => p.t >= b.start && p.t <= b.end).map((p) => p.midi);
  if (!vals.length) return note.midi;
  vals.sort((a, c) => a - c);
  return vals[vals.length >> 1];
}

/** Total cents offset a blob currently applies (semis + cents). */
export function noteOffsetCents(note: TuneNote): number {
  return note.semis * 100 + note.cents;
}

/* ---------------------------------------------------------- Alt+클릭 자르기 */

/** 자른 조각의 최소 길이(초). 양쪽 모두 이보다 짧아지면 자를 수 없다. */
export const SPLIT_MIN_PIECE = 0.04;

let splitSeq = 0;

/** 원래 피치 곡선의 `t` 위치 음정 (선형 보간, 범위 밖이면 양끝 값). */
function curveMidiAt(curve: TunePoint[], t: number, fallback: number): number {
  if (!curve.length) return fallback;
  if (t <= curve[0].t) return curve[0].midi;
  const last = curve[curve.length - 1];
  if (t >= last.t) return last.midi;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (t <= b.t) {
      const span = b.t - a.t;
      if (span <= 1e-9) return b.midi;
      const k = (t - a.t) / span;
      return a.midi + (b.midi - a.midi) * k;
    }
  }
  return last.midi;
}

/**
 * `Alt + 클릭`으로 음절 블록을 `t`(로컬 초) 에서 앞·뒤 두 조각으로 자른다.
 * - 양쪽이 `minPiece`(기본 0.04초)보다 짧으면 자를 수 없어 `null`
 * - `curve`도 `t` 기준으로 나누고, 잘린 경계의 보간 음정을 양쪽 곡선에 넣어 연속 유지
 * - 각 조각의 `midi`는 조각 곡선의 중앙값, `semis`/`cents`는 부모가 지금 적용 중인
 *   '표시 음정'을 그대로 유지하도록 다시 계산 → 자르기 전후로 들리는 음정이 같다
 * - `bodyStart`/`bodyEnd`도 조각 길이에 맞춰 새로 계산 (어택·테일 보존)
 */
export function splitTuneNote(
  note: TuneNote,
  t: number,
  minPiece = SPLIT_MIN_PIECE,
): [TuneNote, TuneNote] | null {
  const cut = Math.round(t * 1000) / 1000;
  if (cut - note.start < minPiece || note.end - cut < minPiece) return null;

  const boundaryMidi = curveMidiAt(note.curve, cut, note.midi);
  const leftCurve: TunePoint[] = note.curve.filter((p) => p.t < cut - 1e-6).map((p) => ({ ...p }));
  const rightCurve: TunePoint[] = note.curve.filter((p) => p.t > cut + 1e-6).map((p) => ({ ...p }));
  // 잘린 경계에서 피치 곡선이 끊기지 않도록 보간점을 양쪽에 넣는다
  leftCurve.push({ t: cut, midi: boundaryMidi });
  rightCurve.unshift({ t: cut, midi: boundaryMidi });

  const parentShown = note.midi + noteOffsetCents(note) / 100;
  const seq = ++splitSeq;

  const pieceOf = (start: number, end: number, curve: TunePoint[], id: string, lead?: number): TuneNote => {
    const rawMidi = curve.length ? median(curve.map((p) => p.midi)) : note.midi;
    const midi = Math.round(rawMidi * 100) / 100;
    // 부모의 표시 음정을 그대로 이어받는다 (semis/cents 재계산)
    const total = Math.round((parentShown - midi) * 100);
    const semis = Math.trunc(total / 100);
    const cents = total - semis * 100;
    const dur = end - start;
    const attack = Math.min(0.085, dur * 0.28);
    const tail = Math.min(0.12, dur * 0.3);
    const bStart = Math.round((start + attack) * 1000) / 1000;
    const bEnd = Math.round(Math.max(bStart + 0.03, end - tail) * 1000) / 1000;
    const hasBody = bEnd - bStart >= 0.03 && bStart > start && bEnd <= end;
    const out: TuneNote = {
      id,
      start,
      end,
      midi,
      semis,
      cents,
      color: note.color,
      curve,
    };
    if (lead !== undefined) out.lead = lead;
    if (hasBody) {
      out.bodyStart = bStart;
      out.bodyEnd = bEnd;
    }
    if (note.bodyAmount !== undefined) out.bodyAmount = note.bodyAmount;
    return out;
  };

  const left = pieceOf(note.start, cut, leftCurve, `${note.id}~${seq}a`, note.lead);
  const right = pieceOf(cut, note.end, rightCurve, `${note.id}~${seq}b`);
  return [left, right];
}
