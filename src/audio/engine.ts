import {
  buildCorrectionCurve,
  measureLevels,
  measureLufs,
} from './analysis';
import type { Clip, EngineProject, MeterData, ScaleName, Track } from '../types';
import { uid } from './wav';

const WORKLET_URL = `${import.meta.env.BASE_URL}pitch-shifter.js`;
const dbToGain = (db: number) => Math.pow(10, db / 20);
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
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private recordChunks: BlobPart[] = [];
  private monitorGain: GainNode | null = null;
  private inputAnalyser: AnalyserNode | null = null;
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

    masterIn.connect(masterLow).connect(masterMid).connect(masterHigh).connect(masterComp);
    masterComp.connect(masterGain);
    masterGain.connect(masterLimiter);
    masterLimiter.connect(analyser);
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
            outputChannelCount: [1],
            channelCount: 1,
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
      hp.type = 'highpass';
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
              outputChannelCount: [1],
              channelCount: 1,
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

  async startRecording(monitor: boolean): Promise<void> {
    const ctx = await this.ensure();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저에서는 마이크를 사용할 수 없습니다.');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    const source = ctx.createMediaStreamSource(this.stream);
    const dest = ctx.createMediaStreamDestination();
    source.connect(dest);
    this.inputAnalyser = ctx.createAnalyser();
    this.inputAnalyser.fftSize = 1024;
    source.connect(this.inputAnalyser);
    if (monitor) {
      this.monitorGain = ctx.createGain();
      this.monitorGain.gain.value = 0.9;
      source.connect(this.monitorGain).connect(ctx.destination);
    }
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    this.recorder = new MediaRecorder(dest.stream, { mimeType: mime });
    this.recordChunks = [];
    this.recorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.recordChunks.push(e.data);
    };
    this.recorder.start(200);
  }

  setMonitor(on: boolean): void {
    if (!this.ctx || !this.stream) return;
    if (on && !this.monitorGain) {
      const source = this.ctx.createMediaStreamSource(this.stream);
      this.monitorGain = this.ctx.createGain();
      this.monitorGain.gain.value = 0.9;
      source.connect(this.monitorGain).connect(this.ctx.destination);
    } else if (!on && this.monitorGain) {
      try {
        this.monitorGain.disconnect();
      } catch {
        /* noop */
      }
      this.monitorGain = null;
    }
  }

  getInputLevel(): number {
    if (!this.inputAnalyser) return 0;
    const data = new Float32Array(this.inputAnalyser.fftSize);
    this.inputAnalyser.getFloatTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
    const db = 20 * Math.log10(Math.max(peak, 1e-5));
    return clamp((db + 60) / 60, 0, 1);
  }

  async stopRecording(): Promise<AudioBuffer | null> {
    const rec = this.recorder;
    if (!rec) return null;
    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(this.recordChunks, { type: rec.mimeType || 'audio/webm' }));
      rec.stop();
    });
    this.recorder = null;
    this.recordChunks = [];
    this.cleanupMic();
    if (blob.size < 1000) return null;
    try {
      return await this.decodeFile(blob);
    } catch {
      return null;
    }
  }

  cancelRecording(): void {
    try {
      this.recorder?.stop();
    } catch {
      /* noop */
    }
    this.recorder = null;
    this.recordChunks = [];
    this.cleanupMic();
  }

  private cleanupMic(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.monitorGain) {
      try {
        this.monitorGain.disconnect();
      } catch {
        /* noop */
      }
      this.monitorGain = null;
    }
    this.inputAnalyser = null;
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
