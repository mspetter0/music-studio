import { useSyncExternalStore } from 'react';
import { engine } from './audio/engine';
import {
  NOTE_NAMES,
  analyzePitch,
  buildCorrectionCurve,
  detectKey,
  detectPitchFrames,
  nearestInScale,
  spectrumStats,
} from './audio/analysis';
import {
  renderBackingTrack,
  renderPattern,
  renderTestTone,
  renderVocalTake,
  defaultPattern,
  patternShape,
} from './audio/synth';
import { encodeWav, uid } from './audio/wav';
import { fetchInstrumental, parseYoutubeId, searchInstrumentals, searchKaraoke, youtubeResultFromId } from './mr/search';
import { removeVocals, type MrRemoveStrength } from './audio/vocalRemover';
import {
  analyzeReference,
  buildTextProfile,
  fmtDb as fmtDbText,
  genrePreset,
  inferGenre,
  matchReference,
  renderReferenceTrack,
} from './audio/genre';
import {
  apiKeyMissingMessage,
  apiReady,
  loadApiSettings,
  runEuphonaMaster,
  runRoexMaster,
  saveApiSettings,
  testConnection,
  type ApiSettings,
} from './audio/externalApi';
import type {
  AIResult,
  Clip,
  CoverItem,
  CoverSettings,
  CoverTweaks,
  ExportItem,
  GenreKey,
  GridValue,
  KeyGuess,
  GenreResult,
  GenreSource,
  GenreState,
  GenreTarget,
  InstrumentKind,
  LyricsState,
  MixTab,
  MasterSettings,
  MrKeyword,
  MrRecentPick,
  MrResult,
  MrSearchState,
  MrSource,
  PatternState,
  PitchSettings,
  RefStats,
  ScaleName,
  StudioState,
  Track,
  TrackFx,
  TrackKind,
  TuneEditorState,
  TuneNote,
  VocalRemoveState,
} from './types';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const round2 = (v: number) => Math.round(v * 100) / 100;
const SCALE_KO: Record<ScaleName, string> = { major: '장조', minor: '단조', pentatonic: '펜타토닉' };

function findClipIn(state: StudioState, clipId: string): { track: Track; clip: Clip } | null {
  for (const track of state.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return null;
}
const dbToGain = (db: number) => Math.pow(10, db / 20);

const COLORS: Record<TrackKind, string> = {
  mr: '#38bdf8',
  vocal: '#f472b6',
  inst: '#a78bfa',
  test: '#fbbf24',
};

const INST_NAMES: Record<InstrumentKind, string> = {
  piano: '피아노',
  pad: '신스 패드',
  drums: '드럼 비트',
};

function newFx(kind: TrackKind): TrackFx {
  if (kind === 'vocal') {
    return {
      highpass: 90,
      gate: { on: true, threshold: -50 },
      eq: { low: -1, mid: 1, high: 1.5 },
      comp: { on: true, threshold: -24, ratio: 3, makeup: 4 },
      reverb: 0.16,
      delay: 0.08,
    };
  }
  return {
    highpass: 28,
    gate: { on: false, threshold: -60 },
    eq: { low: 0, mid: 0, high: 0 },
    comp: { on: false, threshold: -18, ratio: 2, makeup: 0 },
    reverb: 0,
    delay: 0,
  };
}

function newTrack(kind: TrackKind, name: string, index: number): Track {
  return {
    id: uid('trk'),
    name,
    kind,
    color: COLORS[kind],
    clips: [],
    volume: kind === 'vocal' ? 0.9 : 0.85,
    pan: 0,
    mute: false,
    solo: false,
    fx: newFx(kind),
  };
}

const initialMaster: MasterSettings = {
  eq: { low: 0, mid: 0, high: 0 },
  comp: { on: true, threshold: -18, ratio: 2.5, makeup: 2 },
  limiterOn: true,
  ceilingDb: -1,
  targetLufs: -14,
  gainDb: 0,
  pitch: { on: false, key: 'A', scale: 'minor', strength: 60 },
  bypass: false,
};

const LYRICS_KEY = 'studio4.lyrics.v1';
const MR_HISTORY_KEY = 'studio4.mr.history.v1';
const MR_BLOCKED_KEY = 'studio4.mr.blocked.v1';

/** Video ids whose owner refused playback outside YouTube — badged in later searches. */
function loadBlockedIds(): string[] {
  try {
    const raw = localStorage.getItem(MR_BLOCKED_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string').slice(0, 60) : [];
  } catch {
    return [];
  }
}

function saveBlockedIds(ids: string[]) {
  try {
    localStorage.setItem(MR_BLOCKED_KEY, JSON.stringify(ids.slice(0, 60)));
  } catch {
    /* ignore */
  }
}

interface MrHistory {
  searches: string[];
  picks: MrRecentPick[];
}

/** Recent karaoke searches / used MRs survive a reload (localStorage only, nothing leaves the browser). */
function loadMrHistory(): MrHistory {
  try {
    const raw = localStorage.getItem(MR_HISTORY_KEY);
    if (!raw) return { searches: [], picks: [] };
    const parsed = JSON.parse(raw) as Partial<MrHistory>;
    return {
      searches: Array.isArray(parsed.searches) ? parsed.searches.filter((s): s is string => typeof s === 'string').slice(0, 8) : [],
      picks: Array.isArray(parsed.picks)
        ? parsed.picks
            .filter((p): p is MrRecentPick => !!p && typeof p.title === 'string' && (p.source === 'youtube' || p.source === 'file'))
            .slice(0, 8)
        : [],
    };
  } catch {
    return { searches: [], picks: [] };
  }
}

function saveMrHistory(mr: MrSearchState) {
  try {
    localStorage.setItem(
      MR_HISTORY_KEY,
      JSON.stringify({ searches: mr.recentSearches.slice(0, 8), picks: mr.recentPicks.slice(0, 8) }),
    );
  } catch {
    /* storage full or blocked — the session still works */
  }
}

const DEFAULT_LYRICS = `[Verse]
새벽 공기가 조금씩 밝아올 때
아직 꿈속을 걷는 목소리로
나는 아주 작은 노래를 꺼내
[Chorus]
조금 늦어도 괜찮아
이 밤이 내일이 되어도
[Verse]
창문 너머 불빛이 하나둘 꺼지고`;

function loadLyrics(): LyricsState {
  try {
    const raw = localStorage.getItem(LYRICS_KEY);
    if (!raw) return { text: DEFAULT_LYRICS, fontSize: 14, autoScroll: true, mode: 'edit' };
    const parsed = JSON.parse(raw) as Partial<LyricsState>;
    return {
      text: typeof parsed.text === 'string' ? parsed.text : DEFAULT_LYRICS,
      fontSize: parsed.fontSize ?? 14,
      autoScroll: parsed.autoScroll ?? true,
      mode: parsed.mode === 'view' ? 'view' : 'edit',
    };
  } catch {
    return { text: DEFAULT_LYRICS, fontSize: 14, autoScroll: true, mode: 'edit' };
  }
}

export function pickLyricLine(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\[.+\]$/.test(l));
  return lines[0] ?? '';
}

const DEFAULT_TWEAKS: CoverTweaks = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  align: 'center',
  textColor: '',
  accent: '',
  grain: 0.26,
  vignette: 0.3,
  brightness: 1,
  contrast: 1,
  showLyric: true,
};

function defaultCover(lyric: string): CoverSettings {
  return {
    title: '새벽의 편지',
    artist: 'Minsoo Im',
    mood: 'dawn-ballad',
    useLyrics: true,
    lyricLine: lyric,
    seed: 4821,
    selected: 0,
    tweaks: { ...DEFAULT_TWEAKS },
  };
}

function initialState(): StudioState {
  const lyrics = loadLyrics();
  const mrHistory = loadMrHistory();
  return {
    bpm: 100,
    beatsPerBar: 4,
    length: 24,
    tracks: [newTrack('mr', 'MR / 반주', 0), newTrack('vocal', '보컬 1', 1)],
    master: initialMaster,
    metronome: false,
    metronomeVolume: 0.45,
    mixBalance: 0,
    playhead: 0,
    isPlaying: false,
    isRecording: false,
    monitor: false,
    inputGain: 1,
    studioMic: true,
    micDeviceId: '',
    meterOn: false,
    micInfo: null,
    micDevices: [],
    inputPeakDb: -120,
    inputClip: false,
    selectedTrackId: null,
    selectedClipId: null,
    zoom: 26,
    ai: { running: false, progress: 0, step: '', result: null },
    library: [],
    rendering: { running: false, mode: null, progress: 0 },
    assets: [],
    toast: null,
    helpOpen: false,
    inputLevel: 0,
    engineReady: false,
    pattern: { instrument: 'piano', steps: defaultPattern('piano') },
    api: loadApiSettings(),
    apiOpen: false,
    pitchInfo: { status: 'idle', key: null, scale: null, cents: 0, voiced: 0, notes: 0 },
    externalBusy: false,
    lyrics,
    view: 'studio',
    mobileTab: 'sources',
    col4Tab: 'files',
    cover: defaultCover(pickLyricLine(lyrics.text)),
    covers: [],
    genre: {
      selected: null,
      busy: false,
      step: '',
      refInput: '',
      refStats: null,
      refLabel: null,
      refBufferId: null,
      result: null,
    },
    mixTab: 'auto',
    manual: { grid: '1/8', keys: { mr: null, vocal: null }, note: null },
    tune: { open: false, clipId: null, status: 'idle', step: '' },
    mr: {
      query: '',
      tab: 'youtube',
      keyword: 'MR',
      status: 'idle',
      results: [],
      error: null,
      via: null,
      recentSearches: mrHistory.searches,
      recentPicks: mrHistory.picks,
      selected: null,
      playerOpen: false,
      playToken: 0,
      fileBusyId: null,
      linkInput: '',
      playerError: null,
      blockedIds: loadBlockedIds(),
    },
    vocalRemove: {
      status: 'idle',
      step: '',
      progress: 0,
      strength: 'normal',
      autoAdd: true,
      sourceName: null,
      sourceBufferId: null,
      sourceDuration: 0,
      sourceChannels: 0,
      resultBufferId: null,
      stats: null,
      error: null,
      previewing: null,
      addedClipId: null,
    },
  };
}

export interface TakeView {
  clip: Clip;
  track: Track;
  index: number;
}

export function selectTakes(state: StudioState): TakeView[] {
  const out: TakeView[] = [];
  state.tracks
    .filter((t) => t.kind === 'vocal')
    .forEach((track) => {
      [...track.clips]
        .sort((a, b) => a.layer - b.layer || a.start - b.start)
        .forEach((clip, index) => out.push({ clip, track, index }));
    });
  return out;
}

export function selectSelectedClip(state: StudioState): { track: Track; clip: Clip } | null {
  for (const track of state.tracks) {
    const clip = track.clips.find((c) => c.id === state.selectedClipId);
    if (clip) return { track, clip };
  }
  return null;
}

class StudioStore {
  state: StudioState = initialState();
  private listeners = new Set<() => void>();
  private recStartPos = 0;
  private toastId = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.state;

  private emit() {
    this.listeners.forEach((l) => l());
  }

  private commit(patch: Partial<StudioState>, structural = false) {
    this.state = { ...this.state, ...patch };
    this.emit();
    if (this.state.isPlaying) {
      if (structural) this.restart();
      else engine.applyProject(this.state);
    }
  }

  private restart() {
    const pos = Math.min(engine.getPlayhead(), this.state.length);
    engine.play(this.state, pos).catch((err) => {
      this.toast(`재생 오류: ${err.message}`, 'err');
    });
  }

  toast(text: string, kind: 'info' | 'ok' | 'err' = 'info') {
    this.toastId += 1;
    const id = this.toastId;
    this.state = { ...this.state, toast: { id, text, kind } };
    this.emit();
    window.setTimeout(() => {
      if (this.state.toast?.id === id) {
        this.state = { ...this.state, toast: null };
        this.emit();
      }
    }, 4200);
  }

  setPlayhead(t: number) {
    const clamped = clamp(t, 0, this.state.length);
    this.state = { ...this.state, playhead: clamped };
    this.emit();
  }

  async play() {
    if (!this.state.tracks.some((t) => t.clips.length)) {
      this.toast('먼저 MR을 추가하거나 녹음을 해 주세요.', 'err');
      return;
    }
    if (this.state.vocalRemove.previewing) {
      engine.stopPreview();
      this.patchVr({ previewing: null });
    }
    try {
      await engine.ensure();
      let from = this.state.playhead;
      if (from >= this.state.length - 0.05) from = 0;
      await engine.play(this.state, from);
      if (this.state.metronome) engine.startMetronome(this.state.bpm, this.state.metronomeVolume, this.state.beatsPerBar);
      this.commit({ isPlaying: true, playhead: from, engineReady: true });
    } catch (err) {
      this.toast(`재생을 시작할 수 없습니다: ${(err as Error).message}`, 'err');
    }
  }

  pause() {
    const pos = engine.pause();
    engine.stopMetronome();
    this.commit({ isPlaying: false, playhead: clamp(pos, 0, this.state.length) });
  }

  stop() {
    engine.stop();
    engine.stopMetronome();
    this.commit({ isPlaying: false, playhead: 0 });
  }

  togglePlay() {
    if (this.state.isPlaying) this.pause();
    else void this.play();
  }

  async toggleRecord() {
    if (this.state.isRecording) {
      await this.finishRecording();
      return;
    }
    try {
      const status = await engine.startRecording({
        deviceId: this.state.micDeviceId,
        studioMode: this.state.studioMic,
        gain: this.state.inputGain,
        monitor: this.state.monitor,
      });
      this.recStartPos = this.state.playhead;
      if (this.state.metronome) engine.startMetronome(this.state.bpm, this.state.metronomeVolume, this.state.beatsPerBar);
      this.commit({ isRecording: true, micInfo: status, micDevices: this.state.micDevices });
      this.toast('녹음을 시작했습니다. 마이크 권한을 확인해 주세요.', 'info');
    } catch (err) {
      this.toast(`마이크를 열 수 없습니다: ${(err as Error).message} · ‘가상 마이크’로 테스트할 수 있습니다.`, 'err');
      this.commit({ isRecording: false });
    }
  }

  private async finishRecording() {
    const buffer = await engine.stopRecording();
    engine.stopMetronome();
    this.commit({ isRecording: false });
    if (!this.state.monitor && !this.state.meterOn) engine.closeMic();
    if (!buffer || buffer.duration < 0.2) {
      this.toast('녹음된 오디오가 없습니다.', 'err');
      return;
    }
    this.addClip(buffer, 'vocal', `보컬 테이크 ${selectTakes(this.state).length + 1}`, this.recStartPos, {
      assetKind: null,
      virtual: false,
    });
    const peak = measureTakePeak(buffer);
    this.toast(
      `테이크 저장 완료 · ${buffer.duration.toFixed(1)}초 · ${(buffer.sampleRate / 1000).toFixed(1)}kHz · 피크 ${peak.toFixed(1)}dBFS`,
      'ok',
    );
  }

  cancelRecording() {
    engine.cancelRecording();
    engine.stopMetronome();
    this.commit({ isRecording: false });
    if (!this.state.monitor && !this.state.meterOn) engine.closeMic();
  }

  setMonitor(on: boolean) {
    engine.setMonitor(on);
    this.commit({ monitor: on });
    if (on && !engine.micOpen) void this.openMicForLevel();
    else if (!on && !this.state.isRecording && !this.state.meterOn) engine.closeMic();
  }

  /** 마이크를 열어 녹음 전에 입력 레벨을 확인한다(레벨 확인 ↔ 끄기). */
  async openMicForLevel(on = true): Promise<void> {
    if (!on) {
      engine.closeMic();
      this.commit({ meterOn: false, micInfo: null, inputPeakDb: -120, inputClip: false });
      return;
    }
    try {
      const status = await engine.openMic({
        deviceId: this.state.micDeviceId,
        studioMode: this.state.studioMic,
        gain: this.state.inputGain,
        monitor: this.state.monitor,
      });
      engine.resetInputClip();
      this.commit({ meterOn: true, micInfo: status, micDevices: await engine.listInputs(), inputClip: false });
    } catch (err) {
      this.commit({ meterOn: false });
      this.toast(`마이크를 열 수 없습니다: ${(err as Error).message}`, 'err');
    }
  }

  /** 입력 소리를 1.4초 듣고 게인을 −6dBFS 근처로 자동 조정한다. */
  async autoInputGain() {
    if (!engine.micOpen) await this.openMicForLevel(true);
    const gain = await engine.autoInputGain(0.5);
    this.commit({ inputGain: gain, inputClip: false });
    this.toast(`입력 게인을 ${gain.toFixed(2)}× 로 맞췄습니다 (피크 −6dBFS 기준).`, 'ok');
  }

  setInputGain(value: number) {
    const gain = clamp(value, 0.1, 4);
    engine.setInputGain(gain);
    this.commit({ inputGain: gain, inputClip: false });
    engine.resetInputClip();
  }

  async setMicDevice(deviceId: string) {
    this.commit({ micDeviceId: deviceId });
    await this.reopenMic();
  }

  async setStudioMic(on: boolean) {
    this.commit({ studioMic: on });
    await this.reopenMic();
  }

  private async reopenMic() {
    if (!engine.micOpen) return;
    try {
      const status = await engine.openMic({
        deviceId: this.state.micDeviceId,
        studioMode: this.state.studioMic,
        gain: this.state.inputGain,
        monitor: this.state.monitor,
      });
      engine.resetInputClip();
      this.commit({ micInfo: status, inputClip: false });
    } catch (err) {
      this.toast(`마이크를 다시 열 수 없습니다: ${(err as Error).message}`, 'err');
    }
  }

  async refreshMicDevices() {
    const devices = await engine.listInputs();
    this.commit({ micDevices: devices });
  }

  resetInputClip() {
    engine.resetInputClip();
    this.commit({ inputClip: false });
  }

  setInputLevel(level: number) {
    this.state = { ...this.state, inputLevel: level };
    this.emit();
  }

  setBpm(bpm: number) {
    const v = clamp(Math.round(bpm), 40, 220);
    if (this.state.isPlaying) this.restartAfter({ bpm: v });
    else this.commit({ bpm: v });
    engine.setMetronomeBpm(v);
  }

  private restartAfter(patch: Partial<StudioState>) {
    this.commit(patch, true);
  }

  toggleMetronome() {
    const next = !this.state.metronome;
    this.commit({ metronome: next });
    if (next && (this.state.isPlaying || this.state.isRecording)) {
      engine.startMetronome(this.state.bpm, this.state.metronomeVolume, this.state.beatsPerBar);
    } else if (!next) {
      engine.stopMetronome();
    }
  }

  setMetronomeVolume(v: number) {
    this.commit({ metronomeVolume: clamp(v, 0, 1) });
    if (this.state.isPlaying || this.state.isRecording) {
      engine.startMetronome(this.state.bpm, this.state.metronomeVolume, this.state.beatsPerBar);
    }
  }

  /** Adds a decoded buffer as a clip and registers the asset list entry when asked. */
  private addClip(
    buffer: AudioBuffer,
    kind: TrackKind,
    name: string,
    at: number,
    opts: { assetKind?: 'mr' | 'test' | 'upload' | null; virtual?: boolean; fileName?: string; bufferId?: string } = {},
  ) {
    // already-registered buffers (e.g. a separation result) keep their id so the caller can match it
    const bufferId = opts.bufferId ?? engine.addBuffer(buffer);
    const state = this.state;
    const tracks = state.tracks.map((t) => ({ ...t, clips: [...t.clips] }));
    let track = tracks.find((t) => t.kind === kind && (kind !== 'inst' || t.name === name));
    if (!track) {
      let base = name;
      if (kind === 'vocal') base = '보컬 1';
      if (kind === 'inst') base = name;
      track = newTrack(kind, base, tracks.length);
      tracks.push(track);
    }
    if (kind === 'vocal') {
      track.name = track.name || '보컬 1';
    }
    const start = clamp(at, 0, Math.max(0, state.length - 0.5));
    const layer = kind === 'vocal' ? track.clips.length : 0;
    const clip: Clip = {
      id: uid('clip'),
      name,
      bufferId,
      start,
      offset: 0,
      duration: buffer.duration,
      fadeIn: 0.01,
      fadeOut: 0.05,
      gain: 1,
      layer,
      pitchSemis: 0,
      pitchCents: 0,
      speed: 1,
      nudgeMs: 0,
      pitchSegments: [],
    };
    track.clips.push(clip);
    const end = start + buffer.duration;
    const length = Math.max(state.length, Math.ceil(end + 3));
    const assets = opts.assetKind
      ? [
          ...state.assets,
          {
            id: uid('asset'),
            bufferId,
            name: opts.fileName ?? name,
            duration: buffer.duration,
            sampleRate: buffer.sampleRate,
            channels: buffer.numberOfChannels,
            kind: opts.assetKind,
            createdAt: Date.now(),
          },
        ]
      : state.assets;
    const wasPlaying = state.isPlaying;
    this.commit(
      {
        tracks,
        length,
        assets,
        selectedTrackId: track.id,
        selectedClipId: clip.id,
        playhead: start,
      },
      true,
    );
    if (wasPlaying) this.restart();
  }

  addAssetToTimeline(bufferId: string, kind: TrackKind, name: string) {
    const buf = engine.getBuffer(bufferId);
    if (!buf) {
      this.toast('원본 오디오를 찾을 수 없습니다.', 'err');
      return;
    }
    this.addClip(buf, kind, name, this.state.playhead);
    this.toast(`${name} 트랙을 추가했습니다.`, 'ok');
  }

  async uploadFiles(files: FileList | File[], kind: 'mr' | 'vocal' = 'mr') {
    const list = Array.from(files);
    if (!list.length) return;
    this.toast(`오디오 파일을 ${kind === 'vocal' ? '보컬' : 'MR'}로 불러오는 중…`, 'info');
    for (const file of list) {
      try {
        const buffer = await engine.decodeFile(file);
        this.addClip(buffer, kind, file.name.replace(/\.[^.]+$/, ''), this.state.playhead, {
          assetKind: 'upload',
          fileName: file.name,
        });
        // 들여온 파일이 얼마나 뜨거운지 바로 보여 준다(0dBFS 정규화 파일이 흔하다).
        const peakDb = 20 * Math.log10(Math.max(peakOfBuffer(buffer), 1e-6));
        this.toast(
          `${file.name} · ${buffer.duration.toFixed(1)}초 · ${(buffer.sampleRate / 1000).toFixed(1)}kHz ` +
            `${buffer.numberOfChannels}ch · 피크 ${peakDb.toFixed(1)}dBFS · ${kind === 'vocal' ? '보컬' : 'MR'} 트랙에 추가됨`,
          'ok',
        );
      } catch (err) {
        this.toast(`${file.name} 디코딩 실패: ${(err as Error).message}`, 'err');
      }
    }
  }

  async generateSampleMR() {
    const { bpm, master } = this.state;
    const buffer = renderBackingTrack({
      bpm,
      key: master.pitch.key,
      scale: master.pitch.scale,
      sampleRate: 48000,
    });
    this.addClip(buffer, 'mr', `샘플 MR · ${master.pitch.key} ${master.pitch.scale === 'minor' ? '단조' : '장조'} ${bpm}BPM`, this.state.playhead, {
      assetKind: 'mr',
    });
    this.toast('샘플 MR(8마디)을 생성했습니다.', 'ok');
  }

  addTestAudio() {
    const buffer = renderTestTone({
      bpm: this.state.bpm,
      key: this.state.master.pitch.key,
      scale: this.state.master.pitch.scale,
      sampleRate: 48000,
    });
    this.addClip(buffer, 'test', '테스트 오디오', this.state.playhead, { assetKind: 'test' });
    this.toast('테스트 오디오 트랙을 만들었습니다.', 'ok');
  }

  recordVirtualTake() {
    const takes = selectTakes(this.state).length;
    const buffer = renderVocalTake({
      bpm: this.state.bpm,
      key: this.state.master.pitch.key,
      scale: this.state.master.pitch.scale,
      sampleRate: 48000,
      seed: 10 + takes * 7,
    });
    this.addClip(buffer, 'vocal', `가상 보컬 ${takes + 1}`, this.state.playhead);
    this.toast('가상 마이크로 보컬 테이크를 만들었습니다. (음정 드리프트 포함)', 'ok');
  }

  /* ------------------------------------------------------ karaoke MR search */

  private patchMr(patch: Partial<MrSearchState>) {
    this.commit({ mr: { ...this.state.mr, ...patch } });
  }

  /** Remembers a used MR in "최근 사용한 MR" (localStorage). */
  private rememberMrPick(result: MrResult) {
    const pick: MrRecentPick = {
      id: result.id,
      source: result.source,
      title: result.title,
      channel: result.channel,
      videoId: result.videoId,
      audioUrl: result.audioUrl,
      at: Date.now(),
    };
    const mr = { ...this.state.mr, recentPicks: [pick, ...this.state.mr.recentPicks.filter((p) => p.id !== pick.id)].slice(0, 8) };
    this.commit({ mr });
    saveMrHistory(mr);
  }

  setMrQuery(query: string) {
    this.patchMr({ query });
  }

  setMrLink(linkInput: string) {
    this.patchMr({ linkInput });
  }

  setMrTab(tab: MrSource) {
    if (this.state.mr.tab === tab) return;
    this.patchMr({ tab, status: 'idle', results: [], error: null, via: null, selected: null, playerOpen: false, playerError: null });
  }

  setMrKeyword(keyword: MrKeyword) {
    this.patchMr({ keyword });
  }

  /** Runs a real search against the active source (YouTube karaoke or free instrumental files). */
  async searchMr(term?: string) {
    const mr = this.state.mr;
    const base = (term ?? mr.query).trim();
    if (!base) {
      this.toast('곡 제목을 입력해 주세요.', 'err');
      return;
    }
    // the karaoke keyword suffix only makes sense for the YouTube search
    const tab = mr.tab;
    const query = tab === 'youtube' ? [base, mr.keyword].filter(Boolean).join(' ') : base;
    const recentSearches = [base, ...mr.recentSearches.filter((s) => s !== base)].slice(0, 8);
    const next: MrSearchState = { ...mr, query: base, status: 'loading', error: null, via: null, recentSearches };
    this.commit({ mr: next });
    saveMrHistory(next);
    try {
      const res = tab === 'youtube' ? await searchKaraoke(query) : await searchInstrumentals(query);
      if (this.state.mr.tab !== tab) return; // the tab changed while the request was in flight
      this.patchMr({ status: 'done', results: res.results, via: res.via, error: null });
      if (!res.results.length) this.toast('검색 결과가 없습니다. 제목이나 키워드를 바꿔 보세요.', 'info');
    } catch (err) {
      if (this.state.mr.tab !== tab) return;
      this.patchMr({ status: 'error', results: [], error: (err as Error).message, via: null });
    }
  }

  selectMr(result: MrResult) {
    if (result.source === 'youtube') {
      this.patchMr({
        selected: result,
        playerOpen: true,
        playToken: this.state.mr.playToken + 1,
        linkInput: '',
        playerError: null,
      });
      this.rememberMrPick(result);
    } else {
      this.patchMr({ selected: result, playerOpen: false, linkInput: '', playerError: null });
    }
  }

  /** Restarts the embed from the beginning. */
  replayMr() {
    const sel = this.state.mr.selected;
    if (!sel || sel.source !== 'youtube') return;
    this.patchMr({ playerOpen: true, playToken: this.state.mr.playToken + 1, playerError: null });
  }

  /** Called by the embedded player when it cannot play (101/150 = owner blocked external playback). */
  setMrPlayerError(message: string, videoId?: string) {
    // late messages from a player that was already closed must not reopen the error box
    if (!this.state.mr.playerOpen) return;
    let blockedIds = this.state.mr.blockedIds;
    if (videoId && !blockedIds.includes(videoId)) {
      blockedIds = [videoId, ...blockedIds].slice(0, 60);
      saveBlockedIds(blockedIds);
    }
    this.patchMr({ playerError: message, blockedIds });
  }

  clearMrPlayerError() {
    if (this.state.mr.playerError) this.patchMr({ playerError: null });
  }

  stopMrPlayer() {
    this.patchMr({ playerOpen: false, playerError: null });
  }

  /** Fallback path: a pasted YouTube link becomes a playable MR. */
  openMrLink() {
    const id = parseYoutubeId(this.state.mr.linkInput);
    if (!id) {
      this.toast('유튜브 링크에서 영상 ID를 찾지 못했습니다. 예: https://youtu.be/dQw4w9WgXcQ', 'err');
      return;
    }
    const result = youtubeResultFromId(id);
    this.patchMr({ selected: result, playerOpen: true, playToken: this.state.mr.playToken + 1, linkInput: '', playerError: null });
    this.rememberMrPick(result);
    this.toast('붙여넣은 유튜브 MR을 열었습니다.', 'ok');
  }

  /** Plays the backing and starts a voice take against it (mic recording, no audio extraction). */
  async useMrForRecording() {
    const sel = this.state.mr.selected;
    if (!sel || sel.source !== 'youtube') {
      this.toast('먼저 유튜브 노래방 결과를 골라 주세요.', 'err');
      return;
    }
    if (this.state.isPlaying) this.pause();
    this.commit({ playhead: 0 });
    this.patchMr({ playerOpen: true, playToken: this.state.mr.playToken + 1, playerError: null });
    if (!this.state.isRecording) await this.toggleRecord();
    this.rememberMrPick(sel);
    this.toast('반주가 처음부터 재생됩니다. 헤드폰을 쓰고 함께 불러 주세요. (반주는 유튜브에서 재생, 목소리만 테이크로 녹음)', 'ok');
  }

  /** Downloads a CC-licensed instrumental and decodes it straight into an MR track. */
  async loadMrFile(result: MrResult) {
    if (this.state.mr.fileBusyId) return;
    if (!result.audioUrl) {
      this.toast('이 결과에는 내려받을 오디오 파일이 없습니다.', 'err');
      return;
    }
    this.patchMr({ fileBusyId: result.id, selected: result });
    this.toast('반주 파일을 내려받는 중…', 'info');
    try {
      const blob = await fetchInstrumental(result.audioUrl);
      const ext = (blob.type.split('/')[1] || 'mp3').replace('mpeg', 'mp3').split(';')[0];
      const file = new File([blob], `${result.title}.${ext}`, { type: blob.type || 'audio/mpeg' });
      const buffer = await engine.decodeFile(file);
      this.addClip(buffer, 'mr', result.title, this.state.playhead, { assetKind: 'mr', fileName: result.title });
      this.rememberMrPick(result);
      this.toast(`${result.title} · ${buffer.duration.toFixed(1)}초 MR 트랙에 추가했습니다.`, 'ok');
    } catch (err) {
      this.toast(`반주 파일을 불러오지 못했습니다 (${(err as Error).message}). 다른 결과를 골라 주세요.`, 'err');
    } finally {
      this.patchMr({ fileBusyId: null });
    }
  }

  clearMrHistory() {
    const mr = { ...this.state.mr, recentSearches: [], recentPicks: [] };
    this.commit({ mr });
    saveMrHistory(mr);
  }

  /* ------------------------------------- original song → backing (MR) */

  private patchVr(patch: Partial<VocalRemoveState>) {
    this.commit({ vocalRemove: { ...this.state.vocalRemove, ...patch } });
  }

  setVrStrength(strength: MrRemoveStrength) {
    this.patchVr({ strength });
  }

  setVrAutoAdd(autoAdd: boolean) {
    this.patchVr({ autoAdd });
  }

  /** 원곡 파일을 디코딩해 "분리 대기" 상태로 둔다(트랙에는 아직 넣지 않음). */
  async loadRemovalSong(file: File) {
    const vr = this.state.vocalRemove;
    if (vr.status === 'running') return;
    engine.stopPreview();
    this.patchVr({
      status: 'loading',
      step: `${file.name} 여는 중`,
      progress: 0.1,
      error: null,
      sourceName: file.name.replace(/\.[^.]+$/, ''),
      sourceBufferId: null,
      sourceDuration: 0,
      sourceChannels: 0,
      resultBufferId: null,
      stats: null,
      previewing: null,
      addedClipId: null,
    });
    try {
      const buffer = await engine.decodeFile(file);
      const bufferId = engine.addBuffer(buffer);
      this.patchVr({
        status: 'ready',
        step: '',
        progress: 0,
        sourceBufferId: bufferId,
        sourceDuration: buffer.duration,
        sourceChannels: buffer.numberOfChannels,
      });
      this.toast(
        `${file.name} · ${buffer.duration.toFixed(1)}초 · ${buffer.numberOfChannels >= 2 ? '스테레오' : '모노'} · 반주 분리 준비 완료`,
        'ok',
      );
    } catch (err) {
      this.patchVr({
        status: 'error',
        step: '',
        progress: 0,
        error: `파일을 열지 못했습니다: ${(err as Error).message}`,
        sourceName: null,
      });
      this.toast(`원곡 파일을 열지 못했습니다: ${(err as Error).message}`, 'err');
    }
  }

  /** 선택한 강도로 보컬을 지워 반주 버퍼를 만든다(자동 적재 옵션이 켜져 있으면 MR 트랙에도 바로 넣는다). */
  async runVocalRemove() {
    const vr = this.state.vocalRemove;
    if (vr.status === 'running') return;
    const source = vr.sourceBufferId ? engine.getBuffer(vr.sourceBufferId) : undefined;
    if (!source) {
      this.toast('원곡 음원 파일을 먼저 선택해 주세요.', 'err');
      return;
    }
    const strength = vr.strength;
    engine.stopPreview();
    this.patchVr({
      status: 'running',
      step: '대역 분리 · 중앙(센터) 성분 계산',
      progress: 0.15,
      previewing: null,
      error: null,
    });
    await new Promise((r) => setTimeout(r, 40)); // 진행 표시를 먼저 그린다
    try {
      const { buffer, stats } = removeVocals(source, strength);
      this.patchVr({ progress: 0.85, step: '스테레오 복원 · 정규화' });
      await new Promise((r) => setTimeout(r, 20));
      const resultBufferId = engine.addBuffer(buffer);
      // 이전 결과로 만든 클립은 addedClipId로 계속 기억해 둔다 — 같은 원곡을 다시 분리하면
      // (자동/수동 모두) 그 클립을 새 결과로 바꾸고, 같은 자리에 클립을 또 쌓지 않는다(이중 재생 방지).
      this.patchVr({ status: 'done', step: '', progress: 1, resultBufferId, stats });
      if (this.state.vocalRemove.autoAdd) this.addRemovalToTimeline(true);
      this.toast(
        `반주 분리 완료 · ${stats.mode === 'stereo' ? '센터 소거' : '모노 폴백'} · 중역 ${stats.bands.midDb.toFixed(1)}dB · ${(stats.elapsedMs / 1000).toFixed(1)}초`,
        'ok',
      );
    } catch (err) {
      this.patchVr({ status: 'error', step: '', progress: 0, error: `반주 분리 실패: ${(err as Error).message}` });
      this.toast(`반주 분리에 실패했습니다: ${(err as Error).message}`, 'err');
    }
  }

  /**
   * 분리된 반주를 2번 칼럼 MR 트랙에 적재한다.
   * 같은 원곡으로 만든 이전 결과 클립이 아직 그대로(이름·길이·튠 그대로) 남아 있으면 새 결과로 바꿔 넣고,
   * 아니면 재생 헤드 자리에 새 클립을 추가한다.
   */
  addRemovalToTimeline(silent = false) {
    const vr = this.state.vocalRemove;
    const buf = vr.resultBufferId ? engine.getBuffer(vr.resultBufferId) : undefined;
    if (!buf) {
      if (!silent) this.toast('분리된 반주가 없습니다. 먼저 반주(MR) 분리를 실행해 주세요.', 'err');
      return;
    }
    const name = `${vr.sourceName ?? '원곡'} (MR)`;
    const old = vr.addedClipId ? findClipIn(this.state, vr.addedClipId) : null;
    const untouched =
      !!old &&
      old.track.kind === 'mr' &&
      old.clip.name === name &&
      Math.abs(old.clip.duration - (vr.stats?.duration ?? old.clip.duration)) < 0.01 &&
      (old.clip.pitchSemis ?? 0) === 0 &&
      (old.clip.pitchCents ?? 0) === 0 &&
      (old.clip.pitchSegments ?? []).length === 0 &&
      (old.clip.tuneNotes ?? []).length === 0;
    if (untouched && old) {
      const bufferId = vr.resultBufferId as string;
      const tracks = this.state.tracks.map((t) =>
        t.id !== old.track.id
          ? t
          : {
              ...t,
              clips: t.clips.map((c) =>
                c.id !== old.clip.id ? c : { ...c, bufferId, duration: buf.duration, offset: 0, name },
              ),
            },
      );
      this.commit({ tracks, selectedTrackId: old.track.id, selectedClipId: old.clip.id }, true);
      if (!silent) this.toast(`MR 트랙의 ‘${name}’을 새 분리 결과로 바꿨습니다 · ${buf.duration.toFixed(1)}초`, 'ok');
      return;
    }
    this.addClip(buf, 'mr', name, this.state.playhead, {
      assetKind: 'mr',
      fileName: `${name}.wav`,
      bufferId: vr.resultBufferId ?? undefined,
    });
    this.patchVr({ addedClipId: this.state.selectedClipId });
    if (!silent) this.toast(`‘${name}’을 MR 트랙에 넣었습니다 · ${buf.duration.toFixed(1)}초`, 'ok');
  }

  /** 분리된 반주를 16bit WAV로 내려받는다. */
  downloadVocalRemove() {
    const vr = this.state.vocalRemove;
    const buf = vr.resultBufferId ? engine.getBuffer(vr.resultBufferId) : undefined;
    if (!buf) {
      this.toast('먼저 반주(MR) 분리를 실행해 주세요.', 'err');
      return;
    }
    const blob = encodeWav(buf);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${vr.sourceName ?? '원곡'} (MR).wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    this.toast(`MR WAV 저장 · ${(blob.size / 1024 / 1024).toFixed(1)}MB · 16bit ${Math.round(buf.sampleRate / 1000)}kHz`, 'ok');
  }

  /** 원곡 ↔ 분리된 MR 미리듣기 토글. */
  previewVocalRemove(which: 'source' | 'result') {
    const vr = this.state.vocalRemove;
    const id = which === 'source' ? vr.sourceBufferId : vr.resultBufferId;
    if (!id) {
      this.toast(which === 'source' ? '원곡 파일을 먼저 선택해 주세요.' : '분리된 반주가 아직 없습니다.', 'err');
      return;
    }
    if (vr.previewing === which) {
      engine.stopPreview();
      this.patchVr({ previewing: null });
      return;
    }
    this.patchVr({ previewing: which });
    void engine.previewBuffer(id, () => {
      if (this.state.vocalRemove.previewing === which) this.patchVr({ previewing: null });
    });
  }

  /* ------------------------------------------------------------ pattern */

  setPatternInstrument(instrument: InstrumentKind) {
    this.commit({ pattern: { instrument, steps: defaultPattern(instrument) } });
  }

  togglePatternStep(row: number, col: number) {
    const { pattern } = this.state;
    const steps = pattern.steps.map((r, i) => (i === row ? r.map((v, j) => (j === col ? !v : v)) : r));
    this.commit({ pattern: { ...pattern, steps } });
  }

  async previewPattern() {
    const { pattern, bpm, master } = this.state;
    const buffer = renderPattern(pattern.steps, pattern.instrument, {
      bpm,
      key: master.pitch.key,
      scale: master.pitch.scale,
      sampleRate: 48000,
    });
    const id = engine.addBuffer(buffer);
    await engine.previewBuffer(id);
  }

  addPatternTrack() {
    const { pattern, bpm, master } = this.state;
    const shape = patternShape(pattern.instrument);
    const hasAny = pattern.steps.some((r) => r.some(Boolean));
    if (!hasAny) {
      this.toast('패턴에 음을 먼저 찍어 주세요.', 'err');
      return;
    }
    const buffer = renderPattern(Array.from({ length: shape.rows }, (_, r) => [...pattern.steps[r]]), pattern.instrument, {
      bpm,
      key: master.pitch.key,
      scale: master.pitch.scale,
      sampleRate: 48000,
    });
    const existing = this.state.tracks.filter((t) => t.name.startsWith(INST_NAMES[pattern.instrument])).length;
    const name = `${INST_NAMES[pattern.instrument]} ${existing + 1}`;
    this.addClip(buffer, 'inst', name, this.state.playhead, { virtual: true });
    this.toast(`${name} 트랙을 추가했습니다.`, 'ok');
  }

  /* -------------------------------------------------------------- tracks */

  addEmptyTrack(kind: TrackKind) {
    const tracks = [...this.state.tracks, newTrack(kind, kind === 'vocal' ? `보컬 ${this.state.tracks.length + 1}` : '새 트랙', this.state.tracks.length)];
    this.commit({ tracks }, true);
  }

  removeTrack(id: string) {
    const tracks = this.state.tracks.filter((t) => t.id !== id);
    this.commit({ tracks, selectedTrackId: null, selectedClipId: null }, true);
  }

  renameTrack(id: string, name: string) {
    this.commit({ tracks: this.state.tracks.map((t) => (t.id === id ? { ...t, name } : t)) }, true);
  }

  selectTrack(id: string | null) {
    this.commit({ selectedTrackId: id });
  }

  selectClip(trackId: string, clipId: string) {
    this.commit({ selectedTrackId: trackId, selectedClipId: clipId });
  }

  /**
   * MR ↔ 보컬 전환. An already-recorded vocal file that was uploaded as an MR can be switched
   * to a vocal track so it gets vocal FX, the automatic pitch correction and the tune editor.
   */
  setTrackKind(trackId: string, kind: 'mr' | 'vocal') {
    const track = this.state.tracks.find((t) => t.id === trackId);
    if (!track || track.kind === kind) return;
    const tracks = this.state.tracks.map((t) =>
      t.id !== trackId ? t : { ...t, kind, color: COLORS[kind] },
    );
    this.commit({ tracks, selectedTrackId: trackId }, true);
    this.toast(
      kind === 'vocal'
        ? `‘${track.name}’ → 보컬 트랙 · 믹싱·마스터링·튠 에디터에서 그대로 사용할 수 있습니다.`
        : `‘${track.name}’ → MR 트랙으로 바꿨습니다.`,
      'ok',
    );
  }

  setTrackVolume(id: string, volume: number) {
    this.commit({
      tracks: this.state.tracks.map((t) => (t.id === id ? { ...t, volume: clamp(volume, 0, 1.5) } : t)),
      mixBalance: 0,
    });
  }

  setTrackPan(id: string, pan: number) {
    this.commit({ tracks: this.state.tracks.map((t) => (t.id === id ? { ...t, pan: clamp(pan, -1, 1) } : t)) });
  }

  toggleMute(id: string) {
    this.commit({ tracks: this.state.tracks.map((t) => (t.id === id ? { ...t, mute: !t.mute } : t)) });
  }

  toggleSolo(id: string) {
    this.commit({ tracks: this.state.tracks.map((t) => (t.id === id ? { ...t, solo: !t.solo } : t)) });
  }

  setMixBalance(v: number) {
    const balance = clamp(v, -1, 1);
    const vocal = this.state.tracks.find((t) => t.kind === 'vocal');
    const mr = this.state.tracks.find((t) => t.kind === 'mr');
    const tracks = this.state.tracks.map((t) => {
      if (vocal && t.id === vocal.id) return { ...t, volume: clamp(0.95 * (1 + balance * 0.55), 0.1, 1.3) };
      if (mr && t.id === mr.id) return { ...t, volume: clamp(0.85 * (1 - balance * 0.5), 0.05, 1.2) };
      return t;
    });
    this.commit({ tracks, mixBalance: balance });
  }

  setTrackFx(id: string, patch: Partial<TrackFx>) {
    const tracks = this.state.tracks.map((t) => {
      if (t.id !== id) return t;
      return {
        ...t,
        fx: {
          ...t.fx,
          ...patch,
          eq: { ...t.fx.eq, ...(patch.eq ?? {}) },
          comp: { ...t.fx.comp, ...(patch.comp ?? {}) },
          gate: { ...t.fx.gate, ...(patch.gate ?? {}) },
        },
      };
    });
    this.commit({ tracks });
  }

  /* --------------------------------------------------------------- clips */

  updateClipGeometry(trackId: string, clipId: string, next: { start: number; offset: number; duration: number }) {
    const tracks = this.state.tracks.map((t) =>
      t.id !== trackId
        ? t
        : {
            ...t,
            clips: t.clips.map((c) =>
              c.id !== clipId
                ? c
                : {
                    ...c,
                    start: Math.max(0, next.start),
                    offset: Math.max(0, next.offset),
                    duration: Math.max(0.05, next.duration),
                  },
            ),
          },
    );
    const length = Math.max(24, Math.ceil(maxEnd(tracks) + 3));
    this.commit({ tracks, length }, true);
  }

  setClipProps(trackId: string, clipId: string, patch: Partial<Clip>) {
    this.commit(
      {
        tracks: this.state.tracks.map((t) =>
          t.id !== trackId ? t : { ...t, clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)) },
        ),
      },
      true,
    );
  }

  splitAtPlayhead() {
    const sel = selectSelectedClip(this.state);
    const ph = this.state.playhead;
    let target = sel;
    if (!target) {
      const track = this.state.tracks.find((t) => t.clips.some((c) => ph > c.start && ph < c.start + c.duration));
      const clip = track?.clips.find((c) => ph > c.start && ph < c.start + c.duration);
      if (track && clip) target = { track, clip };
    }
    if (!target) {
      this.toast('재생 헤드를 클립 안에 두고 자를 클립을 선택하세요.', 'err');
      return;
    }
    const { track, clip } = target;
    if (ph <= clip.start + 0.02 || ph >= clip.start + clip.duration - 0.02) {
      this.toast('재생 헤드가 클립 경계에 있습니다. 클립 안쪽으로 옮겨 주세요.', 'err');
      return;
    }
    const leftDur = ph - clip.start;
    const rightDur = clip.duration - leftDur;
    const right: Clip = {
      ...clip,
      id: uid('clip'),
      name: `${clip.name} (2)`,
      start: ph,
      offset: clip.offset + leftDur,
      duration: rightDur,
      fadeIn: Math.min(0.01, rightDur / 4),
      layer: clip.layer + 1,
    };
    const tracks = this.state.tracks.map((t) =>
      t.id !== track.id
        ? t
        : {
            ...t,
            clips: t.clips.flatMap((c) =>
              c.id !== clip.id
                ? [c]
                : [{ ...c, duration: leftDur, fadeOut: Math.min(c.fadeOut, leftDur / 4) }, right],
            ),
          },
    );
    this.commit({ tracks, selectedClipId: right.id }, true);
    this.toast('클립을 재생 헤드에서 나눴습니다.', 'ok');
  }

  deleteClip() {
    const sel = selectSelectedClip(this.state);
    if (!sel) {
      this.toast('삭제할 클립을 먼저 선택하세요.', 'err');
      return;
    }
    const tracks = this.state.tracks.map((t) =>
      t.id !== sel.track.id ? t : { ...t, clips: t.clips.filter((c) => c.id !== sel.clip.id) },
    );
    this.commit({ tracks, selectedClipId: null }, true);
  }

  duplicateClip() {
    const sel = selectSelectedClip(this.state);
    if (!sel) {
      this.toast('복제할 클립을 선택하세요.', 'err');
      return;
    }
    const copy: Clip = {
      ...sel.clip,
      id: uid('clip'),
      name: `${sel.clip.name} 복사`,
      start: sel.clip.start + sel.clip.duration + 0.2,
      layer: sel.clip.layer + 1,
    };
    const tracks = this.state.tracks.map((t) => (t.id !== sel.track.id ? t : { ...t, clips: [...t.clips, copy] }));
    const length = Math.max(24, Math.ceil(maxEnd(tracks) + 3));
    this.commit({ tracks, length, selectedClipId: copy.id }, true);
  }

  normalizeClip() {
    const sel = selectSelectedClip(this.state);
    if (!sel) return;
    const buffer = engine.getBuffer(sel.clip.bufferId);
    if (!buffer) return;
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    }
    if (peak <= 0) return;
    const gain = clamp(0.89 / peak, 0.2, 4);
    this.setClipProps(sel.track.id, sel.clip.id, { gain });
    this.toast(`클립 게인 ${(20 * Math.log10(gain)).toFixed(1)} dB로 정규화했습니다.`, 'ok');
  }

  moveTake(clipId: string, direction: -1 | 1) {
    const takes = selectTakes(this.state);
    const idx = takes.findIndex((t) => t.clip.id === clipId);
    const swapIdx = idx + direction;
    if (idx < 0 || swapIdx < 0 || swapIdx >= takes.length) return;
    const a = takes[idx];
    const b = takes[swapIdx];
    const tracks = this.state.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) => {
        if (c.id === a.clip.id) return { ...c, layer: b.clip.layer };
        if (c.id === b.clip.id) return { ...c, layer: a.clip.layer };
        return c;
      }),
    }));
    this.commit({ tracks }, true);
  }

  /* -------------------------------------------------------------- master */

  setMaster(patch: Partial<MasterSettings>) {
    const master: MasterSettings = {
      ...this.state.master,
      ...patch,
      eq: { ...this.state.master.eq, ...(patch.eq ?? {}) },
      comp: { ...this.state.master.comp, ...(patch.comp ?? {}) },
      pitch: { ...this.state.master.pitch, ...(patch.pitch ?? {}) },
    };
    const structural = patch.pitch !== undefined;
    this.commit({ master }, structural);
  }

  setPitch(patch: Partial<PitchSettings>) {
    this.setMaster({ pitch: { ...this.state.master.pitch, ...patch } as PitchSettings });
  }

  setBypass(bypass: boolean) {
    this.commit({ master: { ...this.state.master, bypass } }, true);
  }

  setZoom(z: number) {
    this.commit({ zoom: clamp(z, 8, 160) });
  }

  /* ------------------------------------------------------------ analysis */

  async analyzeVocal() {
    const vocal = this.state.tracks.find((t) => t.kind === 'vocal' && t.clips.length);
    if (!vocal) {
      this.toast('분석할 보컬 테이크가 없습니다. 녹음이나 가상 마이크를 사용해 보세요.', 'err');
      return;
    }
    const clip = vocal.clips[0];
    const buffer = engine.getBuffer(clip.bufferId);
    if (!buffer) return;
    this.commit({ pitchInfo: { ...this.state.pitchInfo, status: 'running' } });
    await new Promise((r) => setTimeout(r, 30));
    const detected = detectKey(buffer);
    const pitch = analyzePitch(buffer, detected.key, detected.scale);
    this.commit({
      pitchInfo: {
        status: 'done',
        key: detected.key,
        scale: detected.scale,
        cents: pitch.meanAbsCents,
        voiced: pitch.voicedRatio,
        notes: pitch.frames.filter((f) => f.clarity > 0.6).length,
      },
      master: {
        ...this.state.master,
        pitch: { ...this.state.master.pitch, key: detected.key, scale: detected.scale },
      },
    });
    this.toast(`보컬 분석 완료 · ${detected.key} ${detected.scale === 'minor' ? '단조' : '장조'} · 평균 편차 ${pitch.meanAbsCents.toFixed(0)} cents`, 'ok');
  }

  /* ------------------------------------------------------------- AI fix */

  async runAutoFix() {
    if (this.state.ai.running) return;
    if (!this.state.tracks.some((t) => t.clips.length)) {
      this.toast('먼저 MR을 추가하거나 녹음해 주세요.', 'err');
      return;
    }
    const setStep = (progress: number, step: string) =>
      this.commit({ ai: { ...this.state.ai, running: true, progress, step, result: null } });

    setStep(0.04, '믹스 렌더링 · 라우드니스 측정');
    try {
      const st = this.state;
      const mix = await engine.renderProject(st, 'mix');
      const before = engine.measure(mix);
      const spec = spectrumStats(mix);
      const detected = detectKey(mix);

      setStep(0.38, '주파수 · 다이내믹스 분석');
      const targetShares = { low: 0.32, mid: 0.46, high: 0.22 };
      const eq = {
        low: clamp(10 * Math.log10(targetShares.low / Math.max(spec.low, 1e-4)) * 0.45, -6, 6),
        mid: clamp(10 * Math.log10(targetShares.mid / Math.max(spec.mid, 1e-4)) * 0.4, -6, 6),
        high: clamp(10 * Math.log10(targetShares.high / Math.max(spec.high, 1e-4)) * 0.5, -6, 6),
      };
      const crest = before.peakDb - before.lufs;
      const comp = {
        on: true,
        threshold: crest > 14 ? -22 : crest > 10 ? -16 : -10,
        ratio: crest > 14 ? 3.5 : 2.2,
        makeup: 1.5,
      };

      setStep(0.56, '보컬 음정 · 톤 보정');
      const vocalTrack = this.state.tracks.find((t) => t.kind === 'vocal' && t.clips.length);
      let cents = 0;
      let strength = 55;
      let tuneKey = detected.key;
      let tuneScale: ScaleName = detected.scale;
      if (vocalTrack) {
        const buf = engine.getBuffer(vocalTrack.clips[0].bufferId);
        if (buf) {
          const frames = detectPitchFrames(buf);
          const deviation = (key: string, scale: ScaleName) => {
            let sum = 0;
            let n = 0;
            for (const f of frames) {
              if (f.clarity < 0.6 || f.freq <= 0) continue;
              const midi = 69 + 12 * Math.log2(f.freq / 440);
              sum += Math.abs(nearestInScale(midi, key, scale) - midi) * 100;
              n++;
            }
            return n ? sum / n : 9999;
          };
          const candidates: [string, ScaleName][] = [
            [detected.key, detected.scale],
            [st.master.pitch.key, st.master.pitch.scale],
          ];
          let bestDev = Infinity;
          for (const [k, sc] of candidates) {
            const dev = deviation(k, sc);
            if (dev < bestDev - 0.5) {
              bestDev = dev;
              tuneKey = k;
              tuneScale = sc;
            }
          }
          const pitch = analyzePitch(buf, tuneKey, tuneScale);
          cents = pitch.meanAbsCents;
          strength = clamp(45 + cents * 1.1, 45, 92);
          buildCorrectionCurve(buf, tuneKey, tuneScale, strength);
          this.commit({
            pitchInfo: {
              status: 'done',
              key: tuneKey,
              scale: tuneScale,
              cents: pitch.meanAbsCents,
              voiced: pitch.voicedRatio,
              notes: pitch.frames.filter((f) => f.clarity > 0.6).length,
            },
          });
        }
      }

      const gainDb = clamp(st.master.targetLufs - before.lufs, -12, 18);
      const reverb = clamp(0.14 + (0.5 - spec.mid) * 0.15, 0.08, 0.28);
      const tracks = this.state.tracks.map((t) => {
        if (t.kind === 'vocal') {
          return {
            ...t,
            volume: 0.95,
            fx: {
              ...t.fx,
              eq: { low: -1.5, mid: 2, high: 1.5 },
              comp: { on: true, threshold: -26, ratio: 3, makeup: 4 },
              reverb,
              delay: 0.07,
              gate: { on: true, threshold: -52 },
            },
          };
        }
        if (t.kind === 'mr') return { ...t, volume: 0.82 };
        return t;
      });
      const nextMaster: MasterSettings = {
        ...st.master,
        eq,
        comp,
        limiterOn: true,
        ceilingDb: -1,
        gainDb,
        targetLufs: st.master.targetLufs,
        bypass: false,
        pitch: { on: true, key: tuneKey, scale: tuneScale, strength },
      };
      const next = { ...this.state, tracks, master: nextMaster };
      this.state = next;
      this.emit();
      if (this.state.isPlaying) this.restart();

      setStep(0.8, '마스터링 리미터 · -14 LUFS 타깃');
      const out = await renderMastered(next, gainDb);
      const after = { lufs: out.lufs, peakDb: out.peakDb };

      const notes = [
        `조성 ${tuneKey} ${tuneScale === 'minor' ? '단조' : '장조'} (검출 ${detected.key} ${detected.scale === 'minor' ? '단조' : '장조'})`,
        `EQ 저 ${eq.low.toFixed(1)}dB · 중 ${eq.mid.toFixed(1)}dB · 고 ${eq.high.toFixed(1)}dB`,
        `컴프레서 ${comp.threshold}dB / ${comp.ratio}:1 (크레스트 ${crest.toFixed(1)}dB)`,
        `리버브 ${(reverb * 100).toFixed(0)}% · 게인 ${out.gain.toFixed(1)}dB`,
        `음정 보정 ${strength.toFixed(0)}% (평균 편차 ${cents.toFixed(0)} cents)`,
      ];
      const result: AIResult = {
        key: tuneKey,
        scale: tuneScale,
        lufsBefore: before.lufs,
        lufsAfter: after.lufs,
        peakBefore: before.peakDb,
        peakAfter: after.peakDb,
        gainDb: out.gain,
        eq,
        comp,
        reverb,
        pitchStrength: strength,
        pitchCents: cents,
        notes,
      };
      this.commit({
        ai: { running: false, progress: 1, step: '완료', result },
        master: { ...nextMaster, gainDb: out.gain },
      });
      this.toast(`AI 자동 수정 완료 · ${before.lufs.toFixed(1)} → ${after.lufs.toFixed(1)} LUFS`, 'ok');
    } catch (err) {
      this.commit({ ai: { running: false, progress: 0, step: '', result: null } });
      this.toast(`AI 자동 수정 실패: ${(err as Error).message}`, 'err');
    }
  }

  resetAiResult() {
    this.commit({ ai: { running: false, progress: 0, step: '', result: null } });
  }

  /* ------------------------------------------------------ genre · reference */

  /** Writes a genre/reference target into the master chain and the vocal track FX. */
  private applyGenreTargets(t: GenreTarget) {
    const master: MasterSettings = {
      ...this.state.master,
      eq: { ...t.eq },
      comp: { ...t.comp, on: true },
      limiterOn: t.limiterOn,
      ceilingDb: t.ceilingDb,
      targetLufs: t.targetLufs,
      gainDb: t.gainDb,
      bypass: false,
      pitch: { ...this.state.master.pitch, on: true, strength: t.pitchStrength },
    };
    const tracks = this.state.tracks.map((track) => {
      if (track.kind === 'vocal') {
        return {
          ...track,
          volume: t.vocalVolume,
          fx: {
            ...track.fx,
            highpass: t.vocalHighpass,
            gate: { ...track.fx.gate, on: true, threshold: t.vocalGate },
            eq: { ...t.vocalEq },
            comp: { ...t.vocalComp, on: true },
            reverb: t.vocalReverb,
            delay: t.vocalDelay,
          },
        };
      }
      if (track.kind === 'mr') return { ...track, volume: t.mrVolume };
      if (track.kind === 'inst') {
        return {
          ...track,
          volume: Math.min(track.volume, t.mrVolume + 0.08),
          fx: { ...track.fx, reverb: Math.round(t.vocalReverb * 0.6 * 100) / 100, delay: Math.round(t.vocalDelay * 0.5 * 100) / 100 },
        };
      }
      return track;
    });
    // structural so a live playback rebuilds the graph (pitch strength / FX change)
    this.commit({ master, tracks }, true);
  }

  private commitGenre(patch: Partial<GenreState>) {
    this.commit({ genre: { ...this.state.genre, ...patch } });
  }

  applyGenrePreset(key: GenreKey) {
    const def = genrePreset(key);
    const t = def.target;
    this.applyGenreTargets(t);
    const notes = [
      `${def.label} 프리셋 — 마스터 EQ 저 ${fmtDbText(t.eq.low)} / 중 ${fmtDbText(t.eq.mid)} / 고 ${fmtDbText(t.eq.high)}dB`,
      `컴프레서 ${t.comp.threshold}dB · ${t.comp.ratio}:1 · 리미터 ${t.ceilingDb.toFixed(1)}dBFS · 타깃 ${t.targetLufs.toFixed(1)} LUFS`,
      `자동 음정 보정 ${t.pitchStrength}% · 게인 ${fmtDbText(t.gainDb)}dB`,
      `보컬 EQ·컴프, 리버브 ${Math.round(t.vocalReverb * 100)}% · 딜레이 ${Math.round(t.vocalDelay * 100)}% 적용`,
    ];
    const result: GenreResult = {
      genre: key,
      source: 'preset',
      label: def.label,
      badge: `저역 ${fmtDbText(t.eq.low)}dB · 고역 ${fmtDbText(t.eq.high)}dB · 타깃 ${t.targetLufs.toFixed(1)} LUFS`,
      lowDb: t.eq.low,
      midDb: t.eq.mid,
      highDb: t.eq.high,
      targetLufs: t.targetLufs,
      measuredLufs: null,
      crestDb: null,
      pitchStrength: t.pitchStrength,
      reverb: t.vocalReverb,
      delay: t.vocalDelay,
      comp: { threshold: t.comp.threshold, ratio: t.comp.ratio },
      keywords: [],
      notes,
      at: Date.now(),
    };
    this.commitGenre({ selected: key, busy: false, step: '', result });
    this.toast(`${def.label} 장르 프리셋 적용 · 타깃 ${t.targetLufs.toFixed(1)} LUFS · 음정 ${t.pitchStrength}%`, 'ok');
  }

  resetGenrePreset() {
    const master: MasterSettings = {
      ...this.state.master,
      eq: { low: 0, mid: 0, high: 0 },
      comp: { on: true, threshold: -18, ratio: 2.5, makeup: 2 },
      limiterOn: true,
      ceilingDb: -1,
      targetLufs: -14,
      gainDb: 0,
      pitch: { ...this.state.master.pitch, on: false },
    };
    const tracks = this.state.tracks.map((track) =>
      track.kind === 'vocal'
        ? {
            ...track,
            volume: 0.9,
            fx: { ...track.fx, highpass: 90, eq: { low: -1, mid: 1, high: 1.5 }, comp: { on: true, threshold: -24, ratio: 3, makeup: 4 }, reverb: 0.16, delay: 0.08 },
          }
        : track,
    );
    this.commit({ master, tracks, genre: { ...this.state.genre, selected: null, result: null, refStats: null, refLabel: null, refBufferId: null, busy: false, step: '' } }, true);
    this.toast('장르·레퍼런스 설정을 기본값으로 되돌렸습니다.', 'info');
  }

  setReferenceInput(text: string) {
    this.commitGenre({ refInput: text });
  }

  /** Text reference: song title / artist / style keywords → auto mix + master. */
  async applyReferenceText() {
    const g = this.state.genre;
    if (g.busy) return;
    const text = g.refInput.trim();
    if (!text) {
      this.toast('레퍼런스 곡명이나 스타일 키워드를 입력해 주세요. 예: 폴킴 - 너를 만나', 'err');
      return;
    }
    if (!this.state.tracks.some((t) => t.clips.length)) {
      this.toast('먼저 MR·보컬을 추가하면 내 믹스와 비교해 매칭합니다.', 'err');
      return;
    }
    const genre = g.selected ?? inferGenre(text);
    const def = genrePreset(genre);
    const profile = buildTextProfile(genre, text);
    await this.runReferenceMatch({
      source: 'text',
      genre,
      label: `${text} · ${def.label}`,
      base: profile.target,
      ref: profile.ref,
      keywords: profile.keywords,
      extraNotes: [`입력 \u201c${text}\u201d → ${def.label} 기준으로 해석`, ...profile.notes],
    });
  }

  /** Reference audio file: FFT band balance + LUFS + crest factor, compared to the current mix. */
  async applyReferenceFile(file: File) {
    if (this.state.genre.busy) return;
    if (!this.state.tracks.some((t) => t.clips.length)) {
      this.toast('먼저 MR·보컬을 추가하면 레퍼런스와 비교해 매칭합니다.', 'err');
      return;
    }
    const genre = this.state.genre.selected ?? 'indie';
    const def = genrePreset(genre);
    this.commitGenre({ busy: true, step: `${file.name} 디코딩 · 스펙트럼 분석`, refLabel: file.name });
    try {
      const buffer = await engine.decodeFile(file);
      const ref = analyzeReference(buffer);
      this.commitGenre({ refStats: ref, refLabel: `${file.name} · ${ref.lufs.toFixed(1)} LUFS / 크레스트 ${ref.crestDb.toFixed(1)}dB` });
      await this.runReferenceMatch({
        source: 'file',
        genre,
        label: file.name,
        base: def.target,
        ref,
        keywords: [],
        extraNotes: [`레퍼런스 분석: ${buffer.duration.toFixed(1)}초 · ${ref.lufs.toFixed(1)} LUFS · 크레스트 ${ref.crestDb.toFixed(1)}dB`],
      });
    } catch (err) {
      this.commitGenre({ busy: false, step: '' });
      this.toast(`레퍼런스 파일 분석 실패: ${(err as Error).message}`, 'err');
    }
  }

  /** Generates a synthetic reference track for the selected genre, then matches it. */
  async generateReferenceSample() {
    if (this.state.genre.busy) return;
    if (!this.state.tracks.some((t) => t.clips.length)) {
      this.toast('먼저 MR·보컬을 추가하면 샘플 레퍼런스와 매칭합니다.', 'err');
      return;
    }
    const genre = this.state.genre.selected ?? 'indie';
    const def = genrePreset(genre);
    this.commitGenre({ busy: true, step: '샘플 레퍼런스 트랙 생성', selected: genre });
    try {
      const buffer = renderReferenceTrack(genre, { sampleRate: 48000, bpm: this.state.bpm });
      const bufferId = engine.addBuffer(buffer);
      const ref = analyzeReference(buffer);
      this.commitGenre({ refStats: ref, refBufferId: bufferId, refLabel: `${def.label} 샘플 레퍼런스 · ${ref.lufs.toFixed(1)} LUFS / 크레스트 ${ref.crestDb.toFixed(1)}dB` });
      await this.runReferenceMatch({
        source: 'sample',
        genre,
        label: `${def.label} 샘플 레퍼런스`,
        base: def.target,
        ref,
        keywords: [],
        extraNotes: [`생성한 샘플 레퍼런스 측정값: ${ref.lufs.toFixed(1)} LUFS · 크레스트 ${ref.crestDb.toFixed(1)}dB`],
      });
    } catch (err) {
      this.commitGenre({ busy: false, step: '' });
      this.toast(`샘플 레퍼런스 생성 실패: ${(err as Error).message}`, 'err');
    }
  }

  previewReferenceSample() {
    const id = this.state.genre.refBufferId;
    if (id) void engine.previewBuffer(id);
  }

  /* --------------------------------------------- manual pitch · beat · key */

  setMixTab(tab: MixTab) {
    this.commit({ mixTab: tab });
  }

  setManualGrid(grid: GridValue) {
    this.commit({ manual: { ...this.state.manual, grid } });
  }

  private gridSeconds(beatsPerBar = 4): number {
    const beat = 60 / this.state.bpm;
    switch (this.state.manual.grid) {
      case '1/4':
        return beat;
      case '1/8':
        return beat / 2;
      case '1/16':
        return beat / 4;
      default:
        return 0;
    }
  }

  /** Manual transpose / fine-tune / speed / nudge for one clip (applies to playback + render). */
  setClipTune(clipId: string, patch: { pitchSemis?: number; pitchCents?: number; speed?: number; nudgeMs?: number }) {
    const found = findClipIn(this.state, clipId);
    if (!found) return;
    const { track, clip } = found;
    const next: Clip = { ...clip };
    if (patch.speed !== undefined) {
      const oldSpeed = clip.speed ?? 1;
      const newSpeed = clamp(Math.round(patch.speed * 100) / 100, 0.85, 1.15);
      const span = clip.duration * oldSpeed;
      const buffer = engine.getBuffer(clip.bufferId);
      const maxSpan = buffer ? Math.max(0.05, buffer.duration - clip.offset) : span;
      next.speed = newSpeed;
      next.duration = clamp(span, 0.05, maxSpan) / newSpeed;
      if (clip.tuneNotes?.length) {
        const k = oldSpeed / newSpeed;
        next.tuneNotes = clip.tuneNotes.map((n) => ({
          ...n,
          start: n.start * k,
          end: n.end * k,
          curve: n.curve.map((p) => ({ t: p.t * k, midi: p.midi })),
        }));
      }
    }
    if (patch.nudgeMs !== undefined) {
      const oldMs = clip.nudgeMs ?? 0;
      const target = clamp(Math.round(patch.nudgeMs), -250, 250);
      next.start = Math.max(0, clip.start + (target - oldMs) / 1000);
      next.nudgeMs = target;
    }
    if (patch.pitchSemis !== undefined) next.pitchSemis = clamp(Math.round(patch.pitchSemis), -12, 12);
    if (patch.pitchCents !== undefined) next.pitchCents = clamp(Math.round(patch.pitchCents), -50, 50);
    const tracks = this.state.tracks.map((t) =>
      t.id !== track.id ? t : { ...t, clips: t.clips.map((c) => (c.id === clip.id ? next : c)) },
    );
    const length = Math.max(24, Math.ceil(maxEnd(tracks) + 3));
    this.commit({ tracks, length, selectedTrackId: track.id, selectedClipId: clip.id }, true);
  }

  addPitchSegment(clipId: string) {
    const found = findClipIn(this.state, clipId);
    if (!found) return;
    const { track, clip } = found;
    const local = clamp(this.state.playhead - clip.start, 0, Math.max(0, clip.duration - 0.1));
    const segment = { id: uid('seg'), start: round2(local), end: round2(Math.min(clip.duration, local + 0.6)), cents: 20 };
    const segments = [...(clip.pitchSegments ?? []), segment].sort((a, b) => a.start - b.start);
    const tracks = this.state.tracks.map((t) =>
      t.id !== track.id ? t : { ...t, clips: t.clips.map((c) => (c.id === clip.id ? { ...c, pitchSegments: segments } : c)) },
    );
    this.commit({ tracks }, true);
    this.toast(`구간 피치 추가 · ${segment.start.toFixed(2)}초부터 ${segment.end.toFixed(2)}초 · +20 cents`, 'ok');
  }

  setPitchSegmentCents(clipId: string, segmentId: string, cents: number) {
    const found = findClipIn(this.state, clipId);
    if (!found) return;
    const { track, clip } = found;
    const value = clamp(Math.round(cents), -100, 100);
    const tracks = this.state.tracks.map((t) =>
      t.id !== track.id
        ? t
        : {
            ...t,
            clips: t.clips.map((c) =>
              c.id !== clip.id
                ? c
                : { ...c, pitchSegments: (c.pitchSegments ?? []).map((s) => (s.id === segmentId ? { ...s, cents: value } : s)) },
            ),
          },
    );
    this.commit({ tracks }, true);
  }

  removePitchSegment(clipId: string, segmentId: string) {
    const found = findClipIn(this.state, clipId);
    if (!found) return;
    const { track, clip } = found;
    const tracks = this.state.tracks.map((t) =>
      t.id !== track.id
        ? t
        : { ...t, clips: t.clips.map((c) => (c.id !== clip.id ? c : { ...c, pitchSegments: (c.pitchSegments ?? []).filter((s) => s.id !== segmentId) })) },
    );
    this.commit({ tracks }, true);
  }

  resetClipTune(clipId: string) {
    const found = findClipIn(this.state, clipId);
    if (!found) return;
    const { track, clip } = found;
    const speed = clip.speed ?? 1;
    const span = clip.duration * speed;
    const tracks = this.state.tracks.map((t) =>
      t.id !== track.id
        ? t
        : {
            ...t,
            clips: t.clips.map((c) =>
              c.id !== clip.id
                ? c
                : {
                    ...c,
                    pitchSemis: 0,
                    pitchCents: 0,
                    speed: 1,
                    pitchSegments: [],
                    duration: span,
                    start: Math.max(0, c.start - (c.nudgeMs ?? 0) / 1000),
                    nudgeMs: 0,
                  },
            ),
          },
    );
    const length = Math.max(24, Math.ceil(maxEnd(tracks) + 3));
    this.commit({ tracks, length }, true);
    this.toast('클립의 수동 음정·박자 설정을 초기화했습니다.', 'info');
  }

  /* --------------------------------------------------- graphic tune editor */

  /** Opens the Melodyne-style pitch editor for a clip (selected clip by default). */
  openTuneEditor(clipId?: string | null) {
    const target = clipId ? findClipIn(this.state, clipId) : selectSelectedClip(this.state);
    if (!target) {
      this.toast('튠 에디터로 열 클립을 먼저 선택하세요. (보컬 테이크 권장)', 'err');
      return;
    }
    if (!engine.hasBuffer(target.clip.bufferId)) {
      this.toast('원본 오디오를 찾을 수 없습니다.', 'err');
      return;
    }
    this.commit({
      tune: { open: true, clipId: target.clip.id, status: 'idle', step: '' },
      selectedTrackId: target.track.id,
      selectedClipId: target.clip.id,
    });
  }

  closeTuneEditor() {
    this.commit({ tune: { ...this.state.tune, open: false, status: 'idle', step: '' } });
  }

  setTuneStatus(status: TuneEditorState['status'], step = '') {
    this.commit({ tune: { ...this.state.tune, status, step } });
  }

  /** Stores the edited syllable blobs on the clip — playback and WAV render pick them up. */
  setTuneNotes(clipId: string, notes: TuneNote[]) {
    const found = findClipIn(this.state, clipId);
    if (!found) return;
    const tracks = this.state.tracks.map((t) =>
      t.id !== found.track.id
        ? t
        : { ...t, clips: t.clips.map((c) => (c.id === clipId ? { ...c, tuneNotes: notes } : c)) },
    );
    this.commit({ tracks }, true);
  }

  resetTuneNotes(clipId: string) {
    const found = findClipIn(this.state, clipId);
    if (!found) return;
    const tracks = this.state.tracks.map((t) =>
      t.id !== found.track.id
        ? t
        : { ...t, clips: t.clips.map((c) => (c.id === clipId ? { ...c, tuneNotes: [] } : c)) },
    );
    this.commit({ tracks }, true);
    this.toast('음절 블록을 원래 피치로 되돌렸습니다.', 'ok');
  }

  snapClipToGrid(clipId: string) {
    const grid = this.gridSeconds();
    if (grid <= 0) {
      this.toast('그리드를 먼저 선택해 주세요. (1/4 · 1/8 · 1/16)', 'err');
      return;
    }
    const found = findClipIn(this.state, clipId);
    if (!found) return;
    const { track, clip } = found;
    const snapped = Math.max(0, Math.round(clip.start / grid) * grid);
    const tracks = this.state.tracks.map((t) =>
      t.id !== track.id ? t : { ...t, clips: t.clips.map((c) => (c.id === clip.id ? { ...c, start: snapped } : c)) },
    );
    this.commit({ tracks }, true);
    this.toast(`클립을 ${this.state.manual.grid} 그리드에 맞췄습니다 · ${snapped.toFixed(2)}초`, 'ok');
  }

  quantizeTrack(trackId: string) {
    const grid = this.gridSeconds();
    if (grid <= 0) {
      this.toast('그리드를 먼저 선택해 주세요. (1/4 · 1/8 · 1/16)', 'err');
      return;
    }
    const track = this.state.tracks.find((t) => t.id === trackId);
    if (!track || !track.clips.length) {
      this.toast('정렬할 클립이 없습니다.', 'err');
      return;
    }
    const tracks = this.state.tracks.map((t) =>
      t.id !== trackId
        ? t
        : { ...t, clips: t.clips.map((c) => ({ ...c, start: Math.max(0, Math.round(c.start / grid) * grid) })) },
    );
    this.commit({ tracks }, true);
    this.toast(`${track.name} 클립 ${track.clips.length}개를 ${this.state.manual.grid} 그리드에 퀀타이즈했습니다.`, 'ok');
  }

  /** Detects the key of the MR and the vocal and shows it in the manual panel. */
  analyzeManualKeys() {
    const mr = this.state.tracks.find((t) => t.kind === 'mr' && t.clips.length);
    const vocal = this.state.tracks.find((t) => t.kind === 'vocal' && t.clips.length);
    const guess = (track: Track | undefined): KeyGuess | null => {
      if (!track) return null;
      const buf = engine.getBuffer(track.clips[0].bufferId);
      if (!buf) return null;
      const k = detectKey(buf);
      return { key: k.key, scale: k.scale };
    };
    const keys = { mr: guess(mr), vocal: guess(vocal) };
    if (!keys.mr && !keys.vocal) {
      this.toast('키를 분석할 MR·보컬 트랙이 없습니다.', 'err');
      return;
    }
    const note = `검출 · MR ${keys.mr ? `${keys.mr.key} ${SCALE_KO[keys.mr.scale]}` : '—'} / 보컬 ${keys.vocal ? `${keys.vocal.key} ${SCALE_KO[keys.vocal.scale]}` : '—'}`;
    this.commit({ manual: { ...this.state.manual, keys, note } });
    this.toast(note, 'ok');
  }

  /** One-click key match between the MR and the vocal (transposes the chosen side). */
  matchKeys(direction: 'vocal-to-mr' | 'mr-to-vocal') {
    const mr = this.state.tracks.find((t) => t.kind === 'mr' && t.clips.length);
    const vocal = this.state.tracks.find((t) => t.kind === 'vocal' && t.clips.length);
    if (!mr || !vocal) {
      this.toast('MR과 보컬 트랙이 모두 있어야 키를 맞출 수 있습니다.', 'err');
      return;
    }
    const mrBuf = engine.getBuffer(mr.clips[0].bufferId);
    const voxBuf = engine.getBuffer(vocal.clips[0].bufferId);
    if (!mrBuf || !voxBuf) {
      this.toast('원본 오디오를 찾을 수 없습니다.', 'err');
      return;
    }
    const mrKey = detectKey(mrBuf);
    const voxKey = detectKey(voxBuf);
    const keys = {
      mr: { key: mrKey.key, scale: mrKey.scale as ScaleName },
      vocal: { key: voxKey.key, scale: voxKey.scale as ScaleName },
    };
    const from = direction === 'vocal-to-mr' ? keys.vocal : keys.mr;
    const to = direction === 'vocal-to-mr' ? keys.mr : keys.vocal;
    let diff = NOTE_NAMES.indexOf(to.key) - NOTE_NAMES.indexOf(from.key);
    diff = ((diff % 12) + 12) % 12;
    if (diff > 6) diff -= 12;
    const track = direction === 'vocal-to-mr' ? vocal : mr;
    const tracks = this.state.tracks.map((t) =>
      t.id !== track.id
        ? t
        : { ...t, clips: t.clips.map((c) => ({ ...c, pitchSemis: clamp(diff, -12, 12) })) },
    );
    const master = {
      ...this.state.master,
      pitch: { ...this.state.master.pitch, on: true, key: to.key, scale: to.scale },
    };
    const note =
      diff === 0
        ? `MR ${keys.mr.key} ${SCALE_KO[keys.mr.scale]} · 보컬 ${keys.vocal.key} ${SCALE_KO[keys.vocal.scale]} — 이미 같은 조성 (이동 없음)`
        : `${direction === 'vocal-to-mr' ? '보컬' : 'MR'} ${diff > 0 ? '+' : ''}${diff}st 이동 → ${to.key} ${SCALE_KO[to.scale]}에 맞춤 (MR ${keys.mr.key} / 보컬 ${keys.vocal.key})`;
    this.commit({ tracks, master, manual: { ...this.state.manual, keys, note } }, true);
    this.toast(note, 'ok');
  }

  private async runReferenceMatch(input: {
    source: GenreSource;
    genre: GenreKey;
    label: string;
    base: GenreTarget;
    ref: RefStats;
    keywords: string[];
    extraNotes: string[];
  }) {
    const def = genrePreset(input.genre);
    try {
      this.commitGenre({ busy: true, step: '내 믹스 렌더링 · 스펙트럼 측정', selected: input.genre });
      await new Promise((r) => setTimeout(r, 20));
      const mix = await engine.renderProject(this.state, 'mix');
      const mine = analyzeReference(mix);
      this.commitGenre({ step: '저역·중역·고역 밸런스 비교 · EQ / 컴프 계산' });
      await new Promise((r) => setTimeout(r, 10));
      const matched = matchReference(input.base, input.ref, mine);
      this.applyGenreTargets(matched.target);
      this.commitGenre({ step: '마스터 게인 · 리미터 · LUFS 수렴' });
      const out = await renderMastered(this.state, matched.gainDb);
      const diff = out.lufs - matched.target.targetLufs;
      const badge = `저역 ${fmtDbText(matched.lowDb)}dB · 고역 ${fmtDbText(matched.highDb)}dB · 타깃 ${matched.target.targetLufs.toFixed(1)} LUFS ${
        Math.abs(diff) <= 1 ? '매칭 완료' : `(실측 ${out.lufs.toFixed(1)})`
      }`;
      const notes = [
        ...input.extraNotes,
        ...matched.notes,
        `결과: ${out.lufs.toFixed(1)} LUFS · 피크 ${out.peakDb.toFixed(1)}dBFS · 게인 ${fmtDbText(out.gain)}dB`,
      ];
      const result: GenreResult = {
        genre: input.genre,
        source: input.source,
        label: input.label,
        badge,
        lowDb: matched.target.eq.low,
        midDb: matched.target.eq.mid,
        highDb: matched.target.eq.high,
        targetLufs: matched.target.targetLufs,
        measuredLufs: out.lufs,
        crestDb: input.ref.crestDb,
        pitchStrength: matched.target.pitchStrength,
        reverb: matched.target.vocalReverb,
        delay: matched.target.vocalDelay,
        comp: { threshold: matched.target.comp.threshold, ratio: matched.target.comp.ratio },
        keywords: input.keywords,
        notes,
        at: Date.now(),
      };
      this.commit({
        master: { ...this.state.master, gainDb: out.gain },
        genre: { ...this.state.genre, busy: false, step: '', selected: input.genre, result },
      });
      this.toast(`${def.label} 레퍼런스 매칭 완료 · ${out.lufs.toFixed(1)} LUFS`, 'ok');
    } catch (err) {
      this.commitGenre({ busy: false, step: '' });
      this.toast(`레퍼런스 매칭 실패: ${(err as Error).message}`, 'err');
    }
  }

  /* ------------------------------------------------------------ library */

  async renderLibrary(mode: 'mix' | 'master', engineName: 'builtin' | 'euphona' | 'roex' = 'builtin') {
    if (this.state.rendering.running) return;
    if (!this.state.tracks.some((t) => t.clips.length)) {
      this.toast('렌더링할 오디오가 없습니다.', 'err');
      return;
    }
    this.commit({ rendering: { running: true, mode, progress: 0.1 } });
    try {
      const st = this.state;
      let gainDb = st.master.gainDb;
      let buffer: AudioBuffer;
      if (mode === 'master') {
        this.commit({ rendering: { running: true, mode, progress: 0.25 } });
        const raw = await engine.renderProject(st, 'mix');
        const before = engine.measure(raw);
        const startGain = Math.abs(gainDb) < 0.01 ? clamp(st.master.targetLufs - before.lufs, -18, 24) : gainDb;
        this.commit({ rendering: { running: true, mode, progress: 0.55 } });
        const out = await renderMastered(st, startGain);
        buffer = out.buffer;
        gainDb = out.gain;
      } else {
        buffer = await engine.renderProject(st, 'mix');
      }
      const levels = engine.measure(buffer);
      const blob = encodeWav(buffer);
      const url = URL.createObjectURL(blob);
      const stamp = new Date();
      const hh = String(stamp.getHours()).padStart(2, '0');
      const mm = String(stamp.getMinutes()).padStart(2, '0');
      const item: ExportItem = {
        id: uid('exp'),
        name: `${mode === 'master' ? '마스터' : '믹스다운'} ${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')} ${hh}:${mm}`,
        createdAt: Date.now(),
        duration: buffer.duration,
        mode,
        url,
        size: blob.size,
        lufs: levels.lufs,
        peakDb: levels.peakDb,
        gainDb,
        engine: engineName,
      };
      this.commit({
        library: [item, ...this.state.library],
        rendering: { running: false, mode: null, progress: 1 },
        master: mode === 'master' ? { ...this.state.master, gainDb } : this.state.master,
      });
      this.toast(
        `${item.name} 저장 완료 · ${levels.lufs.toFixed(1)} LUFS · ${levels.peakDb.toFixed(1)} dBFS`,
        'ok',
      );
    } catch (err) {
      this.commit({ rendering: { running: false, mode: null, progress: 0 } });
      this.toast(`렌더링 실패: ${(err as Error).message}`, 'err');
    }
  }

  renameExport(id: string, name: string) {
    this.commit({
      library: this.state.library.map((i) => (i.id === id ? { ...i, name: name.trim() || i.name } : i)),
    });
  }

  deleteExport(id: string) {
    const item = this.state.library.find((i) => i.id === id);
    if (item) URL.revokeObjectURL(item.url);
    this.commit({ library: this.state.library.filter((i) => i.id !== id) });
  }

  /* ---------------------------------------------------------------- api */

  setApiOpen(open: boolean) {
    this.commit({ apiOpen: open, api: open ? loadApiSettings() : this.state.api });
  }

  saveApi(patch: Partial<ApiSettings>) {
    const api = { ...this.state.api, ...patch };
    saveApiSettings(api);
    this.commit({ api });
  }

  async testApi() {
    const res = await testConnection(this.state.api);
    this.toast(res.message, res.ok ? 'ok' : 'err');
  }

  async runExternalMaster() {
    const st = this.state;
    if (st.externalBusy) return;
    const missing = apiKeyMissingMessage(st.api);
    if (missing) {
      this.toast(missing, 'err');
      return;
    }
    if (!apiReady(st.api)) {
      this.toast('API 키를 먼저 저장해 주세요.', 'err');
      return;
    }
    if (!st.tracks.some((t) => t.clips.length)) {
      this.toast('먼저 오디오를 추가하세요.', 'err');
      return;
    }
    this.commit({ externalBusy: true });
    try {
      const mix = await engine.renderProject(st, 'mix');
      const wav = encodeWav(mix);
      const onProgress = (msg: string) => this.toast(msg, 'info');
      let result;
      if (st.api.mode === 'euphona') {
        result = await runEuphonaMaster(wav, st.api, { onProgress });
      } else if (st.api.mode === 'roex') {
        result = await runRoexMaster(st.api.roexTrackUrl, st.api, { onProgress });
      } else {
        throw new Error('내장 엔진 모드에서는 외부 마스터링을 실행하지 않습니다.');
      }
      const ctx = await engine.ensure();
      const ab = await result.blob.arrayBuffer();
      const buffer = await ctx.decodeAudioData(ab);
      const levels = engine.measure(buffer);
      const blob = encodeWav(buffer);
      const url = URL.createObjectURL(blob);
      const item: ExportItem = {
        id: uid('exp'),
        name: `${result.engine === 'euphona' ? 'Euphona' : 'Tonn'} 마스터 ${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`,
        createdAt: Date.now(),
        duration: buffer.duration,
        mode: 'master',
        url,
        size: blob.size,
        lufs: levels.lufs,
        peakDb: levels.peakDb,
        gainDb: 0,
        engine: result.engine,
      };
      this.commit({ library: [item, ...this.state.library] });
      this.toast(`${result.engine === 'euphona' ? 'Euphona' : 'RoEx Tonn'} 마스터 저장 완료 · ${levels.lufs.toFixed(1)} LUFS`, 'ok');
    } catch (err) {
      this.toast(`외부 엔진 실패: ${(err as Error).message} · 내장 엔진은 그대로 사용할 수 있습니다.`, 'err');
    } finally {
      this.commit({ externalBusy: false });
    }
  }

  /* --------------------------------------------------------------- misc */

  setHelpOpen(open: boolean) {
    this.commit({ helpOpen: open });
  }

  setLyrics(patch: Partial<LyricsState>) {
    const lyrics = { ...this.state.lyrics, ...patch };
    try {
      localStorage.setItem(LYRICS_KEY, JSON.stringify(lyrics));
    } catch {
      /* ignore quota / private mode */
    }
    const cover = this.state.cover.useLyrics ? { ...this.state.cover, lyricLine: pickLyricLine(lyrics.text) } : this.state.cover;
    this.commit({ lyrics, cover });
  }

  /* --------------------------------------------------------- cover studio */

  setView(view: 'studio' | 'cover') {
    this.commit({ view, mobileTab: view === 'cover' ? 'cover' : this.state.mobileTab === 'cover' ? 'sources' : this.state.mobileTab });
  }

  setMobileTab(tab: 'sources' | 'mix' | 'lyrics' | 'cover') {
    this.commit({ mobileTab: tab, view: tab === 'cover' ? 'cover' : 'studio', col4Tab: tab === 'lyrics' ? 'lyrics' : this.state.col4Tab });
  }

  setCol4Tab(tab: 'files' | 'lyrics') {
    this.commit({ col4Tab: tab });
  }

  setCover(patch: Partial<CoverSettings>) {
    const cover = { ...this.state.cover, ...patch };
    if (patch.useLyrics === true) cover.lyricLine = pickLyricLine(this.state.lyrics.text);
    this.commit({ cover });
  }

  setCoverTweaks(patch: Partial<CoverTweaks>) {
    this.commit({ cover: { ...this.state.cover, tweaks: { ...this.state.cover.tweaks, ...patch } } });
  }

  resetCoverTweaks() {
    this.commit({ cover: { ...this.state.cover, tweaks: { ...DEFAULT_TWEAKS } } });
  }

  reseedCover() {
    const seed = Math.floor(Math.random() * 90000) + 1000;
    this.commit({ cover: { ...this.state.cover, seed, selected: 0 } });
  }

  selectCoverVariant(index: number) {
    this.commit({ cover: { ...this.state.cover, selected: index } });
  }

  addCover(input: {
    blob: Blob;
    name: string;
    mood: CoverSettings['mood'];
    variant: number;
    title: string;
    artist: string;
  }) {
    const url = URL.createObjectURL(input.blob);
    const item: CoverItem = {
      id: uid('cover'),
      name: input.name,
      url,
      createdAt: Date.now(),
      width: 1400,
      height: 1400,
      mood: input.mood,
      variant: input.variant,
      title: input.title,
      artist: input.artist,
      size: input.blob.size,
    };
    this.commit({ covers: [item, ...this.state.covers] });
    this.toast(`앨범 커버를 보관함에 저장했습니다 · ${input.name}`, 'ok');
  }

  deleteCover(id: string) {
    const item = this.state.covers.find((c) => c.id === id);
    if (item) URL.revokeObjectURL(item.url);
    this.commit({ covers: this.state.covers.filter((c) => c.id !== id) });
  }

  setEngineReady(ready: boolean) {
    this.commit({ engineReady: ready });
  }
}


/** Render through the master chain and converge on the target loudness with a ceiling safety pass. */
async function renderMastered(project: StudioState, startGain: number) {
  let gain = startGain;
  let buffer = await engine.renderProject(project, 'master', 44100, gain);
  let m = engine.measure(buffer);
  for (let i = 0; i < 3; i++) {
    const diff = project.master.targetLufs - m.lufs;
    if (Math.abs(diff) < 0.35) break;
    gain = clamp(gain + diff, -24, 24);
    buffer = await engine.renderProject(project, 'master', 44100, gain);
    m = engine.measure(buffer);
  }
  if (m.peakDb > project.master.ceilingDb) {
    buffer = engine.scaleBuffer(buffer, dbToGain(project.master.ceilingDb - m.peakDb));
    m = engine.measure(buffer);
  }
  return { buffer, gain, lufs: m.lufs, peakDb: m.peakDb, rmsDb: m.rmsDb };
}

/** Peak of a recorded take in dBFS, shown in the save toast so a hot input is obvious. */
function peakOfBuffer(buffer: AudioBuffer): number {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) {
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
    }
  }
  return peak;
}

function measureTakePeak(buffer: AudioBuffer): number {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) {
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
    }
  }
  return 20 * Math.log10(Math.max(peak, 1e-6));
}

function maxEnd(tracks: Track[]): number {
  let end = 0;
  for (const t of tracks) for (const c of t.clips) end = Math.max(end, c.start + c.duration);
  return end;
}

export const store = new StudioStore();

export function useStudio(): StudioState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export const actions = store;
export { dbToGain };
