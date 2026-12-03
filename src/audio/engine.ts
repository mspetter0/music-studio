import {
  buildCorrectionCurve,
  measureLevels,
  measureLufs,
} from './analysis';
import type { Clip, EngineProject, MeterData, ScaleName, Track } from '../types';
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
  gate: AudioWorkletNode | null;
  hp: BiquadFilterNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  comp: DynamicsCompressorNode;
  pan: StereoPannerNode;
  vol: GainNode;
  analyser: AnalyserNode;
  sendVerb: GainNode;
  sendDelay: GainNode;
  kind: Track['kind'];
}

interface LiveGraph {
  ctx: BaseAudioContext;
  masterIn: GainNode;
  masterGain: GainNode;
  masterLow: BiquadFilterNode;
  masterMid: BiquadFilterNode;
  masterHigh: BiquadFilterNode;
  masterComp: DynamicsCompressorNode;
  masterLimiter: DynamicsCompressorNode;
  analyser: AnalyserNode;
  tracks: Map<string, TrackChain>;
  sources: AudioBufferSourceNode[];
}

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
  previewId: string | null = null;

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

    const masterLimiter = ctx.createDynamicsCompressor();
    masterLimiter.threshold.value = masterFx && project.master.limiterOn ? project.master.ceilingDb - 1.5 : 0;
    masterLimiter.ratio.value = masterFx && project.master.limiterOn ? 20 : 1;
    masterLimiter.knee.value = 0;
    masterLimiter.attack.value = 0.002;
    masterLimiter.release.value = 0.12;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.4;

    // 마지막 안전장치: 어떤 모드에서도 ±1.0을 넘는 샘플이 스피커나 WAV 로 나가지 않는다.
    // 룩어헤드 리미터는 천장(0.9999) 아래에서 **완전히 선형**이라 정상 음원의 음색·레벨을
    // 건드리지 않고, 천장에 닿는 순간만 게인을 내린다. (예전에는 0.7부터 휘는 웨이브셰이퍼가
    // 상시로 물려 있어서 0dBFS로 정규화된 업로드 파일이 정점마다 왜곡됐다.)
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
        // processorOptions 는 AudioParam 을 바꾸지 않는다 — 기본값(0.944)에 머물지 않도록 직접 설정
        outLimiter.parameters.get('ceiling')?.setValueAtTime(OUTPUT_CEILING, 0);
        outLimiter.parameters.get('lookahead')?.setValueAtTime(0.003, 0);
      } catch {
        outLimiter = null;
      }
    }

    masterIn.connect(masterLow).connect(masterMid).connect(masterHigh).connect(masterComp);
    masterComp.connect(masterGain);
    masterGain.connect(masterLimiter);
    if (outLimiter) {
      masterLimiter.connect(outLimiter);
      outLimiter.connect(analyser);
    } else {
      const guard = ctx.createWaveShaper();
      guard.curve = softClipCurve(OUTPUT_CEILING, 2048, 0.985) as Float32Array<ArrayBuffer>;
      guard.oversample = 'none';
      masterLimiter.connect(guard);
      guard.connect(analyser);
    }
    analyser.connect(ctx.destination);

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

    const anySolo = project.tracks.some((t) => t.solo);
    const tracks = new Map<string, TrackChain>();

    for (const track of project.tracks) {
      const input = ctx.createGain();
      let head: AudioNode = input;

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

      const comp = ctx.createDynamicsCompressor();
      const tc = track.fx.comp;
      comp.threshold.value = trackFx && tc.on ? tc.threshold : 0;
      comp.ratio.value = trackFx && tc.on ? tc.ratio : 1;
      comp.knee.value = trackFx && tc.on ? 10 : 0;
      comp.attack.value = 0.006;
      comp.release.value = 0.2;
      head.connect(comp);
      head = comp;

      const makeup = ctx.createGain();
      makeup.gain.value = trackFx && tc.on ? dbToGain(tc.makeup) : 1;
      head.connect(makeup);

      const pan = ctx.createStereoPanner();
      pan.pan.value = trackFx ? track.pan : 0;
      makeup.connect(pan);

      const vol = ctx.createGain();
      const audible = !track.mute && (!anySolo || track.solo);
      vol.gain.value = (trackFx ? track.volume : 1) * (audible ? 1 : 0);
      pan.connect(vol);

      const analyserNode = ctx.createAnalyser();
      analyserNode.fftSize = 512;
      vol.connect(analyserNode);
      vol.connect(masterIn);

      const sendVerb = ctx.createGain();
      sendVerb.gain.value = trackFx ? track.fx.reverb : 0;
      const sendDelay = ctx.createGain();
      sendDelay.gain.value = trackFx ? track.fx.delay : 0;
      vol.connect(sendVerb).connect(convolver);
      vol.connect(sendDelay).connect(delay);

      tracks.set(track.id, {
        input,
        gate,
        hp,
        low,
        mid,
        high,
        comp,
        pan,
        vol,
        analyser: analyserNode,
        sendVerb,
        sendDelay,
        kind: track.kind,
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
      masterLimiter,
      analyser,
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
        (clip.pitchSegments ?? []).some((s) => Math.abs(s.cents) >= 1) ||
        (clip.tuneNotes ?? []).some((n) => n.semis !== 0 || n.cents !== 0)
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
        const speed = clamp(clip.speed ?? 1, 0.5, 2);
        const usePitch = needsShift(track, clip);
        const relStart = clip.start - from;
        const skip = Math.max(0, from - clip.start); // timeline seconds skipped
        const bufStart = clip.offset + skip * speed;
        const dur = Math.min(clip.duration - skip, (buffer.duration - bufStart) / speed);
        if (dur <= 0.012) continue;
        const t0 = when + Math.max(0, relStart);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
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
    for (let i = 0; i < steps; i++) {
      const local = i * 0.01;
      const bt = bufStart + local * speed;
      let r = 1;
      if (base && base.length) {
        const x = bt / 0.01;
        const j = Math.max(0, Math.min(base.length - 1, Math.floor(x)));
        const j2 = Math.min(base.length - 1, j + 1);
        const f = Math.max(0, Math.min(1, x - j));
        r = base[j] * (1 - f) + base[j2] * f;
      }
      let cents = manualCents;
      for (const s of segments) if (local >= s.start && local < s.end) cents += s.cents;
      cents += tuneCents[i];
      out[i] = r * Math.pow(2, cents / 1200) / speed;
    }
    return out;
  }

  /**
   * Per-10ms cents curve produced by the graphic tune editor: every syllable blob shifts the
   * audio inside its own start/end range, cross-faded over ~30ms so neighbouring blobs do not click.
   */
  private tuneOffsetCurve(clip: Clip, steps: number): Float32Array {
    const notes = clip.tuneNotes;
    const curve = new Float32Array(steps);
    if (!notes || !notes.length) return curve;
    let any = false;
    for (const n of notes) {
      const cents = n.semis * 100 + n.cents;
      if (!cents) continue;
      any = true;
      const from = Math.max(0, Math.floor(n.start / 0.01));
      const to = Math.min(steps - 1, Math.ceil(n.end / 0.01));
      for (let k = from; k <= to; k++) curve[k] = cents;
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
    return curve;
  }

  /* ------------------------------------------------------------ transport */

  async play(project: EngineProject, from: number): Promise<void> {
    const ctx = await this.ensure();
    this.stopSources();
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
      chain.comp.threshold.setTargetAtTime(fx && track.fx.comp.on ? track.fx.comp.threshold : 0, now, 0.03);
      chain.comp.ratio.setTargetAtTime(fx && track.fx.comp.on ? track.fx.comp.ratio : 1, now, 0.03);
      chain.sendVerb.gain.setTargetAtTime(fx ? track.fx.reverb : 0, now, 0.05);
      chain.sendDelay.gain.setTargetAtTime(fx ? track.fx.delay : 0, now, 0.05);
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
      return { peakDb: -60, rmsDb: -60, lufs: -70 };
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
    // momentary loudness approximation: K-weighted RMS of the same window
    const lufs = -0.691 + 10 * Math.log10(Math.max(meanSquareKWeighted(data, this.contextSampleRate()), 1e-12));
    this.smoothPeak = Math.max(peakDb, this.smoothPeak - 0.8);
    this.smoothRms = this.smoothRms * 0.6 + rmsDb * 0.4;
    this.smoothLufs = this.smoothLufs * 0.7 + lufs * 0.3;
    return { peakDb: this.smoothPeak, rmsDb: this.smoothRms, lufs: this.smoothLufs };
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
