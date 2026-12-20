/**
 * AI 어시스턴트: track role + style → a transparent, previewable plugin-chain proposal.
 *
 * The assistant never mutates the project while it "thinks": `buildAssistantProposal` only
 * measures the take (take PCM + current FX) and returns steps with before/after values and a
 * reason for each. Only when the user confirms does the store write those steps into the track
 * FX / group chain / master chain, where every step stays visible, toggleable and editable.
 */
import {
  autoEq8FromPcm,
  applyBiquadChain,
  averageMagnitude,
  clamp,
  compressPcm,
  compOptionsForType,
  dbToLin,
  defaultEq8Bands,
  detectClippingPcm,
  highPassBq,
  linToDb,
  measureSamplePeakDb,
  rmsOfPcm,
  toMonoPcm,
  vocalRidePcm,
  type Pcm,
} from './dsp';
import type {
  AssistantEditable,
  AssistantHistoryEntry,
  AssistantProposal,
  AssistantState,
  AssistantStep,
  AssistantStyle,
  CompSettings,
  CompType,
  Eq8Band,
  GroupFx,
  MasterSettings,
  TrackFx,
  TrackRole,
} from '../types';

export const ASSISTANT_STYLES: { value: AssistantStyle; label: string; en: string; hint: string }[] = [
  { value: 'ballad', label: '발라드', en: 'BALLAD', hint: '부드러운 OPTO 컴프 · 넓은 리버브' },
  { value: 'pop', label: '팝', en: 'POP', hint: '또렷한 EQ · 중간 공간감' },
  { value: 'rap', label: '랩 · 힙합', en: 'RAP', hint: 'FET 펀치 컴프 · 짧은 디레이' },
  { value: 'rock', label: '록', en: 'ROCK', hint: '단단한 중역 · 타이트한 컴프' },
  { value: 'rnb', label: 'R&B', en: 'R&B', hint: '실키한 고역 · 넓은 스테레오' },
  { value: 'indie', label: '인디', en: 'INDIE', hint: '자연스러운 다이내믹 · 드라이' },
];

export const ROLE_LABELS: Record<TrackRole, string> = {
  main: '메인 보컬',
  backing: '백킹 · 코러스',
  harmony: '화음',
  rap: '랩',
};

interface StyleSpec {
  lufs: number;
  comp: CompType;
  threshold: number;
  ratio: number;
  makeup: number;
  deEss: number; // max reduction dB
  reverb: number;
  delay: number;
  rider: number; // strength
  softClip: boolean;
  driveDb: number;
  width: number;
  groupEq: { low: number; mid: number; high: number };
  groupComp: { threshold: number; ratio: number; makeup: number };
}

const STYLE_SPEC: Record<AssistantStyle, StyleSpec> = {
  ballad: { lufs: -14, comp: 'opto', threshold: -24, ratio: 2.8, makeup: 3.5, deEss: 4, reverb: 0.2, delay: 0.1, rider: 0.62, softClip: true, driveDb: 2, width: 1.05, groupEq: { low: -1, mid: 1, high: 1.6 }, groupComp: { threshold: -20, ratio: 2.2, makeup: 2 } },
  pop: { lufs: -11.5, comp: 'opto', threshold: -23, ratio: 3.2, makeup: 4, deEss: 5, reverb: 0.15, delay: 0.08, rider: 0.66, softClip: true, driveDb: 3.5, width: 1.1, groupEq: { low: -1.2, mid: 1.2, high: 2 }, groupComp: { threshold: -20, ratio: 2.6, makeup: 2.5 } },
  rap: { lufs: -10, comp: 'fet', threshold: -26, ratio: 4.2, makeup: 4.5, deEss: 6, reverb: 0.07, delay: 0.05, rider: 0.55, softClip: true, driveDb: 5, width: 1.08, groupEq: { low: 0.5, mid: 1, high: 1.2 }, groupComp: { threshold: -22, ratio: 3.4, makeup: 3 } },
  rock: { lufs: -11, comp: 'fet', threshold: -22, ratio: 3.6, makeup: 4, deEss: 4, reverb: 0.12, delay: 0.06, rider: 0.5, softClip: true, driveDb: 4, width: 1.06, groupEq: { low: 0, mid: 1.6, high: 1.4 }, groupComp: { threshold: -19, ratio: 3, makeup: 2.5 } },
  rnb: { lufs: -12.5, comp: 'opto', threshold: -25, ratio: 3, makeup: 3.5, deEss: 4.5, reverb: 0.22, delay: 0.15, rider: 0.68, softClip: true, driveDb: 3, width: 1.16, groupEq: { low: -0.5, mid: 0.8, high: 2.2 }, groupComp: { threshold: -21, ratio: 2.4, makeup: 2 } },
  indie: { lufs: -12.5, comp: 'opto', threshold: -20, ratio: 2.4, makeup: 3, deEss: 4, reverb: 0.14, delay: 0.07, rider: 0.58, softClip: false, driveDb: 1.5, width: 1.1, groupEq: { low: -1, mid: 1, high: 1.8 }, groupComp: { threshold: -18, ratio: 2.2, makeup: 1.5 } },
};

const fmt = (v: number, digits = 1) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;

/* --------------------------------------------------------- measurements */

interface TakeMetrics {
  peakDb: number;
  rmsDb: number;
  crestDb: number;
  spreadDb: number;
  alreadyCompressed: boolean;
  blockCount: number;
  sibilanceShare: number;
  sibilanceRmsDb: number;
  resonances: number;
}

function takeMetrics(pcm: Pcm): TakeMetrics {
  const mono = toMonoPcm(pcm);
  const sr = pcm.sampleRate;
  const peakDb = measureSamplePeakDb(pcm);
  const rmsDb = linToDb(rmsOfPcm(pcm));
  const crestDb = peakDb - rmsDb;
  // short-term RMS spread (0.1 s blocks above -50 dB)
  const blockLen = Math.max(1, Math.round(0.1 * sr));
  const blocks: number[] = [];
  for (let a = 0; a + blockLen <= mono.length; a += blockLen) {
    let s = 0;
    for (let i = a; i < a + blockLen; i++) s += mono[i] * mono[i];
    const db = 10 * Math.log10(Math.max(s / blockLen, 1e-12));
    if (db > -50) blocks.push(db);
  }
  let spreadDb = 0;
  if (blocks.length >= 3) {
    const sorted = [...blocks].sort((a, b) => a - b);
    const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
    spreadDb = p(0.9) - p(0.1);
  }
  // sibilance share (5–10 kHz energy of the average spectrum)
  const mag = averageMagnitude(mono, sr, 4096, 12);
  const binHz = sr / (mag.length * 2);
  let total = 0;
  let sib = 0;
  for (let k = 2; k < mag.length; k++) {
    const f = k * binHz;
    if (f < 120 || f > 15000) continue;
    const e = mag[k] * mag[k];
    total += e;
    if (f >= 5000 && f <= 10000) sib += e;
  }
  const sibilanceShare = total > 0 ? sib / total : 0;
  const high = applyBiquadChain(mono, [highPassBq(sr, 6000, 0.7071), highPassBq(sr, 6000, 0.7071)]);
  let hs = 0;
  for (let i = 0; i < high.length; i++) hs += high[i] * high[i];
  const sibilanceRmsDb = 10 * Math.log10(Math.max(hs / Math.max(1, high.length), 1e-12));
  const bands = autoEq8FromPcm(pcm);
  const resonances = bands.filter((b) => b.gainDb < -0.5).length;
  return {
    peakDb,
    rmsDb,
    crestDb,
    spreadDb,
    alreadyCompressed: crestDb < 10 || (blocks.length >= 4 && spreadDb < 5.5),
    blockCount: blocks.length,
    sibilanceShare,
    sibilanceRmsDb,
    resonances,
  };
}

/* ------------------------------------------------------------ proposal */

const editable = (key: string, label: string, value: number, min: number, max: number, step: number, unit: string): AssistantEditable => ({
  key,
  label,
  value,
  min,
  max,
  step,
  unit,
});

function eq8Values(bands: Eq8Band[]): Record<string, number> {
  const v: Record<string, number> = {};
  bands.forEach((b, i) => {
    v[`b${i}_gain`] = b.gainDb;
    v[`b${i}_freq`] = b.freq;
    v[`b${i}_dyn`] = b.dynRangeDb;
    v[`b${i}_thresh`] = b.dynThresholdDb;
  });
  return v;
}

function applyEq8Values(base: Eq8Band[], values: Record<string, number>): Eq8Band[] {
  return base.map((b, i) => {
    const gain = values[`b${i}_gain`] ?? b.gainDb;
    const freq = values[`b${i}_freq`] ?? b.freq;
    const dyn = values[`b${i}_dyn`] ?? b.dynRangeDb;
    const thresh = values[`b${i}_thresh`] ?? b.dynThresholdDb;
    return { ...b, gainDb: gain, freq, dynRangeDb: dyn, dynThresholdDb: thresh, on: Math.abs(gain) >= 0.2 || dyn >= 0.2 };
  });
}

export interface BuildProposalInput {
  trackId: string;
  trackName: string;
  trackKind: string;
  role: TrackRole;
  style: AssistantStyle;
  fx: TrackFx;
  master: MasterSettings;
  groupFx: GroupFx;
  /** first clip PCM of the track */
  pcm: Pcm;
  /** number of harmony tracks / clips in the project */
  harmonyCount: number;
  key: string;
  scale: string;
}

export function buildAssistantProposal(input: BuildProposalInput): AssistantProposal {
  const spec = STYLE_SPEC[input.style];
  const m = takeMetrics(input.pcm);
  const fx = input.fx;
  const steps: AssistantStep[] = [];
  const notes: string[] = [];
  const role = input.role;

  /* 1) vocal riding (section levelling) — only when the take actually moves around */
  const ride = vocalRidePcm(input.pcm, { strength: spec.rider, targetDb: m.rmsDb, maxRangeDb: clamp(m.spreadDb * 0.6, 3, 9) });
  const wantRider = m.spreadDb > 4 || !m.alreadyCompressed ? true : m.spreadDb > 2.2;
  if (wantRider) {
    const strength = Math.round(spec.rider * (m.alreadyCompressed ? 0.75 : 1) * 100) / 100;
    const next = vocalRidePcm(input.pcm, { strength, targetDb: m.rmsDb, maxRangeDb: clamp(m.spreadDb * 0.6, 3, 9) });
    steps.push({
      id: 'rider',
      trackId: input.trackId,
      target: 'track',
      plugin: 'rider',
      label: '보컬 라이딩 (구간 자동 볼륨)',
      before: fx.rider.on ? `ON · 강도 ${Math.round(fx.rider.strength * 100)}%` : 'OFF',
      after: `ON · 강도 ${Math.round(strength * 100)}% · 목표 ${m.rmsDb.toFixed(1)}dB · 구간 편차 ${m.spreadDb.toFixed(1)}→${next.afterSpreadDb.toFixed(1)}dB`,
      reason: `구간별 음량 편차가 ${m.spreadDb.toFixed(1)}dB 로 커서 조용한 소절을 올리고 튀는 소절을 내려 평평하게 맞춥니다`,
      enabled: true,
      values: { strength, targetDb: Math.round(m.rmsDb * 10) / 10, rangeDb: Math.round(clamp(m.spreadDb * 0.6, 3, 9) * 10) / 10 },
      editable: [
        editable('strength', '강도', strength, 0, 1, 0.05, '×'),
        editable('targetDb', '목표 레벨', Math.round(m.rmsDb * 10) / 10, -36, -8, 0.5, 'dB'),
        editable('rangeDb', '최대 보정', Math.round(clamp(m.spreadDb * 0.6, 3, 9) * 10) / 10, 1, 12, 0.5, 'dB'),
      ],
    });
    void ride;
  }

  /* 2) 8-band dynamic EQ: auto-detected resonances get a static cut + dynamic control */
  const auto = autoEq8FromPcm(input.pcm);
  const active = auto.filter((b) => b.gainDb < -0.2 || b.dynRangeDb > 0.2);
  const bands = active.length ? auto : defaultEq8Bands();
  const eqValues = eq8Values(bands);
  const resText = active.map((b) => `${b.freq}Hz ${fmt(b.gainDb)}dB`).join(' · ') || '뚜렷한 공진 없음';
  steps.push({
    id: 'eq8',
    trackId: input.trackId,
    target: 'track',
    plugin: 'eq8',
    label: '8밴드 다이내믹 EQ',
    before: fx.eq8.on ? `ON · 공진 컷 ${fx.eq8.bands.filter((b) => b.gainDb < -0.2).length}개` : 'OFF',
    after: `ON · 공진 ${active.length}개 자동 감쇠 (${resText}) · 다이내믹 상한 ${Math.max(...bands.map((b) => b.dynRangeDb)).toFixed(1)}dB`,
    reason: '스펙트럼의 피크를 8개 보컬 대역에서 자동 탐지해 거슬리는 공진만 정적으로 깎고, 소리가 클 때만 추가로 누릅니다',
    enabled: true,
    values: eqValues,
    editable: bands.map((b, i) =>
      editable(`b${i}_gain`, `${Math.round(b.freq)}Hz 컷`, b.gainDb, -12, 0, 0.5, 'dB'),
    ),
  });

  /* 3) compressor: OPTO vs FET + smart double-compression avoidance */
  const baseRatio = spec.ratio * (role === 'backing' || role === 'harmony' ? 0.85 : 1);
  const already = m.alreadyCompressed;
  const threshold = Math.round(clamp(already ? spec.threshold + 6 : spec.threshold, -40, -8) * 2) / 2;
  const ratio = Math.round(clamp(already ? baseRatio * 0.6 : baseRatio, 1.3, 8) * 10) / 10;
  const makeup = Math.round((already ? Math.max(1, spec.makeup * 0.5) : spec.makeup) * 10) / 10;
  const compType = spec.comp;
  const oldComp = fx.comp;
  steps.push({
    id: 'comp',
    trackId: input.trackId,
    target: 'track',
    plugin: 'comp',
    label: `컴프레서 · ${compType === 'fet' ? 'FET' : 'OPTO'}`,
    before: oldComp.on ? `${oldComp.type === 'fet' ? 'FET' : oldComp.type === 'opto' ? 'OPTO' : '기본'} · ${oldComp.threshold}dB / ${oldComp.ratio}:1 / +${oldComp.makeup}dB` : 'OFF',
    after: `${compType === 'fet' ? 'FET (빠른 어택 2ms · 펀치)' : 'OPTO (느린 어택 20ms · 부드러운 글루)'} · ${threshold}dB / ${ratio}:1 / +${makeup}dB`,
    reason: already
      ? `파형이 이미 눌린 녹음(크레스트 ${m.crestDb.toFixed(1)}dB · 구간 편차 ${m.spreadDb.toFixed(1)}dB)이라 두 번 누르지 않도록 문턱을 ${fmt(spec.threshold, 0)}→${threshold}dB, 비율을 ${spec.ratio}:1→${ratio}:1 로 낮췄습니다`
      : `${role === 'rap' || compType === 'fet' ? '랩·센 보컬의 단어 어택이 살아나도록 FET' : '보컬이 자연스럽게 붙도록 OPTO'} · 크레스트 ${m.crestDb.toFixed(1)}dB 기준`,
    enabled: true,
    values: { threshold, ratio, makeup, type: compType === 'fet' ? 1 : 0 },
    editable: [
      editable('threshold', '문턱', threshold, -50, 0, 0.5, 'dB'),
      editable('ratio', '비율', ratio, 1, 12, 0.1, ':1'),
      editable('makeup', '메이크업', makeup, 0, 12, 0.5, 'dB'),
    ],
  });

  /* 4) de-esser — measurement-driven threshold */
  const sib = m.sibilanceShare > 0.1 || m.sibilanceRmsDb > -34;
  const dFreq = compType === 'fet' ? 6800 : 6000;
  const dThresh = Math.round(clamp(m.sibilanceRmsDb + 5, -42, -14));
  const dAmount = sib ? Math.round(clamp(spec.deEss + (m.sibilanceShare - 0.1) * 30, 3, 10) * 10) / 10 : Math.round(spec.deEss * 0.6 * 10) / 10;
  steps.push({
    id: 'deEsser',
    trackId: input.trackId,
    target: 'track',
    plugin: 'deEsser',
    label: '디에서 (De-esser)',
    before: fx.deEsser.on ? `ON · ${Math.round(fx.deEsser.freq)}Hz · ${fx.deEsser.amount}dB` : 'OFF',
    after: `ON · ${dFreq}Hz · 문턱 ${dThresh}dB · 최대 ${fmt(-dAmount)}dB`,
    reason: sib
      ? `치찰음 대역(5–10kHz) 비중 ${(m.sibilanceShare * 100).toFixed(1)}% — ㅅ·ㅈ·ㅊ 소리만 골라 ${fmt(-dAmount)}dB 눌러 줍니다`
      : `치찰음 대역 비중 ${(m.sibilanceShare * 100).toFixed(1)}% 로 과하지 않아 필요할 때만 약하게 동작하도록 설정했습니다`,
    enabled: true,
    values: { freq: dFreq, threshold: dThresh, amount: dAmount },
    editable: [
      editable('freq', '주파수', dFreq, 4000, 10000, 100, 'Hz'),
      editable('threshold', '문턱', dThresh, -50, -10, 1, 'dB'),
      editable('amount', '최대 감쇄', dAmount, 0, 12, 0.5, 'dB'),
    ],
  });

  /* 5) reverb / delay send */
  const verb = role === 'rap' ? Math.min(spec.reverb, 0.08) : role === 'harmony' || role === 'backing' ? spec.reverb + 0.04 : spec.reverb;
  const dl = role === 'rap' ? Math.min(spec.delay, 0.05) : spec.delay;
  steps.push({
    id: 'space',
    trackId: input.trackId,
    target: 'track',
    plugin: 'reverb',
    label: '리버브 · 딜레이 센드',
    before: `리버브 ${Math.round(fx.reverb * 100)}% · 딜레이 ${Math.round(fx.delay * 100)}%`,
    after: `리버브 ${Math.round(verb * 100)}% · 딜레이 ${Math.round(dl * 100)}%`,
    reason: `${ASSISTANT_STYLES.find((s) => s.value === input.style)?.label} 스타일의 공간감 · 그룹만 솔로하면 공간감 없이 깨끗하게 확인할 수 있습니다`,
    enabled: true,
    values: { reverb: Math.round(verb * 100) / 100, delay: Math.round(dl * 100) / 100 },
    editable: [
      editable('reverb', '리버브', Math.round(verb * 100) / 100, 0, 0.7, 0.01, '%'),
      editable('delay', '딜레이', Math.round(dl * 100) / 100, 0, 0.6, 0.01, '%'),
    ],
  });

  /* 6) single harmony → stereo doubler */
  if ((role === 'harmony' || role === 'backing') && input.harmonyCount <= 1) {
    steps.push({
      id: 'doubler',
      trackId: input.trackId,
      target: 'track',
      plugin: 'doubler',
      label: '스테레오 더블러',
      before: '화음/코러스 1개 · 모노',
      after: '좌우 분리 + 오른쪽 14ms 지연 · 넓은 스테레오',
      reason: '화음이 하나뿐이면 같은 화음을 좌우로 나누고 한쪽을 아주 살짝 밀어 넓은 스테레오를 만듭니다',
      enabled: true,
      values: { delayMs: 14 },
      editable: [editable('delayMs', '지연', 14, 4, 30, 1, 'ms')],
    });
  }

  /* 7) backing group chain */
  if (role === 'backing' || role === 'harmony') {
    const g = input.groupFx;
    steps.push({
      id: 'group',
      trackId: null,
      target: 'group',
      plugin: 'group',
      label: '백킹 보컬 그룹 체인',
      before: g.on ? `ON · EQ ${fmt(g.eq.low)}/${fmt(g.eq.mid)}/${fmt(g.eq.high)}dB · 컴프 ${g.comp.threshold}dB ${g.comp.ratio}:1` : 'OFF',
      after: `ON · EQ ${fmt(spec.groupEq.low)}/${fmt(spec.groupEq.mid)}/${fmt(spec.groupEq.high)}dB · 컴프 ${spec.groupComp.threshold}dB ${spec.groupComp.ratio}:1 · +${spec.groupComp.makeup}dB`,
      reason: '화음·더블링·코러스를 그룹 버스 하나로 묶어 공진 정리와 컴프를 한 번에 겁니다 (그룹만 솔로하면 공간감 없이 깨끗하게 확인)',
      enabled: true,
      values: {
        low: spec.groupEq.low,
        mid: spec.groupEq.mid,
        high: spec.groupEq.high,
        threshold: spec.groupComp.threshold,
        ratio: spec.groupComp.ratio,
        makeup: spec.groupComp.makeup,
      },
      editable: [
        editable('low', '그룹 EQ 저', spec.groupEq.low, -10, 10, 0.5, 'dB'),
        editable('high', '그룹 EQ 고', spec.groupEq.high, -10, 10, 0.5, 'dB'),
        editable('threshold', '그룹 컴프 문턱', spec.groupComp.threshold, -40, 0, 0.5, 'dB'),
        editable('ratio', '그룹 컴프 비율', spec.groupComp.ratio, 1, 8, 0.1, ':1'),
      ],
    });
  }

  /* 8) premaster / mastering chain (only proposed for the main / rap vocal so the mix isn't set twice) */
  if (role === 'main' || role === 'rap') {
    const mst = input.master;
    const target = spec.lufs;
    steps.push({
      id: 'master',
      trackId: null,
      target: 'master',
      plugin: 'master',
      label: '프리마스터 · 마스터 체인',
      before: `${mst.targetLufs.toFixed(1)} LUFS · 컴프 ${mst.comp.threshold}dB ${mst.comp.ratio}:1 · 소프트클립 ${mst.softClip.on ? 'ON' : 'OFF'} · 이미저 ${mst.imager.on ? `×${mst.imager.width.toFixed(2)}` : 'OFF'}`,
      after: `${target.toFixed(1)} LUFS · 컴프 ${Math.round(target - 5)}dB ${Math.round(spec.ratio + 1)}:1 · 소프트클립 ${spec.softClip ? `ON +${spec.driveDb}dB` : 'OFF'} · 이미저 ON ×${spec.width.toFixed(2)} · 리미터 ${mst.ceilingDb.toFixed(1)}dBFS`,
      reason: 'EQ → 컴프 → 소프트 클리퍼 → 룩어헤드 리미터 → 스테레오 이미저 순서의 프리마스터 체인을 단계별로 걸고 목표 음압에 수렴시킵니다',
      enabled: true,
      values: {
        targetLufs: target,
        compThreshold: Math.round(target - 5),
        compRatio: Math.round((spec.ratio + 1) * 10) / 10,
        softClip: spec.softClip ? 1 : 0,
        driveDb: spec.driveDb,
        width: spec.width,
        ceilingDb: mst.ceilingDb,
      },
      editable: [
        editable('targetLufs', '목표 음압', target, -20, -4, 0.5, 'LUFS'),
        editable('driveDb', '소프트 클립', spec.driveDb, 0, 12, 0.5, 'dB'),
        editable('width', '스테레오 폭', spec.width, 0.5, 1.5, 0.02, '×'),
      ],
    });
  }

  const summary: string[] = [
    `측정: 피크 ${m.peakDb.toFixed(1)}dBFS · RMS ${m.rmsDb.toFixed(1)}dB · 크레스트 ${m.crestDb.toFixed(1)}dB · 구간 편차 ${m.spreadDb.toFixed(1)}dB`,
    m.alreadyCompressed
      ? '이미 압축된 녹음으로 판단 → 컴프레서를 약하게(과한 이중 감쇠 방지)'
      : '아직 다이내믹이 남은 녹음 → 보컬 믹싱 순서대로 체인을 겁니다',
    `공진 ${active.length}개 감지 · 치찰음 비중 ${(m.sibilanceShare * 100).toFixed(1)}% · ${ASSISTANT_STYLES.find((s) => s.value === input.style)?.label} / ${ROLE_LABELS[role]}`,
  ];
  if (m.resonances > 0) notes.push(`공진 컷: ${resText}`);

  return {
    id: `prop_${Date.now().toString(36)}`,
    createdAt: Date.now(),
    role,
    style: input.style,
    trackId: input.trackId,
    trackName: input.trackName,
    alreadyCompressed: m.alreadyCompressed,
    compressedHint: `크레스트 ${m.crestDb.toFixed(1)}dB · 구간 편차 ${m.spreadDb.toFixed(1)}dB`,
    summary,
    notes,
    steps,
  };
}

/* ------------------------------------------- applying steps to chain data */

export interface StepApplyResult {
  fx?: TrackFx;
  master?: MasterSettings;
  groupFx?: GroupFx;
  doubler?: { trackId: string; delayMs: number };
}

/** Write one assistant step's values into a copy of the track FX. */
export function applyTrackStep(fx: TrackFx, plugin: AssistantStep['plugin'], values: Record<string, number>, enabled: boolean): TrackFx {
  const next: TrackFx = {
    ...fx,
    eq: { ...fx.eq },
    eq8: { on: fx.eq8.on, bands: fx.eq8.bands.map((b) => ({ ...b })) },
    comp: { ...fx.comp },
    deEsser: { ...fx.deEsser },
    rider: { ...fx.rider, curve: [...fx.rider.curve] },
    gate: { ...fx.gate },
    custom: { ...fx.custom, tone: { ...fx.custom.tone } },
  };
  switch (plugin) {
    case 'rider': {
      next.rider.on = enabled;
      next.rider.strength = clamp(values.strength ?? next.rider.strength, 0, 1);
      next.rider.targetDb = values.targetDb ?? next.rider.targetDb;
      next.rider.rangeDb = values.rangeDb ?? next.rider.rangeDb;
      break;
    }
    case 'eq8': {
      next.eq8.on = enabled;
      // band frequency/gain values are full snapshots; the curve is recomputed when needed
      const base = next.eq8.bands.length === 8 ? next.eq8.bands : defaultEq8Bands();
      next.eq8.bands = applyEq8Values(base, values);
      break;
    }
    case 'comp': {
      next.comp.on = enabled;
      next.comp.threshold = values.threshold ?? next.comp.threshold;
      next.comp.ratio = values.ratio ?? next.comp.ratio;
      next.comp.makeup = values.makeup ?? next.comp.makeup;
      next.comp.type = values.type >= 0.5 ? 'fet' : 'opto';
      break;
    }
    case 'deEsser': {
      next.deEsser.on = enabled;
      next.deEsser.freq = values.freq ?? next.deEsser.freq;
      next.deEsser.threshold = values.threshold ?? next.deEsser.threshold;
      next.deEsser.amount = values.amount ?? next.deEsser.amount;
      break;
    }
    case 'reverb': {
      next.reverb = clamp(values.reverb ?? next.reverb, 0, 0.7);
      next.delay = clamp(values.delay ?? next.delay, 0, 0.6);
      break;
    }
    default:
      break;
  }
  return next;
}

export function applyGroupStep(g: GroupFx, values: Record<string, number>, enabled: boolean): GroupFx {
  return {
    ...g,
    on: enabled,
    eq: {
      low: values.low ?? g.eq.low,
      mid: values.mid ?? g.eq.mid,
      high: values.high ?? g.eq.high,
    },
    comp: {
      on: enabled,
      threshold: values.threshold ?? g.comp.threshold,
      ratio: values.ratio ?? g.comp.ratio,
      makeup: values.makeup ?? g.comp.makeup,
      type: g.comp.type ?? 'opto',
    },
    gainDb: g.gainDb,
  };
}

export function applyMasterStep(m: MasterSettings, values: Record<string, number>, enabled: boolean): MasterSettings {
  const target = clamp(values.targetLufs ?? m.targetLufs, -20, -4);
  return {
    ...m,
    targetLufs: target,
    comp: {
      ...m.comp,
      on: enabled,
      threshold: values.compThreshold ?? m.comp.threshold,
      ratio: values.compRatio ?? m.comp.ratio,
      makeup: m.comp.makeup,
      type: m.comp.type ?? (values.compRatio !== undefined && values.compRatio >= 3.5 ? 'fet' : 'opto'),
    },
    softClip: { on: enabled && (values.softClip ?? 1) >= 0.5, driveDb: values.driveDb ?? m.softClip.driveDb },
    imager: { ...m.imager, on: enabled, width: values.width ?? m.imager.width },
    limiterOn: true,
    ceilingDb: values.ceilingDb ?? m.ceilingDb,
  };
}

/** Build the history row from a step (what the chain list shows after confirmation). */
export function historyFromStep(step: AssistantStep, trackName: string, proposal: { style: AssistantStyle; role: TrackRole }): AssistantHistoryEntry {
  return {
    id: `${step.id}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4)}`,
    trackId: step.trackId,
    target: step.target,
    plugin: step.plugin,
    label: step.label,
    trackName: step.target === 'master' ? '마스터' : step.target === 'group' ? '백킹 그룹' : trackName,
    active: step.enabled,
    values: { ...step.values },
    editable: step.editable.map((e) => ({ ...e })),
    appliedAt: Date.now(),
    style: proposal.style,
    role: proposal.role,
  };
}

export function describeStyle(style: AssistantStyle): string {
  const s = ASSISTANT_STYLES.find((x) => x.value === style);
  return s ? `${s.label} · ${s.hint}` : style;
}

export { takeMetrics as measureTakeForAssistant };

/** Compact summary of current chain state for a track (used in the assistant header). */
export function chainSummary(fx: TrackFx): string {
  const on: string[] = [];
  if (fx.rider.on) on.push('라이딩');
  if (fx.eq8.on) on.push('EQ8');
  if (fx.comp.on) on.push(fx.comp.type === 'fet' ? 'FET' : fx.comp.type === 'opto' ? 'OPTO' : '컴프');
  if (fx.deEsser.on) on.push('디에서');
  if (fx.reverb > 0.01 || fx.delay > 0.01) on.push('공간계');
  if (fx.custom.on) on.push('커스텀');
  return on.length ? on.join(' → ') : '빈 체인';
}

/** Estimate the gain reduction curve of the proposed compressor for a preview number. */
export function estimateCompGRDb(pcm: Pcm, comp: CompSettings): number {
  const type: CompType = comp.type ?? 'opto';
  const o = compOptionsForType(type, { threshold: comp.threshold, ratio: comp.ratio, makeup: 0 });
  const src = rmsOfPcm(pcm);
  const dst = rmsOfPcm(compressPcm(pcm, o));
  return 20 * Math.log10(Math.max(dst, 1e-9) / Math.max(src, 1e-9));
}

/** Peak level after the proposed chain (for the preview meter). */
export function estimatePeakAfterSoftClip(pcm: Pcm, driveDb: number): number {
  return linToDb(dbToLin(measureSamplePeakDb(pcm)) * Math.min(4, dbToLin(driveDb)));
}

/** Count how many chain stages are currently ON for a track. */
export function chainActiveCount(fx: TrackFx): number {
  return [fx.rider.on, fx.eq8.on, fx.comp.on, fx.deEsser.on, fx.custom.on].filter(Boolean).length;
}

export function defaultAssistantState(): AssistantState {
  return {
    trackId: null,
    role: 'main',
    style: 'pop',
    busy: false,
    step: '',
    draft: null,
    history: [],
    appliedCount: 0,
    lastMessage: '',
  };
}

export { detectClippingPcm };
