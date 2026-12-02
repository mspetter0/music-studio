/**
 * 원곡 → 반주(MR) 분리 — 브라우저 안에서만 도는 밴드 분리형 센터 채널 소거 엔진.
 *
 * 왜 이 방식인가: 서버가 없고 외부 AI 스템 분리(LALAL.AI 등)도 부를 수 없으므로,
 * 스테레오 음원의 "가운데"에 섞여 있는 보컬을 좌우 차분으로 지운다. 다만 통째로 지우면
 * 킥·베이스(저역)와 심벌·에어(초고역)까지 함께 꺼져 반주가 빈약해지므로 대역을 나눠 처리한다.
 *
 *   1) 저역(<180Hz)  : 원음을 그대로 유지 (킥·베이스가 사라지지 않게)
 *   2) 중역(180Hz~7kHz): Mid = (L+R)/2 성분을 강도 k만큼 감쇄 → L - k*Mid (Side는 그대로)
 *   3) 초고역(>7kHz) : 원음을 그대로 유지 (심벌·공기감)
 *
 * 대역 분리는 Linkwitz-Riley 4차(버터워스 2차 × 2 직렬) 크로스오버라 두 갈래를 더하면
 * 크로스오버 지점에서도 크기가 평평하다(합이 올패스). 그래서 경계에서 소리가 꺼지지 않는다.
 *
 * 모노 파일은 좌우 차분이 없어 센터 소거가 불가능하므로, 보컬이 몰린 중역대를 넓게 눌러 주는
 * EQ 폴백으로 동작한다(이 사실은 UI에 그대로 안내한다).
 */

export type MrRemoveStrength = 'light' | 'normal' | 'strong';

export const VR_STRENGTHS: { value: MrRemoveStrength; label: string; center: number; hint: string }[] = [
  { value: 'light', label: '약하게', center: 0.6, hint: '보컬을 살짝만 줄여 코러스·화음을 살립니다' },
  { value: 'normal', label: '표준', center: 0.85, hint: '중앙 보컬을 크게 감쇄합니다 (권장)' },
  { value: 'strong', label: '강하게', center: 1, hint: '중앙 성분을 완전히 제거합니다 (반주가 얇아질 수 있음)' },
];

/** 중앙 성분 감쇄 계수 k (0 = 원음, 1 = 센터 완전 제거). */
export function centerAmountOf(strength: MrRemoveStrength): number {
  return VR_STRENGTHS.find((s) => s.value === strength)?.center ?? 0.85;
}

export function strengthLabel(strength: MrRemoveStrength): string {
  return VR_STRENGTHS.find((s) => s.value === strength)?.label ?? '표준';
}

/** 저역 크로스오버 — 이 아래는 반주(킥·베이스)를 그대로 살린다. */
export const VR_LOW_HZ = 180;
/** 초고역 크로스오버 — 이 위도 그대로 살린다(심벌·에어). */
export const VR_HIGH_HZ = 7000;

interface Coefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const BUTTER_Q = Math.SQRT1_2; // 1/√2 → 2차 버터워스(=LR4 한 단)

function lowpass(fs: number, f: number, q = BUTTER_Q): Coefficients {
  const w0 = (2 * Math.PI * Math.min(f, fs * 0.49)) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cos) / 2 / a0,
    b1: (1 - cos) / a0,
    b2: (1 - cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

function highpass(fs: number, f: number, q = BUTTER_Q): Coefficients {
  const w0 = (2 * Math.PI * Math.min(f, fs * 0.49)) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cos) / 2 / a0,
    b1: -(1 + cos) / a0,
    b2: (1 + cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

/** 모노 폴백용 넓은 대역 감쇄(피킹 EQ). gainDb는 음수. */
function peaking(fs: number, f: number, gainDb: number, q: number): Coefficients {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * Math.min(f, fs * 0.49)) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cos) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha / A) / a0,
  };
}

/** Direct Form I biquad 한 번 통과. 새 배열을 돌려준다(원본은 건드리지 않음). */
function run(src: Float32Array, c: Coefficients): Float32Array {
  const dst = new Float32Array(src.length);
  const { b0, b1, b2, a1, a2 } = c;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < src.length; i++) {
    const x = src[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    dst[i] = y;
  }
  return dst;
}

/** Linkwitz-Riley 4차 = 같은 버터워스 2차를 두 번 직렬. */
function lr4(src: Float32Array, c: Coefficients): Float32Array {
  return run(run(src, c), c);
}

interface Split {
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
}

/** 한 채널을 저역 / 중역 / 초고역으로 나눈다(합은 원음과 같은 크기). */
function bandSplit(src: Float32Array, fs: number): Split {
  const low = lr4(src, lowpass(fs, VR_LOW_HZ));
  const rest = lr4(src, highpass(fs, VR_LOW_HZ));
  const mid = lr4(rest, lowpass(fs, VR_HIGH_HZ));
  const high = lr4(rest, highpass(fs, VR_HIGH_HZ));
  return { low, mid, high };
}

/** 중역(180Hz~7kHz)만 남긴다 — 센터(Mid) 채널에서 보컬 대역만 뽑을 때 쓴다. */
function midBand(src: Float32Array, fs: number): Float32Array {
  return lr4(lr4(src, highpass(fs, VR_LOW_HZ)), lowpass(fs, VR_HIGH_HZ));
}

export interface VocalRemoveBands {
  /** 결과 대비 원음의 대역별 변화(dB). 0에 가까우면 그대로 유지. */
  lowDb: number;
  midDb: number;
  highDb: number;
}

export interface VocalRemoveStats {
  /** 'stereo' = 좌우 센터 소거, 'mono' = 중역 감쇄 폴백(1채널 또는 좌우가 거의 같은 파일) */
  mode: 'stereo' | 'mono';
  strength: MrRemoveStrength;
  /** 실제 적용된 센터 감쇄 계수 */
  center: number;
  /** 센터 성분의 이론 감쇄량(dB, 음수) */
  centerDropDb: number;
  bands: VocalRemoveBands;
  channels: number;
  /** 좌우 차분(Side)이 전체에서 차지하는 비율 — 0에 가까우면 센터 소거가 불가능하다 */
  sideShare: number;
  duration: number;
  sampleRate: number;
  /** 정규화 게인(dB) */
  gainDb: number;
  peakDb: number;
  elapsedMs: number;
}

const db = (ratio: number) => 20 * Math.log10(Math.max(ratio, 1e-6));
const energyDb = (out: number, input: number) => 10 * Math.log10(Math.max(out, 1e-12) / Math.max(input, 1e-12));

/** 한 채널의 대역별 평균 에너지 — 결과를 실제로 다시 필터링해 재는 값(측정 구간만). */
function bandEnergy(src: Float32Array, fs: number, from: number, count: number) {
  const slice = src.subarray(from, from + count);
  const split = bandSplit(slice, fs);
  const skip = Math.min(count - 1, Math.floor(fs * 0.35)); // 필터 워밍업 구간 제외
  const avg = (a: Float32Array) => {
    let s = 0;
    for (let i = skip; i < a.length; i++) s += a[i] * a[i];
    return s / Math.max(1, a.length - skip);
  };
  return { low: avg(split.low), mid: avg(split.mid), high: avg(split.high) };
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** 좌우 차분(Side) 에너지 비율 — 2% 미만이면 사실상 모노라 센터 소거가 통하지 않는다. */
function sideShare(buffer: AudioBuffer): number {
  if (buffer.numberOfChannels < 2) return 0;
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);
  const len = Math.min(buffer.length, Math.floor(buffer.sampleRate * 6));
  let mid = 0;
  let side = 0;
  for (let i = 0; i < len; i++) {
    const m = (L[i] + R[i]) * 0.5;
    const s = (L[i] - R[i]) * 0.5;
    mid += m * m;
    side += s * s;
  }
  return side / Math.max(1e-12, mid + side);
}

/** 모노/사실상 모노 폴백: 보컬이 몰린 중역대를 넓게 눌러 준다. */
function vocalBandCut(src: Float32Array, fs: number, k: number): Float32Array {
  const cut = run(src, peaking(fs, 900, -k * 7, 0.9));
  return run(cut, peaking(fs, 2600, -k * 6, 1.1));
}

/**
 * 원곡 버퍼에서 보컬을 제거한 반주 버퍼를 만든다.
 * 원본 버퍼는 그대로 두고 새 AudioBuffer를 돌려준다.
 */
export function removeVocals(
  source: AudioBuffer,
  strength: MrRemoveStrength = 'normal',
): { buffer: AudioBuffer; stats: VocalRemoveStats } {
  const t0 = now();
  const fs = source.sampleRate;
  const channels = Math.min(2, source.numberOfChannels);
  const stereo = channels === 2;
  const len = source.length;
  const k = centerAmountOf(strength);

  const out = new AudioBuffer({
    numberOfChannels: stereo ? 2 : 1,
    length: len,
    sampleRate: fs,
  });

  // 좌우 차분이 거의 없는 파일(모노를 스테레오로 저장한 경우)은 센터 소거하면 소리만 사라지므로
  // 중역 감쇄 폴백으로 보낸다.
  const share = stereo ? sideShare(source) : 0;
  const canCancel = stereo && share >= 0.02;

  // 측정은 통계용으로 최대 12초 구간만 본다(긴 곡에서도 즉시 끝나게).
  const measureLen = Math.min(len, Math.floor(fs * 12));
  const measureFrom = Math.max(0, Math.floor((len - measureLen) / 2));

  let inBands = { low: 0, mid: 0, high: 0 };
  let outBands = { low: 0, mid: 0, high: 0 };

  if (canCancel) {
    const L = source.getChannelData(0);
    const R = source.getChannelData(1);
    const splitL = bandSplit(L, fs);
    const splitR = bandSplit(R, fs);
    const mid = new Float32Array(len);
    for (let i = 0; i < len; i++) mid[i] = (L[i] + R[i]) * 0.5;
    const midVocal = midBand(mid, fs); // 보컬이 사는 중역의 중앙 성분

    const oL = out.getChannelData(0);
    const oR = out.getChannelData(1);
    for (let i = 0; i < len; i++) {
      const center = k * midVocal[i];
      oL[i] = splitL.low[i] + splitL.high[i] + (splitL.mid[i] - center);
      oR[i] = splitR.low[i] + splitR.high[i] + (splitR.mid[i] - center);
    }

    const ml = bandEnergy(L, fs, measureFrom, measureLen);
    const mr = bandEnergy(R, fs, measureFrom, measureLen);
    const ol = bandEnergy(oL, fs, measureFrom, measureLen);
    const or = bandEnergy(oR, fs, measureFrom, measureLen);
    inBands = { low: (ml.low + mr.low) / 2, mid: (ml.mid + mr.mid) / 2, high: (ml.high + mr.high) / 2 };
    outBands = { low: (ol.low + or.low) / 2, mid: (ol.mid + or.mid) / 2, high: (ol.high + or.high) / 2 };
  } else {
    // 폴백: 좌우 차분이 없으니 보컬 대역을 넓게 눌러 준다(채널 수는 그대로 유지).
    for (let c = 0; c < out.numberOfChannels; c++) {
      const X = source.getChannelData(Math.min(c, channels - 1));
      out.getChannelData(c).set(vocalBandCut(X, fs, k));
    }
    const src = source.getChannelData(0);
    const ib = bandEnergy(src, fs, measureFrom, measureLen);
    const ob = bandEnergy(out.getChannelData(0), fs, measureFrom, measureLen);
    inBands = ib;
    outBands = ob;
  }

  // 정규화: 클리핑을 막고, 센터를 지우며 같이 빠진 에너지는 최대 +6dB까지만 되돌린다.
  let peak = 0;
  let inSum = 0;
  let outSum = 0;
  for (let c = 0; c < out.numberOfChannels; c++) {
    const data = out.getChannelData(c);
    const src = source.getChannelData(Math.min(c, channels - 1));
    for (let i = 0; i < len; i++) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
      outSum += data[i] * data[i];
      inSum += src[i] * src[i];
    }
  }
  const inRms = Math.sqrt(inSum / Math.max(1, len * out.numberOfChannels));
  const outRms = Math.sqrt(outSum / Math.max(1, len * out.numberOfChannels));
  let gain = 1;
  if (peak > 0.985) gain = 0.985 / peak;
  else if (outRms > 1e-9 && outRms < inRms * 0.55) {
    gain = Math.min((inRms * 0.8) / outRms, 2);
    if (peak * gain > 0.985) gain = 0.985 / peak;
  }
  if (Math.abs(gain - 1) > 1e-4) {
    for (let c = 0; c < out.numberOfChannels; c++) {
      const data = out.getChannelData(c);
      for (let i = 0; i < len; i++) data[i] = Math.max(-1, Math.min(1, data[i] * gain));
    }
  }
  peak *= gain;

  const stats: VocalRemoveStats = {
    mode: canCancel ? 'stereo' : 'mono',
    strength,
    center: k,
    centerDropDb: canCancel ? db(Math.abs(1 - k)) : -k * 9,
    bands: {
      lowDb: energyDb(outBands.low, inBands.low),
      midDb: energyDb(outBands.mid, inBands.mid),
      highDb: energyDb(outBands.high, inBands.high),
    },
    channels,
    sideShare: share,
    duration: source.duration,
    sampleRate: fs,
    gainDb: db(gain),
    peakDb: db(peak),
    elapsedMs: now() - t0,
  };

  return { buffer: out, stats };
}

/** 테스트·진단용: 좌우 중앙(Mid) 성분이 전체에서 차지하는 비율(0~1). */
export function centerRatio(buffer: AudioBuffer): number {
  if (buffer.numberOfChannels < 2) return 1;
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);
  let mid = 0;
  let side = 0;
  for (let i = 0; i < buffer.length; i++) {
    const m = (L[i] + R[i]) * 0.5;
    const s = (L[i] - R[i]) * 0.5;
    mid += m * m;
    side += s * s;
  }
  return mid / Math.max(1e-12, mid + side);
}
