import {
  buildCorrectionCurve,
  measureLevels,
  measureLufs,
} from './analysis';
import { pcmFromAudioBuffer, trackPitchPcm, truePeakDbOfWindow, type PitchPoint } from './dsp';
import type { Clip, EngineProject, GroupFx, MeterData, ScaleName, Track, TrackFx } from '../types';
import { uid } from './wav';

const WORKLET_URL = `${import.meta.env.BASE_URL}pitch-shifter.js`;
const dbToGain = (db: number) => Math.pow(10, db / 20);
const dbFromLin = (lin: number) => 20 * Math.log10(Math.max(lin, 1e-6));

/**
 * tanh-style transfer curve that never exceeds `ceiling`.
 *
 * `kneeFrac` is where the curve starts to bend: everything below it is passed through
 * bit-exactly. The old 0.7 default bent a full-scale file from −3.1 dBFS up, which is audible
 * as a rough edge on any loud source (an uploaded vocal normalised to 0 dBFS spends most of its
 * peaks in that zone). Protection against overs should come from the look-ahead limiter; this
 * curve is only the last resort for browsers without AudioWorklet, so it stays nearly linear.
 */
function softClipCurve(ceiling: number, points = 2048, kneeFrac = 0.7): Float32Array {
  const curve = new Float32Array(points);
  const knee = ceiling * kneeFrac;
  const room = ceiling - knee;
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + room * Math.tanh((a - knee) / room);
    curve[i] = Math.sign(x) * Math.min(ceiling, y);
  }
  return curve;
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

interface TrackChain {
  input: GainNode;
  rider: AudioWorkletNode | null;
  gate: AudioWorkletNode | null;
  hp: BiquadFilterNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  eq8: AudioWorkletNode | null;
  comp: DynamicsCompressorNode;
  compSat: WaveShaperNode;
  makeup: GainNode;
  deEsser: AudioWorkletNode | null;
  pan: StereoPannerNode;
  vol: GainNode;
  analyser: AnalyserNode;
  sendVerb: GainNode;
  sendDelay: GainNode;
  kind: Track['kind'];
  /** true when the track routes into the backing group bus */
  backing: boolean;
}

interface LiveGraph {
  ctx: BaseAudioContext;
  masterIn: GainNode;
  masterGain: GainNode;
  masterLow: BiquadFilterNode;
  masterMid: BiquadFilterNode;
  masterHigh: BiquadFilterNode;
  masterComp: DynamicsCompressorNode;
  softClip: WaveShaperNode;
  masterLimiter: DynamicsCompressorNode;
  imager: AudioWorkletNode | null;
  analyser: AnalyserNode;
  analyserL: AnalyserNode | null;
  analyserR: AnalyserNode | null;
  group: GroupChain | null;
  tracks: Map<string, TrackChain>;
  sources: AudioBufferSourceNode[];
}

interface GroupChain {
  input: GainNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  comp: DynamicsCompressorNode;
  gain: GainNode;
}

function isBackingTrack(track: Track): boolean {
  return track.role === 'backing' || track.role === 'harmony' || track.kind === 'inst';
}

/** WaveShaper curve: linear (identity) when off, tanh drive + ceiling when on. */
function masterSoftClipCurve(on: boolean, driveDb: number, ceiling: number): Float32Array {
  const points = 2048;
  const curve = new Float32Array(points);
  const g = Math.pow(10, Math.max(0, driveDb) / 20);
  const norm = Math.tanh(g);
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    curve[i] = on ? (Math.tanh(x * g) / norm) * ceiling : x;
  }
  return curve;
}

const IDENTITY_CURVE = masterSoftClipCurve(false, 0, 1);
const FET_DRIVE_CURVE: Float32Array = (() => {
  const c = new Float32Array(2048);
  const k = 1.4;
  for (let i = 0; i < 2048; i++) {
    const x = (i / 2047) * 2 - 1;
    c[i] = Math.tanh(x * k) / k;
  }
  return c;
})();

/** -0.5 dBFS: the take never reaches full scale, so nothing downstream can clip on it. */
export const RECORD_CEILING = 0.944;

/** Master output ceiling (−0.0009 dBFS). Full-scale material passes through untouched. */
export const OUTPUT_CEILING = 0.9999;

export interface MicOptions {
  /** '' or a deviceId from `listInputs()` — an external mic / audio interface on a PC */
  deviceId: string;
  /** true: 에코 제거 · 노이즈 감쇄 · 자동 볼륨을 모두 끈다 (음악 녹음 기본값) */
  studioMode: boolean;
  /** input gain before the limiter, 0.1 – 4 */
  gain: number;
  monitor: boolean;
}

export interface MicStatus {
  label: string;
  deviceId: string;
  sampleRate: number;
  channels: number;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  studioMode: boolean;
}

interface MicSession {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  analyser: AnalyserNode;
  limiter: AudioWorkletNode | null;
  tail: AudioNode;
  monitorGain: GainNode;
  deviceId: string;
  studioMode: boolean;
  status: MicStatus;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  buffers = new Map<string, AudioBuffer>();
  peakCache = new Map<string, Float32Array>();
  pitchCache = new Map<string, Float32Array>();
  /** detected pitch frames per buffer id — used by the free-hand pitch draw line */
  pitchFramesCache = new Map<string, PitchPoint[]>();
  previewId: string | null = null;
  /** loudness block ring for the short-term LUFS meter */
  private loudBlocks: number[] = [];

  private live: LiveGraph | null = null;
  private previewSource: AudioBufferSourceNode | null = null;
  private playing = false;
  private playFrom = 0;
  private playAt = 0;
  private metroTimer: number | null = null;
  private metroNext = 0;
  private metroBeat = 0;
  private metroBpm = 100;
  private metroVol = 0.5;
  private metroBars = 4;
  private mic: MicSession | null = null;
  private micOptions: MicOptions = { deviceId: '', studioMode: true, gain: 1, monitor: false };
  private recTap: AudioWorkletNode | null = null;
  private recWorklet = false;
  private recBlocks: Float32Array[][] = [];
  private recFrames = 0;
  private recChannels = 0;
  private isRecording = false;
  private recorder: MediaRecorder | null = null;
  private recordChunks: BlobPart[] = [];
  private inputPeakHold = 0;
  private inputClip = false;
  /** the first ~250 ms after the mic opens carry a click/pop that is not the user's level */
  private clipIgnoreUntil = 0;
  private workletReady = false;
  private smoothPeak = 0;
  private smoothRms = 0;
  private smoothLufs = -70;
  private smoothTruePeak = -120;

  async ensure(): Promise<AudioContext> {
    if (!this.ctx) {
      const Ctor: typeof AudioContext =
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ?? AudioContext;
      this.ctx = new Ctor({ latencyHint: 'interactive' });
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    await this.ensureWorklet(this.ctx);
    return this.ctx;
  }

  private async ensureWorklet(ctx: BaseAudioContext): Promise<boolean> {
    if (this.workletReady && ctx === this.ctx) return true;
    try {
      await ctx.audioWorklet.addModule(WORKLET_URL);
      if (ctx === this.ctx) this.workletReady = true;
      return true;
    } catch (err) {
      console.warn('Audio worklet unavailable:', err);
      return false;
    }
  }

  private contextSampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  addBuffer(buffer: AudioBuffer, id = uid('buf')): string {
    this.buffers.set(id, buffer);
    return id;
  }

  getBuffer(id: string): AudioBuffer | undefined {
    return this.buffers.get(id);
  }

  hasBuffer(id: string): boolean {
    return this.buffers.has(id);
  }

  async decodeFile(file: File | Blob): Promise<AudioBuffer> {
    const ctx = await this.ensure();
    const ab = await file.arrayBuffer();
    return await ctx.decodeAudioData(ab);
  }

  getPeaks(id: string, bins = 2400): Float32Array | null {
    const buf = this.buffers.get(id);
    if (!buf) return null;
    const key = `${id}:${bins}`;
    const hit = this.peakCache.get(key);
    if (hit) return hit;
    const out = new Float32Array(bins * 2);
    const chans: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
    const step = buf.length / bins;
    for (let b = 0; b < bins; b++) {
      const start = Math.floor(b * step);
      const end = Math.min(buf.length, Math.floor((b + 1) * step));
      let min = 0;
      let max = 0;
      for (let i = start; i < end; i++) {
        let s = 0;
        for (let c = 0; c < chans.length; c++) s += chans[c][i];
        s /= chans.length;
        if (s < min) min = s;
        if (s > max) max = s;
      }
      out[b * 2] = min;
      out[b * 2 + 1] = max;
    }
    this.peakCache.set(key, out);
    return out;
  }

  private correctionCurve(buffer: AudioBuffer, bufferId: string, key: string, scale: ScaleName, strength: number) {
    const cacheKey = `${bufferId}|${key}|${scale}|${Math.round(strength)}`;
    const hit = this.pitchCache.get(cacheKey);
    if (hit) return hit;
    const { ratios } = buildCorrectionCurve(buffer, key, scale, strength);
    this.pitchCache.set(cacheKey, ratios);
    return ratios;
  }

  /* ------------------------------------------------------------- graph */

  private makeImpulse(ctx: BaseAudioContext, seconds = 2.4): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const white = Math.random() * 2 - 1;
        last = last * 0.6 + white * 0.4;
        d[i] = last * Math.pow(1 - t, 2.6) * (c === 0 ? 0.9 : 0.85);
      }
    }
    return buf;
  }

  private buildGraph(
    ctx: BaseAudioContext,
    project: EngineProject,
    opts: { mode: 'live' | 'mix' | 'master'; worklet: boolean; gainDb?: number },
  ): LiveGraph {
    const trackFx = opts.mode === 'master' || (opts.mode === 'live' && !project.master.bypass);
    const masterFx = opts.mode === 'master' || (opts.mode === 'live' && !project.master.bypass);
    const masterIn = ctx.createGain();
    const masterGain = ctx.createGain();
    const gainDb = opts.mode === 'mix' ? 0 : opts.gainDb ?? project.master.gainDb;
    masterGain.gain.value = masterFx ? dbToGain(gainDb) : 1;

    const masterLow = ctx.createBiquadFilter();
    masterLow.type = 'lowshelf';
    masterLow.frequency.value = 120;
    masterLow.gain.value = masterFx ? project.master.eq.low : 0;
    const masterMid = ctx.createBiquadFilter();
    masterMid.type = 'peaking';
    masterMid.frequency.value = 1400;
    masterMid.Q.value = 0.9;
    masterMid.gain.value = masterFx ? project.master.eq.mid : 0;
    const masterHigh = ctx.createBiquadFilter();
    masterHigh.type = 'highshelf';
    masterHigh.frequency.value = 8000;
    masterHigh.gain.value = masterFx ? project.master.eq.high : 0;

    const masterComp = ctx.createDynamicsCompressor();
    const mc = project.master.comp;
    masterComp.threshold.value = masterFx && mc.on ? mc.threshold : 0;
    masterComp.ratio.value = masterFx && mc.on ? mc.ratio : 1;
    masterComp.knee.value = masterFx && mc.on ? 12 : 0;
    masterComp.attack.value = 0.008;
    masterComp.release.value = 0.18;

    // premaster soft clipper (before the look-ahead limiter) — identity curve when off
    const softClip = ctx.createWaveShaper();
    const softClipOn = masterFx && project.master.softClip.on;
    softClip.curve = (softClipOn ? masterSoftClipCurve(true, project.master.softClip.driveDb, 0.97) : IDENTITY_CURVE) as Float32Array<ArrayBuffer>;
    softClip.oversample = 'none';

    const masterLimiter = ctx.createDynamicsCompressor();
    masterLimiter.threshold.value = masterFx && project.master.limiterOn ? project.master.ceilingDb - 1.5 : 0;
    masterLimiter.ratio.value = masterFx && project.master.limiterOn ? 20 : 1;
    masterLimiter.knee.value = 0;
    masterLimiter.attack.value = 0.002;
    masterLimiter.release.value = 0.12;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.4;

    // stereo imager (after the limiter): mid/side width + mono bass; transparent at width 1
    let imager: AudioWorkletNode | null = null;
    if (opts.worklet) {
      try {
        imager = new AudioWorkletNode(ctx, 'stereo-imager', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
        });
        const imgOn = masterFx && project.master.imager.on;
        (imager.parameters.get('width') as AudioParam).value = imgOn ? project.master.imager.width : 1;
        (imager.parameters.get('bassMonoHz') as AudioParam).value = imgOn ? project.master.imager.bassMonoHz : 0;
      } catch {
        imager = null;
      }
    }

    // 마지막 안전장치: 어떤 모드에서도 ±1.0을 넘는 샘플이 스피커나 WAV 로 나가지 않는다.
    // 룩어헤드 리미터는 천장(0.9999) 아래에서 **완전히 선형**이라 정상 음원의 음색·레벨을
    // 건드리지 않고, 천장에 닿는 순간만 게인을 내린다.
    let outLimiter: AudioWorkletNode | null = null;
    if (opts.worklet) {
      try {
        outLimiter = new AudioWorkletNode(ctx, 'record-limiter', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
          processorOptions: { ceiling: OUTPUT_CEILING, lookahead: 0.003 },
        });
        outLimiter.parameters.get('ceiling')?.setValueAtTime(OUTPUT_CEILING, 0);
        outLimiter.parameters.get('lookahead')?.setValueAtTime(0.003, 0);
      } catch {
        outLimiter = null;
      }
    }

    masterIn.connect(masterLow).connect(masterMid).connect(masterHigh).connect(masterComp);
    masterComp.connect(masterGain);
    masterGain.connect(softClip);
    softClip.connect(masterLimiter);
    let afterLimit: AudioNode = masterLimiter;
    if (imager) {
      masterLimiter.connect(imager);
      afterLimit = imager;
    }
    if (outLimiter) {
      afterLimit.connect(outLimiter);
      afterLimit = outLimiter;
    } else {
      const guard = ctx.createWaveShaper();
      guard.curve = softClipCurve(OUTPUT_CEILING, 2048, 0.985) as Float32Array<ArrayBuffer>;
      guard.oversample = 'none';
      afterLimit.connect(guard);
      afterLimit = guard;
    }
    afterLimit.connect(analyser);
    analyser.connect(ctx.destination);

    // L/R analysers for the True Peak / stereo width meter (tapped, not routed to output)
    let analyserL: AnalyserNode | null = null;
    let analyserR: AnalyserNode | null = null;
    try {
      const splitter = ctx.createChannelSplitter(2);
      afterLimit.connect(splitter);
      analyserL = ctx.createAnalyser();
      analyserL.fftSize = 2048;
      analyserL.smoothingTimeConstant = 0.2;
      analyserR = ctx.createAnalyser();
      analyserR.fftSize = 2048;
      analyserR.smoothingTimeConstant = 0.2;
      splitter.connect(analyserL, 0);
      splitter.connect(analyserR, 1);
    } catch {
      analyserL = null;
      analyserR = null;
    }

    const convolver = ctx.createConvolver();
    convolver.buffer = this.makeImpulse(ctx);
    const verbReturn = ctx.createGain();
    verbReturn.gain.value = 0.55;
    convolver.connect(verbReturn).connect(masterIn);

    const delay = ctx.createDelay(1.5);
    delay.delayTime.value = 0.28;
    const delayFeedback = ctx.createGain();
    delayFeedback.gain.value = 0.3;
    const delayReturn = ctx.createGain();
    delayReturn.gain.value = 0.4;
    delay.connect(delayFeedback).connect(delay);
    delay.connect(delayReturn).connect(masterIn);

    // ---- backing vocal group bus (harmony · backing · chorus) -------------------------
    let group: GroupChain | null = null;
    const gfx: GroupFx | undefined = project.groupFx;
    if (gfx && gfx.on && trackFx) {
      const gIn = ctx.createGain();
      const gLow = ctx.createBiquadFilter();
      gLow.type = 'lowshelf';
      gLow.frequency.value = 200;
      gLow.gain.value = gfx.eq.low;
      const gMid = ctx.createBiquadFilter();
      gMid.type = 'peaking';
      gMid.frequency.value = 1800;
      gMid.Q.value = 1;
      gMid.gain.value = gfx.eq.mid;
      const gHigh = ctx.createBiquadFilter();
      gHigh.type = 'highshelf';
      gHigh.frequency.value = 7000;
      gHigh.gain.value = gfx.eq.high;
      const gComp = ctx.createDynamicsCompressor();
      gComp.threshold.value = gfx.comp.on ? gfx.comp.threshold : 0;
      gComp.ratio.value = gfx.comp.on ? gfx.comp.ratio : 1;
      gComp.knee.value = gfx.comp.on ? 10 : 0;
      gComp.attack.value = 0.008;
      gComp.release.value = 0.18;
      const gGain = ctx.createGain();
      gGain.gain.value = dbToGain(gfx.gainDb);
      gIn.connect(gLow).connect(gMid).connect(gHigh).connect(gComp).connect(gGain).connect(masterIn);
      group = { input: gIn, low: gLow, mid: gMid, high: gHigh, comp: gComp, gain: gGain };
    }

    const anySolo = project.tracks.some((t) => t.solo);
    // "그룹만 솔로": when only backing-type tracks are soloed, drop the reverb/delay sends so
    // the group can be auditioned dry (clean) without the space.
    const onlyBackingSolo = anySolo && project.tracks.every((t) => !t.solo || isBackingTrack(t));
    const tracks = new Map<string, TrackChain>();

    for (const track of project.tracks) {
      const fx: TrackFx = track.fx;
      const input = ctx.createGain();
      let head: AudioNode = input;

      // vocal riding (section volume levelling) — a 10 ms dB gain curve from the store
      let rider: AudioWorkletNode | null = null;
      if (trackFx && opts.worklet && fx.rider.on && fx.rider.curve.length) {
        try {
          const curve = new Float32Array(fx.rider.curve);
          rider = new AudioWorkletNode(ctx, 'gain-curve', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            channelCount: 2,
            channelCountMode: 'explicit',
            processorOptions: { curve, hop: 0.01 },
          });
          head.connect(rider);
          head = rider;
        } catch {
          rider = null;
        }
      }

      let gate: AudioWorkletNode | null = null;
      if (trackFx && opts.worklet) {
        try {
          gate = new AudioWorkletNode(ctx, 'noise-gate', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            // 스테레오 보존: 예전에는 [1] 이라 보컬 트랙이 모노로 다운믹스됐다
            // (스테레오로 넓힌 보컬이 콤 필터링으로 얇아지고 좌우가 사라졌다).
            outputChannelCount: [2],
            channelCount: 2,
            channelCountMode: 'explicit',
          });
          const thresh = track.fx.gate.on ? track.fx.gate.threshold : -90;
          (gate.parameters.get('threshold') as AudioParam).value = thresh;
          head.connect(gate);
          head = gate;
        } catch {
          gate = null;
        }
      }

      const hp = ctx.createBiquadFilter();
      // 가공 없는 모드(mix / A/B 원본)에서는 하이패스도 걸지 않는다 — 게인이 0dB인 피킹 필터는
      // 전달함수가 정확히 1이라 파형까지 그대로 통과한다(업로드 파일을 '원본 그대로' 내보낼 때
      // 저역 피크가 0.3dB 깎이던 손실이 없어진다).
      hp.type = trackFx ? 'highpass' : 'peaking';
      hp.gain.value = 0;
      hp.frequency.value = trackFx && track.fx.highpass > 24 ? track.fx.highpass : 20;
      hp.Q.value = 0.7;
      head.connect(hp);
      head = hp;

      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 200;
      low.gain.value = trackFx ? track.fx.eq.low : 0;
      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1800;
      mid.Q.value = 1;
      mid.gain.value = trackFx ? track.fx.eq.mid : 0;
      const high = ctx.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 7000;
      high.gain.value = trackFx ? track.fx.eq.high : 0;
      head.connect(low).connect(mid).connect(high);
      head = high;

      // 8-band dynamic EQ (resonance auto-cut + dynamic control)
      let eq8: AudioWorkletNode | null = null;
      if (trackFx && opts.worklet && fx.eq8.on && fx.eq8.bands.some((b) => b.on)) {
        try {
          eq8 = new AudioWorkletNode(ctx, 'dynamic-eq', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            channelCount: 2,
            channelCountMode: 'explicit',
            processorOptions: { bands: fx.eq8.bands },
          });
          head.connect(eq8);
          head = eq8;
        } catch {
          eq8 = null;
        }
      }

      const comp = ctx.createDynamicsCompressor();
      const tc = track.fx.comp;
      const ctype = tc.type;
      comp.threshold.value = trackFx && tc.on ? tc.threshold : 0;
      comp.ratio.value = trackFx && tc.on ? (ctype === 'fet' ? Math.min(20, tc.ratio * 1.25) : tc.ratio) : 1;
      comp.knee.value = trackFx && tc.on ? (ctype === 'fet' ? 2 : ctype === 'opto' ? 12 : 10) : 0;
      comp.attack.value = ctype === 'fet' ? 0.002 : ctype === 'opto' ? 0.02 : 0.006;
      comp.release.value = ctype === 'fet' ? 0.09 : ctype === 'opto' ? 0.25 : 0.2;
      head.connect(comp);
      head = comp;

      // FET colour: gentle post-comp saturation (identity when not FET)
      const compSat = ctx.createWaveShaper();
      compSat.curve = (trackFx && tc.on && ctype === 'fet' ? FET_DRIVE_CURVE : IDENTITY_CURVE) as Float32Array<ArrayBuffer>;
      compSat.oversample = 'none';
      comp.connect(compSat);
      head = compSat;

      const makeup = ctx.createGain();
      makeup.gain.value = trackFx && tc.on ? dbToGain(tc.makeup) : 1;
      head.connect(makeup);
      head = makeup;

      // de-esser (split band, after the compressor like a vocal chain)
      let deEsser: AudioWorkletNode | null = null;
      if (trackFx && opts.worklet && fx.deEsser.on) {
        try {
          deEsser = new AudioWorkletNode(ctx, 'de-esser', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            channelCount: 2,
            channelCountMode: 'explicit',
            processorOptions: { freq: fx.deEsser.freq, ratio: 4 },
          });
          (deEsser.parameters.get('threshold') as AudioParam).value = fx.deEsser.threshold;
          (deEsser.parameters.get('amount') as AudioParam).value = fx.deEsser.amount;
          head.connect(deEsser);
          head = deEsser;
        } catch {
          deEsser = null;
        }
      }

      const pan = ctx.createStereoPanner();
      pan.pan.value = trackFx ? track.pan : 0;
      head.connect(pan);

      const vol = ctx.createGain();
      const audible = !track.mute && (!anySolo || track.solo);
      vol.gain.value = (trackFx ? track.volume : 1) * (audible ? 1 : 0);
      pan.connect(vol);

      const analyserNode = ctx.createAnalyser();
      analyserNode.fftSize = 512;
      vol.connect(analyserNode);
      const backing = !!group && isBackingTrack(track);
      if (backing && group) vol.connect(group.input);
      else vol.connect(masterIn);

      const sendVerb = ctx.createGain();
      sendVerb.gain.value = trackFx ? (onlyBackingSolo ? 0 : track.fx.reverb) : 0;
      const sendDelay = ctx.createGain();
      sendDelay.gain.value = trackFx ? (onlyBackingSolo ? 0 : track.fx.delay) : 0;
      vol.connect(sendVerb).connect(convolver);
      vol.connect(sendDelay).connect(delay);

      // custom slot: user impulse response / tone-shaping preset (parallel wet path)
      if (trackFx && fx.custom.on && fx.custom.irBufferId) {
        const ir = this.buffers.get(fx.custom.irBufferId);
        if (ir) {
          const cLow = ctx.createBiquadFilter();
          cLow.type = 'lowshelf';
          cLow.frequency.value = 200;
          cLow.gain.value = fx.custom.tone.low;
          const cMid = ctx.createBiquadFilter();
          cMid.type = 'peaking';
          cMid.frequency.value = 1800;
          cMid.Q.value = 1;
          cMid.gain.value = fx.custom.tone.mid;
          const cHigh = ctx.createBiquadFilter();
          cHigh.type = 'highshelf';
          cHigh.frequency.value = 7000;
          cHigh.gain.value = fx.custom.tone.high;
          const conv = ctx.createConvolver();
          conv.buffer = ir;
          const cMix = ctx.createGain();
          cMix.gain.value = fx.custom.mix;
          vol.connect(cLow).connect(cMid).connect(cHigh).connect(conv).connect(cMix);
          if (backing && group) cMix.connect(group.input);
          else cMix.connect(masterIn);
        }
      }

      tracks.set(track.id, {
        input,
        rider,
        gate,
        hp,
        low,
        mid,
        high,
        eq8,
        comp,
        compSat,
        makeup,
        deEsser,
        pan,
        vol,
        analyser: analyserNode,
        sendVerb,
        sendDelay,
        kind: track.kind,
        backing,
      });
    }

    return {
      ctx,
      masterIn,
      masterGain,
      masterLow,
      masterMid,
      masterHigh,
      masterComp,
      softClip,
      masterLimiter,
      imager,
      analyser,
      analyserL,
      analyserR,
      group,
      tracks,
      sources: [],
    };
  }

  private scheduleClips(graph: LiveGraph, project: EngineProject, from: number, when: number): void {
    const ctx = graph.ctx;
    const pitchCfg = project.master.pitch;
    const pitchOn = pitchCfg.on && pitchCfg.strength > 0;
    const needsShift = (track: Track, clip: Clip) => {
      const speed = clip.speed ?? 1;
      return (
        (pitchOn && track.kind === 'vocal') ||
        Math.abs(clip.pitchSemis ?? 0) > 0 ||
        Math.abs(clip.pitchCents ?? 0) > 0 ||
        Math.abs(speed - 1) > 1e-3 ||
        Math.abs(clip.formant ?? 0) >= 0.05 ||
        (clip.pitchSegments ?? []).some((s) => Math.abs(s.cents) >= 1) ||
        (clip.tuneNotes ?? []).some((n) => n.semis !== 0 || n.cents !== 0) ||
        (clip.pitchDraw ?? []).length >= 2
      );
    };
    const anyShift = project.tracks.some((t) => t.clips.some((c) => needsShift(t, c)));
    const compDelay = anyShift ? 0.02 : 0;
    let compDelayNode: DelayNode | null = null;
    if (compDelay > 0) {
      compDelayNode = ctx.createDelay(0.2);
      compDelayNode.delayTime.value = compDelay;
    }

    for (const track of project.tracks) {
      const chain = graph.tracks.get(track.id);
      if (!chain) continue;
      for (const clip of track.clips) {
        const buffer = this.buffers.get(clip.bufferId);
        if (!buffer) continue;
        // stereo doubler clips play their rendered L/R double take instead of the dry buffer
        const playBuffer = clip.stereoDouble && clip.doubledBufferId ? this.buffers.get(clip.doubledBufferId) ?? buffer : buffer;
        const speed = clamp(clip.speed ?? 1, 0.5, 2);
        const usePitch = needsShift(track, clip);
        const relStart = clip.start - from;
        const skip = Math.max(0, from - clip.start); // timeline seconds skipped
        const bufStart = clip.offset + skip * speed;
        const dur = Math.min(clip.duration - skip, (playBuffer.duration - bufStart) / speed);
        if (dur <= 0.012) continue;
        const t0 = when + Math.max(0, relStart);
        const src = ctx.createBufferSource();
        src.buffer = playBuffer;
        src.playbackRate.value = speed;
        const clipGain = ctx.createGain();
        const g = clip.gain;
        const fadeIn = Math.min(clip.fadeIn, dur * 0.5);
        const fadeOut = Math.min(clip.fadeOut, dur * 0.5);
        clipGain.gain.setValueAtTime(fadeIn > 0.001 ? 0.0001 : g, t0);
        if (fadeIn > 0.001) clipGain.gain.linearRampToValueAtTime(g, t0 + fadeIn);
        else clipGain.gain.setValueAtTime(g, t0);
        if (fadeOut > 0.001) {
          clipGain.gain.setValueAtTime(g, t0 + dur - fadeOut);
          clipGain.gain.linearRampToValueAtTime(0.0001, t0 + dur);
        }
        src.connect(clipGain);
        let tail: AudioNode = clipGain;
        if (usePitch) {
          const curve = this.clipCurve(buffer, clip, track, bufStart, dur, speed, pitchOn ? pitchCfg : null);
          try {
            const shifter = new AudioWorkletNode(ctx, 'pitch-shifter', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              // 스테레오 유지: 두 채널이 같은 그레인 위상을 공유해 위상이 틀어지지 않는다
              outputChannelCount: [2],
              channelCount: 2,
              channelCountMode: 'explicit',
              processorOptions: { ratios: curve, hop: 0.01, offset: 0 },
            });
            shifter.port.postMessage({ type: 'curve', ratios: curve, hop: 0.01, offset: 0 });
            tail.connect(shifter);
            tail = shifter;
            // formant shift (Mira Formant) follows the pitch shifter per clip
            if (Math.abs(clip.formant ?? 0) >= 0.05) {
              try {
                const formant = new AudioWorkletNode(ctx, 'formant-shifter', {
                  numberOfInputs: 1,
                  numberOfOutputs: 1,
                  outputChannelCount: [2],
                  channelCount: 2,
                  channelCountMode: 'explicit',
                  processorOptions: { semis: clip.formant },
                });
                tail.connect(formant);
                tail = formant;
              } catch {
                /* keep pitch only */
              }
            }
          } catch {
            /* keep dry */
          }
        } else if (compDelayNode) {
          tail.connect(compDelayNode);
          compDelayNode.connect(chain.input);
          src.start(t0, bufStart, dur * speed);
          graph.sources.push(src);
          continue;
        }
        tail.connect(chain.input);
        src.start(t0, bufStart, dur * speed);
        graph.sources.push(src);
      }
    }
  }

  /**
   * Ratio curve (10 ms steps over the audible part of a clip) combining the automatic
   * correction curve, the manual semitone/cent transpose, section offsets and the
   * inverse of the clip speed so time-stretching keeps the pitch.
   */
  private clipCurve(
    buffer: AudioBuffer,
    clip: Clip,
    track: Track,
    bufStart: number,
    timelineDur: number,
    speed: number,
    pitch: { key: string; scale: ScaleName; strength: number } | null,
  ): Float32Array {
    const manualCents = (clip.pitchSemis ?? 0) * 100 + (clip.pitchCents ?? 0);
    const segments = clip.pitchSegments ?? [];
    const base =
      pitch && track.kind === 'vocal'
        ? this.correctionCurve(buffer, clip.bufferId, pitch.key, pitch.scale, pitch.strength)
        : null;
    const steps = Math.max(2, Math.ceil(timelineDur / 0.01) + 2);
    const out = new Float32Array(steps);
    const tuneCents = this.tuneOffsetCurve(clip, steps);
    // free-hand pitch line: where the user drew a curve, the voice follows the drawn line
    const drawRaw = clip.pitchDraw && clip.pitchDraw.length >= 2 ? [...clip.pitchDraw].sort((a, b) => a.t - b.t) : null;
    const drawFrames = drawRaw ? this.getPitchFrames(clip.bufferId, buffer) : null;
    for (let i = 0; i < steps; i++) {
      const local = i * 0.01;
      const bt = bufStart + local * speed;
      let r = 1;
      let cents = manualCents;
      let drawCents: number | null = null;
      if (drawRaw && drawFrames && drawFrames.length && local >= drawRaw[0].t && local <= drawRaw[drawRaw.length - 1].t) {
        let target = drawRaw[drawRaw.length - 1].midi;
        for (let k = 0; k < drawRaw.length - 1; k++) {
          const a = drawRaw[k];
          const b = drawRaw[k + 1];
          if (local >= a.t && local <= b.t) {
            const f = b.t - a.t > 1e-6 ? (local - a.t) / (b.t - a.t) : 0;
            target = a.midi + (b.midi - a.midi) * f;
            break;
          }
        }
        const det = pitchFrameAt(drawFrames, bt);
        if (det && det.clarity > 0.45 && det.freq > 0) {
          drawCents = clamp((target - det.midi) * 100, -1200, 1200);
        }
      }
      if (drawCents !== null) {
        // drawn pitch overrides the automatic correction and blob offsets in its range
        cents = manualCents + drawCents;
      } else {
        if (base && base.length) {
          const x = bt / 0.01;
          const j = Math.max(0, Math.min(base.length - 1, Math.floor(x)));
          const j2 = Math.min(base.length - 1, j + 1);
          const f = Math.max(0, Math.min(1, x - j));
          r = base[j] * (1 - f) + base[j2] * f;
        }
        for (const s of segments) if (local >= s.start && local < s.end) cents += s.cents;
        cents += tuneCents[i];
      }
      out[i] = r * Math.pow(2, cents / 1200) / speed;
    }
    return out;
  }

  private getPitchFrames(bufferId: string, buffer: AudioBuffer): PitchPoint[] {
    let frames = this.pitchFramesCache.get(bufferId);
    if (!frames) {
      try {
        frames = trackPitchPcm(pcmFromAudioBuffer(buffer));
      } catch {
        frames = [];
      }
      this.pitchFramesCache.set(bufferId, frames);
    }
    return frames;
  }

  /**
   * Per-10ms cents curve produced by the graphic tune editor. Each syllable blob shifts only
   * its **body** (bodyStart..bodyEnd) when those fields exist — the attack and tail stay
   * untouched so the natural expression of the word is preserved (자연스러움/몸통 튠).
   * Older notes without body fields apply to the full start..end range.
   */
  private tuneOffsetCurve(clip: Clip, steps: number): Float32Array {
    const notes = clip.tuneNotes;
    const curve = new Float32Array(steps);
    const mask = new Uint8Array(steps);
    if (!notes || !notes.length) return curve;
    let any = false;
    for (const n of notes) {
      const cents = n.semis * 100 + n.cents;
      if (!cents) continue;
      any = true;
      const hasBody = typeof n.bodyStart === 'number' && typeof n.bodyEnd === 'number' && (n.bodyEnd as number) - (n.bodyStart as number) >= 0.03;
      const bs = hasBody ? (n.bodyStart as number) : n.start;
      const be = hasBody ? (n.bodyEnd as number) : n.end;
      const from = Math.max(0, Math.ceil(bs / 0.01));
      const to = Math.min(steps - 1, Math.floor(be / 0.01));
      for (let k = from; k <= to; k++) {
        curve[k] = cents;
        mask[k] = 1;
      }
    }
    if (!any) return curve;
    const tmp = new Float32Array(steps);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < steps; i++) {
        const a = curve[Math.max(0, i - 1)];
        const b = curve[i];
        const c = curve[Math.min(steps - 1, i + 1)];
        tmp[i] = a * 0.25 + b * 0.5 + c * 0.25;
      }
      curve.set(tmp);
    }
    // zero everything outside the bodies → attack & tail are bit-for-bit untouched
    for (let i = 0; i < steps; i++) if (!mask[i]) curve[i] = 0;
    return curve;
  }

  /* ------------------------------------------------------------ transport */

  async play(project: EngineProject, from: number): Promise<void> {
    const ctx = await this.ensure();
    this.stopSources();
    this.loudBlocks = [];
    this.smoothTruePeak = -120;
    const workletOk = this.workletReady;
    const when = ctx.currentTime + 0.08;
    const graph = this.buildGraph(ctx, project, { mode: 'live', worklet: workletOk });
    this.scheduleClips(graph, project, from, when);
    this.live = graph;
    this.playFrom = from;
    this.playAt = when;
    this.playing = true;
  }

  private stopSources(): void {
    if (this.live) {
      for (const s of this.live.sources) {
        try {
          s.stop();
        } catch {
          /* already stopped */
        }
      }
      try {
        this.live.masterIn.disconnect();
      } catch {
        /* noop */
      }
      this.live = null;
    }
    this.playing = false;
  }

  stop(): void {
    this.stopSources();
    this.playFrom = 0;
    this.playAt = 0;
  }

  pause(): number {
    const pos = this.getPlayhead();
    this.stopSources();
    this.playFrom = pos;
    return pos;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** 마지막 출력단 analyser — 테스트가 스피커로 나가는 실제 소리를 녹음해 검사한다. */
  get liveOutput(): AnalyserNode | null {
    return this.live?.analyser ?? null;
  }

  getPlayhead(): number {
    if (!this.playing || !this.ctx) return this.playFrom;
    return this.playFrom + Math.max(0, this.ctx.currentTime - this.playAt);
  }

  applyProject(project: EngineProject): void {
    const graph = this.live;
    if (!graph || !this.ctx) return;
    const now = this.ctx.currentTime;
    const anySolo = project.tracks.some((t) => t.solo);
    const onlyBackingSolo = anySolo && project.tracks.every((t) => !t.solo || isBackingTrack(t));
    const bypass = project.master.bypass;
    for (const track of project.tracks) {
      const chain = graph.tracks.get(track.id);
      if (!chain) continue;
      const audible = !track.mute && (!anySolo || track.solo);
      const fx = !bypass;
      chain.vol.gain.setTargetAtTime(track.volume * (audible ? 1 : 0), now, 0.02);
      chain.pan.pan.setTargetAtTime(fx ? track.pan : 0, now, 0.02);
      chain.low.gain.setTargetAtTime(fx ? track.fx.eq.low : 0, now, 0.03);
      chain.mid.gain.setTargetAtTime(fx ? track.fx.eq.mid : 0, now, 0.03);
      chain.high.gain.setTargetAtTime(fx ? track.fx.eq.high : 0, now, 0.03);
      chain.hp.type = fx ? 'highpass' : 'peaking';
      chain.hp.gain.setTargetAtTime(0, now, 0.03);
      chain.hp.frequency.setTargetAtTime(fx && track.fx.highpass > 24 ? track.fx.highpass : 20, now, 0.03);
      const tc = track.fx.comp;
      const ctype = tc.type;
      chain.comp.threshold.setTargetAtTime(fx && tc.on ? tc.threshold : 0, now, 0.03);
      chain.comp.ratio.setTargetAtTime(fx && tc.on ? (ctype === 'fet' ? Math.min(20, tc.ratio * 1.25) : tc.ratio) : 1, now, 0.03);
      chain.comp.knee.setTargetAtTime(fx && tc.on ? (ctype === 'fet' ? 2 : ctype === 'opto' ? 12 : 10) : 0, now, 0.03);
      chain.comp.attack.setTargetAtTime(ctype === 'fet' ? 0.002 : ctype === 'opto' ? 0.02 : 0.006, now, 0.03);
      chain.comp.release.setTargetAtTime(ctype === 'fet' ? 0.09 : ctype === 'opto' ? 0.25 : 0.2, now, 0.03);
      chain.makeup.gain.setTargetAtTime(fx && tc.on ? dbToGain(tc.makeup) : 1, now, 0.03);
      chain.compSat.curve = (fx && tc.on && ctype === 'fet' ? FET_DRIVE_CURVE : IDENTITY_CURVE) as Float32Array<ArrayBuffer>;
      if (chain.eq8) {
        try {
          chain.eq8.port.postMessage({ type: 'bands', bands: fx && track.fx.eq8.on ? track.fx.eq8.bands : [] });
        } catch {
          /* port closed */
        }
      }
      if (chain.deEsser) {
        const pT = chain.deEsser.parameters.get('threshold');
        const pA = chain.deEsser.parameters.get('amount');
        pT?.setTargetAtTime(fx ? track.fx.deEsser.threshold : 0, now, 0.03);
        pA?.setTargetAtTime(fx ? track.fx.deEsser.amount : 0, now, 0.03);
        try {
          chain.deEsser.port.postMessage({ type: 'config', freq: track.fx.deEsser.freq, ratio: 4 });
        } catch {
          /* port closed */
        }
      }
      chain.sendVerb.gain.setTargetAtTime(fx ? (onlyBackingSolo ? 0 : track.fx.reverb) : 0, now, 0.05);
      chain.sendDelay.gain.setTargetAtTime(fx ? (onlyBackingSolo ? 0 : track.fx.delay) : 0, now, 0.05);
      if (chain.gate) {
        const p = chain.gate.parameters.get('threshold');
        if (p) p.setTargetAtTime(fx && track.fx.gate.on ? track.fx.gate.threshold : -90, now, 0.03);
      }
    }
    const m = project.master;
    graph.masterGain.gain.setTargetAtTime(bypass ? 1 : dbToGain(m.gainDb), now, 0.03);
    graph.masterLow.gain.setTargetAtTime(bypass ? 0 : m.eq.low, now, 0.05);
    graph.masterMid.gain.setTargetAtTime(bypass ? 0 : m.eq.mid, now, 0.05);
    graph.masterHigh.gain.setTargetAtTime(bypass ? 0 : m.eq.high, now, 0.05);
    graph.masterComp.threshold.setTargetAtTime(!bypass && m.comp.on ? m.comp.threshold : 0, now, 0.05);
    graph.masterComp.ratio.setTargetAtTime(!bypass && m.comp.on ? m.comp.ratio : 1, now, 0.05);
    graph.masterComp.knee.setTargetAtTime(!bypass && m.comp.on ? 12 : 0, now, 0.05);
    graph.masterLimiter.threshold.setTargetAtTime(!bypass && m.limiterOn ? m.ceilingDb - 1.5 : 0, now, 0.05);
    graph.masterLimiter.ratio.setTargetAtTime(!bypass && m.limiterOn ? 20 : 1, now, 0.05);
    graph.softClip.curve = (!bypass && m.softClip.on
      ? masterSoftClipCurve(true, m.softClip.driveDb, 0.97)
      : IDENTITY_CURVE) as Float32Array<ArrayBuffer>;
    if (graph.imager) {
      graph.imager.parameters.get('width')?.setTargetAtTime(!bypass && m.imager.on ? m.imager.width : 1, now, 0.05);
      graph.imager.parameters.get('bassMonoHz')?.setTargetAtTime(!bypass && m.imager.on ? m.imager.bassMonoHz : 0, now, 0.05);
    }
    if (graph.group && project.groupFx) {
      const g = project.groupFx;
      graph.group.low.gain.setTargetAtTime(bypass ? 0 : g.eq.low, now, 0.05);
      graph.group.mid.gain.setTargetAtTime(bypass ? 0 : g.eq.mid, now, 0.05);
      graph.group.high.gain.setTargetAtTime(bypass ? 0 : g.eq.high, now, 0.05);
      graph.group.comp.threshold.setTargetAtTime(!bypass && g.comp.on ? g.comp.threshold : 0, now, 0.05);
      graph.group.comp.ratio.setTargetAtTime(!bypass && g.comp.on ? g.comp.ratio : 1, now, 0.05);
      graph.group.gain.gain.setTargetAtTime(bypass ? 1 : dbToGain(g.gainDb), now, 0.05);
    }
  }

  /* ---------------------------------------------------------------- meters */

  getTrackLevel(id: string): number {
    const chain = this.live?.tracks.get(id);
    if (!chain) return 0;
    const data = new Float32Array(chain.analyser.fftSize);
    chain.analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / data.length);
    const db = 20 * Math.log10(Math.max(rms, 1e-5));
    return clamp((db + 60) / 60, 0, 1);
  }

  getMasterScope(): Float32Array | null {
    const graph = this.live;
    if (!graph) return null;
    const data = new Float32Array(graph.analyser.fftSize);
    graph.analyser.getFloatTimeDomainData(data);
    return data;
  }

  getMasterMeters(): MeterData {
    const graph = this.live;
    if (!graph) {
      this.smoothPeak *= 0.85;
      this.smoothRms *= 0.85;
      this.smoothTruePeak = -120;
      this.loudBlocks = [];
      return {
        peakDb: -60,
        rmsDb: -60,
        lufs: -70,
        truePeakDb: -120,
        shortTermLufs: -70,
        integratedLufs: -70,
        stereoWidth: 0,
        stereoCorr: 1,
      };
    }
    const data = new Float32Array(graph.analyser.fftSize);
    graph.analyser.getFloatTimeDomainData(data);
    let peak = 0;
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
      sum += data[i] * data[i];
    }
    const peakDb = 20 * Math.log10(Math.max(peak, 1e-6));
    const rms = Math.sqrt(sum / data.length);
    const rmsDb = 20 * Math.log10(Math.max(rms, 1e-6));
    // momentary loudness: K-weighted RMS of the same window
    const msK = meanSquareKWeighted(data, this.contextSampleRate());
    const lufs = -0.691 + 10 * Math.log10(Math.max(msK, 1e-12));
    this.smoothPeak = Math.max(peakDb, this.smoothPeak - 0.8);
    this.smoothRms = this.smoothRms * 0.6 + rmsDb * 0.4;
    this.smoothLufs = this.smoothLufs * 0.7 + lufs * 0.3;
    // true peak of the output window (4× oversampled estimate)
    const tp = truePeakDbOfWindow(data);
    this.smoothTruePeak = Math.max(tp, this.smoothTruePeak - 0.6);
    // short-term (≈ 3 s) and integrated loudness from 0.4 s block energies
    if (msK > 1e-10) {
      this.loudBlocks.push(msK);
      if (this.loudBlocks.length > 900) this.loudBlocks.shift();
    }
    const recent = this.loudBlocks.slice(-28);
    const stMean = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : 0;
    const shortTermLufs = stMean > 0 ? -0.691 + 10 * Math.log10(stMean) : -70;
    let integratedLufs = -70;
    if (this.loudBlocks.length) {
      const allMean = this.loudBlocks.reduce((a, b) => a + b, 0) / this.loudBlocks.length;
      const gate = -0.691 + 10 * Math.log10(allMean) - 10;
      const gated = this.loudBlocks.filter((z) => -0.691 + 10 * Math.log10(Math.max(z, 1e-12)) > gate);
      const gm = gated.length ? gated.reduce((a, b) => a + b, 0) / gated.length : allMean;
      integratedLufs = gm > 0 ? -0.691 + 10 * Math.log10(gm) : -70;
    }
    // stereo width / L-R correlation from the split analysers
    let stereoWidth = 0;
    let stereoCorr = 1;
    if (graph.analyserL && graph.analyserR) {
      const dl = new Float32Array(graph.analyserL.fftSize);
      const dr = new Float32Array(graph.analyserR.fftSize);
      graph.analyserL.getFloatTimeDomainData(dl);
      graph.analyserR.getFloatTimeDomainData(dr);
      let ll = 0;
      let rr = 0;
      let lr = 0;
      let mid = 0;
      let side = 0;
      for (let i = 0; i < dl.length; i++) {
        ll += dl[i] * dl[i];
        rr += dr[i] * dr[i];
        lr += dl[i] * dr[i];
        const m = (dl[i] + dr[i]) * 0.5;
        const sd = (dl[i] - dr[i]) * 0.5;
        mid += m * m;
        side += sd * sd;
      }
      stereoCorr = lr / Math.sqrt(ll * rr + 1e-12);
      stereoWidth = clamp(Math.sqrt(side / Math.max(mid + side, 1e-12)) * 1.8, 0, 1.5);
    }
    return {
      peakDb: this.smoothPeak,
      rmsDb: this.smoothRms,
      lufs: this.smoothLufs,
      truePeakDb: this.smoothTruePeak,
      shortTermLufs,
      integratedLufs,
      stereoWidth,
      stereoCorr,
    };
  }

  /* ------------------------------------------------------------- metronome */

  startMetronome(bpm: number, volume: number, beatsPerBar = 4): void {
    this.stopMetronome();
    const ctx = this.ctx;
    if (!ctx) return;
    this.metroBpm = bpm;
    this.metroVol = volume;
    this.metroBars = beatsPerBar;
    this.metroBeat = 0;
    this.metroNext = ctx.currentTime + 0.12;
    const tick = () => {
      if (!this.ctx) return;
      while (this.metroNext < this.ctx.currentTime + 0.2) {
        const accent = this.metroBeat % this.metroBars === 0;
        this.click(this.metroNext, accent);
        this.metroNext += 60 / this.metroBpm;
        this.metroBeat++;
      }
    };
    tick();
    this.metroTimer = window.setInterval(tick, 40);
  }

  private click(at: number, accent: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = accent ? 1760 : 1180;
    const v = this.metroVol * (accent ? 0.32 : 0.18);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(v, at + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.055);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.07);
  }

  stopMetronome(): void {
    if (this.metroTimer !== null) {
      window.clearInterval(this.metroTimer);
      this.metroTimer = null;
    }
  }

  setMetronomeBpm(bpm: number): void {
    this.metroBpm = bpm;
  }

  /* ------------------------------------------------------------ recording */

  /**
   * Microphone session. The input is opened once and reused for level check, recording and
   * monitoring, so the chain is always the same one the user hears and the file receives:
   *
   *   mic → 입력 게인 → (미터) ─┐
   *                    └→ 리미터 → 녹음 탭(PCM) · 모니터
   *
   * Nothing is recorded through a lossy codec any more: the take is captured as raw float
   * samples at the audio context rate and written straight to a WAV, so the header, the sample
   * rate and the waveform always agree with what the microphone produced.
   */
  async openMic(opts: Partial<MicOptions> = {}): Promise<MicStatus> {
    const ctx = await this.ensure();
    this.micOptions = { ...this.micOptions, ...opts };
    const want = this.micOptions;
    if (this.mic) {
      if (this.mic.deviceId === (want.deviceId ?? '') && this.mic.studioMode === want.studioMode) {
        this.setInputGain(want.gain);
        this.setMonitor(!!want.monitor);
        return this.mic.status;
      }
      this.closeMic();
    }
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저에서는 마이크를 사용할 수 없습니다.');

    // 음악 녹음용 제약: 브라우저의 통화용 DSP(에코 제거·노이즈 감쇄·자동 볼륨)는 외부 마이크의
    // 소리를 찌그러뜨리므로 기본값은 "스튜디오 모드"(모두 끔)다. 스튜디오 모드를 끄면 통화용
    // 처리를 그대로 쓴다(스피커로 모니터링할 때의 하울링 방지용).
    const studio = want.studioMode !== false;
    const audio: MediaTrackConstraints = studio
      ? {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 1 },
        }
      : { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (want.deviceId) audio.deviceId = { exact: want.deviceId };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio });
    } catch (err) {
      // a remembered device that is now unplugged must not lock the user out of the mic
      if (want.deviceId) {
        delete audio.deviceId;
        stream = await navigator.mediaDevices.getUserMedia({ audio });
      } else {
        throw err;
      }
    }
    const track = stream.getAudioTracks()[0] ?? null;
    const settings = (track?.getSettings?.() ?? {}) as MediaTrackSettings & {
      echoCancellation?: boolean;
      noiseSuppression?: boolean;
      autoGainControl?: boolean;
    };
    const source = ctx.createMediaStreamSource(stream);

    const gain = ctx.createGain();
    gain.gain.value = clamp(want.gain ?? 1, 0.1, 4);
    source.connect(gain);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    gain.connect(analyser); // 미터는 리미터 앞단: 입력이 실제로 얼마나 뜨거운지 보여 준다

    let limiter: AudioWorkletNode | null = null;
    const workletOk = await this.ensureWorklet(ctx);
    if (workletOk) {
      try {
        limiter = new AudioWorkletNode(ctx, 'record-limiter', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'max',
          processorOptions: { ceiling: RECORD_CEILING },
        });
      } catch {
        limiter = null;
      }
    }
    let tail: AudioNode;
    if (limiter) {
      gain.connect(limiter);
      tail = limiter;
    } else {
      // 폴백: WaveShaper 소프트 클리핑 + 컴프레서 (Worklet 을 못 쓰는 브라우저)
      const shaper = ctx.createWaveShaper();
      shaper.curve = softClipCurve(RECORD_CEILING) as Float32Array<ArrayBuffer>;
      shaper.oversample = '4x';
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = dbFromLin(RECORD_CEILING) - 3;
      comp.ratio.value = 20;
      comp.knee.value = 3;
      comp.attack.value = 0.001;
      comp.release.value = 0.1;
      gain.connect(comp).connect(shaper);
      tail = shaper;
    }

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = 0;
    const monitorComp = ctx.createDynamicsCompressor(); // 하울링/귀 보호
    monitorComp.threshold.value = -12;
    monitorComp.ratio.value = 8;
    monitorComp.attack.value = 0.002;
    monitorComp.release.value = 0.15;
    tail.connect(monitorComp).connect(monitorGain).connect(ctx.destination);

    this.mic = {
      stream,
      source,
      gain,
      analyser,
      limiter,
      tail,
      monitorGain,
      deviceId: want.deviceId ?? '',
      studioMode: studio,
      status: {
        label: track?.label ?? '',
        deviceId: settings.deviceId ?? '',
        sampleRate: ctx.sampleRate,
        channels: settings.channelCount ?? track?.getSettings?.().channelCount ?? 1,
        echoCancellation: settings.echoCancellation ?? null,
        noiseSuppression: settings.noiseSuppression ?? null,
        autoGainControl: settings.autoGainControl ?? null,
        studioMode: studio,
      },
    };
    this.clipIgnoreUntil = performance.now() + 250;
    this.setMonitor(!!want.monitor);
    return this.mic.status;
  }

  get micStatus(): MicStatus | null {
    return this.mic?.status ?? null;
  }

  get micOpen(): boolean {
    return this.mic !== null;
  }

  async listInputs(): Promise<{ deviceId: string; label: string }[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `입력 ${i + 1}` }));
  }

  setInputGain(value: number): void {
    const gain = clamp(value, 0.1, 4);
    this.micOptions = { ...this.micOptions, gain };
    if (this.mic) this.mic.gain.gain.setTargetAtTime(gain, this.ctx?.currentTime ?? 0, 0.01);
  }

  get inputGain(): number {
    return this.micOptions.gain;
  }

  setMonitor(on: boolean): void {
    this.micOptions = { ...this.micOptions, monitor: on };
    if (!this.mic) return;
    this.mic.monitorGain.gain.setTargetAtTime(on ? 0.85 : 0, this.ctx?.currentTime ?? 0, 0.02);
  }

  closeMic(): void {
    const mic = this.mic;
    this.mic = null;
    if (!mic) return;
    try {
      mic.stream.getTracks().forEach((t) => t.stop());
    } catch {
      /* noop */
    }
    for (const node of [mic.source, mic.gain, mic.analyser, mic.limiter, mic.tail, mic.monitorGain]) {
      try {
        node?.disconnect();
      } catch {
        /* noop */
      }
    }
  }

  /** 모니터 출력 게인(0 = 꺼짐) — 기본값이 꺼짐인지 테스트가 확인한다. */
  get monitorLevel(): number {
    return this.mic?.monitorGain.gain.value ?? 0;
  }

  /** 리미터(또는 폴백 보호단)가 실제로 물려 있는지. */
  get limiterActive(): boolean {
    return !!this.mic?.limiter;
  }

  /** Peak of the signal going into the limiter, so a hot external mic is visible before the take. */
  getInputPeak(): { peak: number; db: number; clipped: boolean } {
    const mic = this.mic;
    if (!mic) return { peak: 0, db: -120, clipped: false };
    const warming = performance.now() < this.clipIgnoreUntil;
    const data = new Float32Array(mic.analyser.fftSize);
    mic.analyser.getFloatTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
    }
    this.inputPeakHold = Math.max(peak, this.inputPeakHold * 0.92);
    if (!warming && peak >= 0.99) this.inputClip = true;
    return {
      peak: this.inputPeakHold,
      db: 20 * Math.log10(Math.max(peak, 1e-5)),
      clipped: this.inputClip || (!warming && peak >= 0.99),
    };
  }

  /**
   * Watches the input for ~1.4 s and sets the gain so the loudest moment lands near `target`
   * (−6 dBFS by default). A hot external mic/interface is back in the safe zone in one click.
   */
  async autoInputGain(target = 0.5): Promise<number> {
    const mic = this.mic;
    if (!mic) return this.micOptions.gain;
    const data = new Float32Array(mic.analyser.fftSize);
    let peak = 0;
    const until = performance.now() + 1400;
    while (performance.now() < until) {
      mic.analyser.getFloatTimeDomainData(data);
      for (let i = 0; i < data.length; i++) {
        const a = Math.abs(data[i]);
        if (a > peak) peak = a;
      }
      await new Promise((r) => window.setTimeout(r, 60));
    }
    const current = this.micOptions.gain;
    if (peak < 1e-4) return current;
    const next = clamp(current * (target / peak), 0.2, 2);
    this.setInputGain(Number(next.toFixed(2)));
    this.resetInputClip();
    return this.micOptions.gain;
  }

  resetInputClip(): void {
    this.inputClip = false;
    this.inputPeakHold = 0;
    this.clipIgnoreUntil = Math.max(this.clipIgnoreUntil, performance.now() + 150);
  }

  getInputLevel(): number {
    const { db } = this.getInputPeak();
    return clamp((db + 60) / 60, 0, 1);
  }

  async startRecording(opts: Partial<MicOptions> = {}): Promise<MicStatus> {
    const ctx = await this.ensure();
    const status = await this.openMic({ ...opts, monitor: opts.monitor ?? this.micOptions.monitor });
    this.resetInputClip();
    this.recBlocks = [];
    this.recFrames = 0;
    this.recChannels = 0;
    const mic = this.mic!;

    // 1순위: 리미터 뒤의 원음(float)을 그대로 받아 PCM 테이크로 만든다 (코덱·클램프 없음)
    if (mic.limiter) {
      try {
        const tap = new AudioWorkletNode(ctx, 'record-tap', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          channelCountMode: 'max',
          processorOptions: { blockFrames: Math.round(ctx.sampleRate * 0.085) },
        });
        tap.port.onmessage = (event) => {
          const d = event.data || {};
          if (d.type !== 'block' || !d.ch) return;
          const chans = d.ch as Float32Array[];
          this.recBlocks.push(chans);
          this.recChannels = Math.max(this.recChannels, chans.length);
          this.recFrames += d.frames as number;
        };
        mic.tail.connect(tap);
        this.recTap = tap;
        this.recWorklet = true;
        this.isRecording = true;
        return status;
      } catch (err) {
        console.warn('record-tap unavailable, falling back to MediaRecorder:', err);
        this.recTap = null;
        this.recWorklet = false;
      }
    }

    // 폴백: MediaRecorder (리미터 뒤단이므로 0 dBFS 클램프는 이미 막혀 있다)
    const dest = ctx.createMediaStreamDestination();
    mic.tail.connect(dest);
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    this.recorder = new MediaRecorder(dest.stream, { mimeType: mime });
    this.recordChunks = [];
    this.recorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.recordChunks.push(e.data);
    };
    this.recorder.start(200);
    this.isRecording = true;
    return status;
  }

  get isRecordingActive(): boolean {
    return this.isRecording;
  }

  /** Stops the take and returns it as a buffer at the context's real sample rate. */
  async stopRecording(): Promise<AudioBuffer | null> {
    if (!this.isRecording) return null;
    this.isRecording = false;
    const ctx = this.ctx;

    if (this.recWorklet && this.recTap && ctx) {
      const tap = this.recTap;
      // 마지막으로 차던 블록까지 확실히 받아낸다
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        tap.port.onmessage = (event) => {
          const d = event.data || {};
          if (d.type === 'block' && d.ch) {
            const chans = d.ch as Float32Array[];
            this.recBlocks.push(chans);
            this.recChannels = Math.max(this.recChannels, chans.length);
            this.recFrames += d.frames as number;
          } else if (d.type === 'flushed') {
            finish();
          }
        };
        tap.port.postMessage({ type: 'flush' });
        window.setTimeout(finish, 400);
      });
      try {
        this.mic?.tail.disconnect(tap);
      } catch {
        /* noop */
      }
      this.recTap = null;
      this.recWorklet = false;
      const buffer = this.assembleTake();
      this.recBlocks = [];
      this.recFrames = 0;
      this.recChannels = 0;
      return buffer;
    }

    const rec = this.recorder;
    this.recorder = null;
    if (!rec) return null;
    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(this.recordChunks, { type: rec.mimeType || 'audio/webm' }));
      rec.stop();
    });
    this.recordChunks = [];
    if (blob.size < 1000) return null;
    try {
      return await this.decodeFile(blob);
    } catch {
      return null;
    }
  }

  private assembleTake(): AudioBuffer | null {
    const ctx = this.ctx;
    const channels = Math.max(1, this.recChannels);
    if (!ctx || !this.recFrames) return null;
    const buffer = new AudioBuffer({ numberOfChannels: channels, length: this.recFrames, sampleRate: ctx.sampleRate });
    const out: Float32Array[] = [];
    for (let c = 0; c < channels; c++) out.push(buffer.getChannelData(c));
    let offset = 0;
    for (const block of this.recBlocks) {
      const frames = block[0]?.length ?? 0;
      for (let c = 0; c < channels; c++) {
        const src = block[Math.min(c, block.length - 1)];
        if (!src) continue;
        out[c].set(src.subarray(0, frames), offset);
      }
      offset += frames;
    }
    return buffer;
  }

  cancelRecording(): void {
    this.isRecording = false;
    if (this.recTap) {
      try {
        this.mic?.tail.disconnect(this.recTap);
      } catch {
        /* noop */
      }
      this.recTap = null;
    }
    this.recWorklet = false;
    this.recBlocks = [];
    this.recFrames = 0;
    this.recChannels = 0;
    try {
      this.recorder?.stop();
    } catch {
      /* noop */
    }
    this.recorder = null;
    this.recordChunks = [];
  }

  /* -------------------------------------------------------------- preview */

  async previewBuffer(bufferId: string, onEnd?: () => void): Promise<void> {
    const ctx = await this.ensure();
    this.stopPreview();
    const buffer = this.buffers.get(bufferId);
    if (!buffer) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = 0.9;
    src.connect(gain).connect(ctx.destination);
    src.onended = () => {
      if (this.previewId === bufferId) this.previewId = null;
      onEnd?.();
    };
    this.previewId = bufferId;
    this.previewSource = src;
    src.start();
  }

  stopPreview(): void {
    if (this.previewSource) {
      try {
        this.previewSource.stop();
      } catch {
        /* noop */
      }
      this.previewSource = null;
    }
    this.previewId = null;
  }

  /* --------------------------------------------------------------- render */

  async renderProject(
    project: EngineProject,
    mode: 'mix' | 'master',
    sampleRate = 44100,
    gainDbOverride?: number,
  ): Promise<AudioBuffer> {
    const seconds = Math.max(2, project.length + 2.5);
    const oac = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
    const workletOk = await this.ensureWorklet(oac);
    const graph = this.buildGraph(oac, project, {
      mode,
      worklet: workletOk,
      gainDb: gainDbOverride,
    });
    this.scheduleClips(graph, project, 0, 0);
    return await oac.startRendering();
  }

  async renderToWavBlob(project: EngineProject, mode: 'mix' | 'master'): Promise<{ blob: Blob; buffer: AudioBuffer }> {
    const buffer = await this.renderProject(project, mode);
    const { encodeWav } = await import('./wav');
    return { blob: encodeWav(buffer), buffer };
  }

  scaleBuffer(buffer: AudioBuffer, gain: number): AudioBuffer {
    const out = new AudioBuffer({
      numberOfChannels: buffer.numberOfChannels,
      length: buffer.length,
      sampleRate: buffer.sampleRate,
    });
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const src = buffer.getChannelData(c);
      const dst = out.getChannelData(c);
      for (let i = 0; i < src.length; i++) dst[i] = Math.max(-1, Math.min(1, src[i] * gain));
    }
    return out;
  }

  measure(buffer: AudioBuffer): { lufs: number; peakDb: number; rmsDb: number } {
    const levels = measureLevels(buffer);
    return { lufs: measureLufs(buffer), peakDb: levels.peakDb, rmsDb: levels.rmsDb };
  }

  dispose(): void {
    this.stopMetronome();
    this.stopSources();
    this.stopPreview();
    this.cancelRecording();
    this.closeMic();
    this.ctx?.close();
    this.ctx = null;
  }
}

/* K-weighting for the live loudness meter (same curves as the offline measurement). */
function pitchFrameAt(frames: PitchPoint[], t: number): PitchPoint | null {
  if (!frames.length) return null;
  // frames are 40 ms apart starting at 0; the analysis window is 128 ms so centre it on t
  const hop = 0.04;
  const idx = Math.floor((t - 0.03) / hop);
  if (idx < 0 || idx >= frames.length) {
    if (idx < 0) return frames[0];
    return frames[frames.length - 1];
  }
  return frames[idx];
}

function meanSquareKWeighted(samples: Float32Array, sampleRate: number): number {
  // BS.1770-ish: high shelf (+4 dB @ 1.7 kHz) then high pass (38 Hz)
  const shelf = biquadHighShelf(sampleRate, 1681.97, 3.99, 0.707);
  const hp = biquadHighPass(sampleRate, 38.13, 0.5);
  let sx1 = 0;
  let sx2 = 0;
  let sy1 = 0;
  let sy2 = 0;
  let hx1 = 0;
  let hx2 = 0;
  let hy1 = 0;
  let hy2 = 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = shelf.b0 * x + shelf.b1 * sx1 + shelf.b2 * sx2 - shelf.a1 * sy1 - shelf.a2 * sy2;
    sx2 = sx1;
    sx1 = x;
    sy2 = sy1;
    sy1 = y;
    const z = hp.b0 * y + hp.b1 * hx1 + hp.b2 * hx2 - hp.a1 * hy1 - hp.a2 * hy2;
    hx2 = hx1;
    hx1 = y;
    hy2 = hy1;
    hy1 = z;
    sum += z * z;
  }
  return sum / Math.max(1, samples.length);
}

function biquadHighShelf(fs: number, f0: number, gainDb: number, q: number) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const tsa = 2 * Math.sqrt(A) * alpha;
  const b0 = A * (A + 1 + (A - 1) * cos + tsa);
  const b1 = -2 * A * (A - 1 + (A + 1) * cos);
  const b2 = A * (A + 1 + (A - 1) * cos - tsa);
  const a0 = A + 1 - (A - 1) * cos + tsa;
  const a1 = 2 * (A - 1 - (A + 1) * cos);
  const a2 = A + 1 - (A - 1) * cos - tsa;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function biquadHighPass(fs: number, f0: number, q: number) {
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

export const engine = new AudioEngine();
