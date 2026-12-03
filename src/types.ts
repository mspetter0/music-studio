import type { ApiSettings } from './audio/externalApi';
import type { MrRemoveStrength, VocalRemoveStats } from './audio/vocalRemover';

export type TrackKind = 'mr' | 'vocal' | 'inst' | 'test';

export interface Clip {
  id: string;
  name: string;
  bufferId: string;
  /** timeline position in seconds */
  start: number;
  /** offset into the source buffer in seconds */
  offset: number;
  /** playable length in seconds (timeline length) */
  duration: number;
  fadeIn: number;
  fadeOut: number;
  gain: number;
  /** stacking order inside the lane (0 = bottom) */
  layer: number;
  /* ---- manual tuning (all optional so older clips stay valid) ---- */
  /** manual transpose in semitones (-12..+12) */
  pitchSemis?: number;
  /** manual fine tune in cents (-50..+50) */
  pitchCents?: number;
  /** playback speed / time-stretch ratio (0.85..1.15); pitch is preserved by the worklet */
  speed?: number;
  /** timeline nudge in ms (-250..+250) applied to `start` */
  nudgeMs?: number;
  /** per-section pitch offsets, times local to the clip in timeline seconds */
  pitchSegments?: PitchSegment[];
  /** Melodyne-style syllable blobs from the graphic tune editor (local timeline seconds) */
  tuneNotes?: TuneNote[];
}

/** One detected syllable / note blob in the graphical tune editor. */
export interface TuneNote {
  id: string;
  /** local start / end in timeline seconds from the clip start */
  start: number;
  end: number;
  /** detected average pitch of the take as fractional MIDI (69.32 = A4 +32 cents) */
  midi: number;
  /** pitch offset applied to the whole syllable, in semitones */
  semis: number;
  /** extra fine offset on top of `semis`, -50..+50 cents */
  cents: number;
  /** palette slot for the blob colour */
  color: number;
  /** original pitch contour of the syllable: local seconds + fractional MIDI */
  curve: TunePoint[];
  /** consonant / breath attack in front of the note, seconds (draws the thin lead-in) */
  lead?: number;
}

export interface TunePoint {
  t: number;
  midi: number;
}

/** Tune editor view state (the analysis + edits themselves live on the clip). */
export interface TuneEditorState {
  open: boolean;
  clipId: string | null;
  /** analysis progress: 'idle' | 'analyzing' | 'ready' | 'empty' | 'error' */
  status: 'idle' | 'analyzing' | 'ready' | 'empty' | 'error';
  step: string;
}

export interface PitchSegment {
  id: string;
  /** local start in seconds from the clip start */
  start: number;
  end: number;
  /** +/- cents applied inside the section */
  cents: number;
}

export interface EqSettings {
  low: number; // dB -12..+12
  mid: number;
  high: number;
}

export interface CompSettings {
  on: boolean;
  threshold: number; // dB -60..0
  ratio: number; // 1..20
  makeup: number; // dB
}

export interface GateSettings {
  on: boolean;
  threshold: number; // dB -80..-10
}

export interface TrackFx {
  highpass: number; // Hz, 20 = off
  gate: GateSettings;
  eq: EqSettings;
  comp: CompSettings;
  reverb: number; // 0..1 send
  delay: number; // 0..1 send
}

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  color: string;
  clips: Clip[];
  volume: number; // 0..1.5
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  fx: TrackFx;
}

export type ScaleName = 'major' | 'minor' | 'pentatonic';

export interface PitchSettings {
  on: boolean;
  key: string; // 'C' | 'C#' ...
  scale: ScaleName;
  strength: number; // 0..100
}

export interface MasterSettings {
  eq: EqSettings;
  comp: CompSettings;
  limiterOn: boolean;
  ceilingDb: number;
  targetLufs: number;
  gainDb: number;
  pitch: PitchSettings;
  /** true = A/B "before" (dry) */
  bypass: boolean;
}

/* ------------------------------------------------ genre · reference match */

export type GenreKey = 'ballad' | 'hiphop' | 'jazz' | 'rnb' | 'indie' | 'rock';

/** Source of the applied mix/master character. */
export type GenreSource = 'preset' | 'text' | 'file' | 'sample';

/** Everything a genre preset / reference match writes into the project. */
export interface GenreTarget {
  eq: EqSettings; // master EQ (dB)
  comp: CompSettings; // master compressor
  limiterOn: boolean;
  ceilingDb: number;
  targetLufs: number;
  gainDb: number;
  pitchStrength: number; // auto pitch correction 0..100
  vocalEq: EqSettings;
  vocalComp: CompSettings;
  vocalReverb: number; // 0..1 send
  vocalDelay: number;
  vocalHighpass: number; // Hz
  vocalGate: number; // dB
  vocalVolume: number;
  mrVolume: number;
}

/** Loudness / tone measurements of a reference (or of the current mix). */
export interface RefStats {
  lowShare: number;
  midShare: number;
  highShare: number;
  lufs: number;
  crestDb: number;
  centroidHz: number;
  tiltDb: number;
  duration: number;
}

export interface GenrePreset {
  key: GenreKey;
  label: string;
  en: string;
  hint: string;
  target: GenreTarget;
  /** Characteristic reference: band energy shares + loudness + crest factor. */
  reference: { lufs: number; crestDb: number; low: number; mid: number; high: number };
  /** Text keywords that pick this genre when no chip is selected. */
  keywords: string[];
}

export interface GenreResult {
  genre: GenreKey;
  source: GenreSource;
  label: string;
  badge: string;
  lowDb: number;
  midDb: number;
  highDb: number;
  targetLufs: number;
  measuredLufs: number | null;
  crestDb: number | null;
  pitchStrength: number;
  reverb: number;
  delay: number;
  comp: { threshold: number; ratio: number };
  keywords: string[];
  notes: string[];
  at: number;
}

export interface GenreState {
  selected: GenreKey | null;
  busy: boolean;
  step: string;
  refInput: string;
  refStats: RefStats | null;
  refLabel: string | null;
  refBufferId: string | null;
  result: GenreResult | null;
}

export interface ExportItem {
  id: string;
  name: string;
  createdAt: number;
  duration: number;
  mode: 'mix' | 'master';
  url: string;
  size: number;
  lufs: number | null;
  peakDb: number | null;
  gainDb: number;
  engine: 'builtin' | 'euphona' | 'roex';
}

export interface AIResult {
  key: string;
  scale: ScaleName;
  lufsBefore: number;
  lufsAfter: number;
  peakBefore: number;
  peakAfter: number;
  gainDb: number;
  eq: EqSettings;
  comp: CompSettings;
  reverb: number;
  pitchStrength: number;
  pitchCents: number;
  notes: string[];
}

export type AIStatus = {
  running: boolean;
  progress: number;
  step: string;
  result: AIResult | null;
};

/** 마이크가 실제로 적용한 설정(브라우저가 알려 주는 값 그대로). */
export interface MicInfo {
  label: string;
  deviceId: string;
  sampleRate: number;
  channels: number;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  studioMode: boolean;
}

export interface StudioState {
  bpm: number;
  beatsPerBar: number;
  length: number;
  tracks: Track[];
  master: MasterSettings;
  metronome: boolean;
  metronomeVolume: number;
  mixBalance: number; // -1 = MR only, +1 = vocal only, 0 = balanced
  playhead: number;
  isPlaying: boolean;
  isRecording: boolean;
  monitor: boolean;
  /** 입력 게인 (리미터 앞단), 0.1 – 4 */
  inputGain: number;
  /** 스튜디오 마이크 모드: 에코 제거 · 노이즈 감쇄 · 자동 볼륨을 모두 끈다 */
  studioMic: boolean;
  /** 고른 입력 장치 ('' = 시스템 기본) */
  micDeviceId: string;
  /** 레벨 확인을 위해 마이크를 열어 둔 상태 */
  meterOn: boolean;
  micInfo: MicInfo | null;
  micDevices: { deviceId: string; label: string }[];
  inputPeakDb: number;
  inputClip: boolean;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  zoom: number; // pixels per second
  ai: AIStatus;
  library: ExportItem[];
  rendering: { running: boolean; mode: 'mix' | 'master' | null; progress: number };
  assets: AssetMeta[];
  toast: { id: number; text: string; kind: 'info' | 'ok' | 'err' } | null;
  helpOpen: boolean;
  inputLevel: number;
  engineReady: boolean;
  pattern: PatternState;
  api: ApiSettings;
  apiOpen: boolean;
  pitchInfo: PitchInfo;
  externalBusy: boolean;
  lyrics: LyricsState;
  view: 'studio' | 'cover';
  mobileTab: MobileTab;
  col4Tab: 'files' | 'lyrics';
  cover: CoverSettings;
  covers: CoverItem[];
  genre: GenreState;
  mixTab: MixTab;
  manual: ManualState;
  tune: TuneEditorState;
  mr: MrSearchState;
  vocalRemove: VocalRemoveState;
}

export type MobileTab = 'sources' | 'mix' | 'lyrics' | 'cover';

/* --------------------------------------------------- karaoke MR search */

/** Where a karaoke MR result can actually be used. */
export type MrSource =
  /** YouTube karaoke video: played through the official IFrame embed (no audio extraction). */
  | 'youtube'
  /** CC-licensed instrumental audio file that can be decoded into an MR track. */
  | 'file';

/** Suffix appended to the typed song title when searching. */
export type MrKeyword = '노래방' | 'MR' | '반주' | 'TJ노래방' | '금영노래방' | '';

export interface MrResult {
  id: string;
  source: MrSource;
  title: string;
  channel: string;
  /** seconds; 0 when the source does not report it */
  duration: number;
  thumbnail: string;
  /** YouTube video id (source = 'youtube') */
  videoId?: string;
  /** direct audio file url (source = 'file') */
  audioUrl?: string;
  pageUrl?: string;
  /** 'jamendo' · 'ccmixter' … for file results */
  provider?: string;
  /** license short name for file results */
  license?: string;
}

export interface MrRecentPick {
  id: string;
  source: MrSource;
  title: string;
  channel: string;
  videoId?: string;
  audioUrl?: string;
  at: number;
}

export interface MrSearchState {
  query: string;
  /** active source tab */
  tab: MrSource;
  keyword: MrKeyword;
  status: 'idle' | 'loading' | 'done' | 'error';
  results: MrResult[];
  error: string | null;
  /** which search backend answered (shown small under the results) */
  via: string | null;
  recentSearches: string[];
  recentPicks: MrRecentPick[];
  selected: MrResult | null;
  /** YouTube embed is mounted while this is true */
  playerOpen: boolean;
  /** bumped to restart the embed from the beginning */
  playToken: number;
  /** id of a file result currently being downloaded / decoded */
  fileBusyId: string | null;
  linkInput: string;
  /** Korean message when the embedded player refuses to play (blocked embed, private video …) */
  playerError: string | null;
  /** video ids whose owner blocks playback outside YouTube (remembered in localStorage) */
  blockedIds: string[];
}

/* ------------------------------------------- original song → backing (MR) */

/** 원곡 파일에서 보컬을 지워 반주만 남기는 작업의 상태. */
export interface VocalRemoveState {
  /** idle = 파일 없음 · loading = 디코딩 중 · ready = 실행 가능 · running = 분리 중 · done = 결과 있음 */
  status: 'idle' | 'loading' | 'ready' | 'running' | 'done' | 'error';
  step: string;
  progress: number;
  strength: MrRemoveStrength;
  /** 분리가 끝나면 곧바로 MR 트랙에 넣는다 */
  autoAdd: boolean;
  /** 확장자를 뗀 원곡 파일 이름 */
  sourceName: string | null;
  sourceBufferId: string | null;
  sourceDuration: number;
  sourceChannels: number;
  resultBufferId: string | null;
  stats: VocalRemoveStats | null;
  error: string | null;
  /** 미리듣기 중인 쪽(원곡 / 분리된 MR) */
  previewing: 'source' | 'result' | null;
  /** MR 트랙에 넣은 클립 id (이미 넣었으면 버튼이 체크 상태) */
  addedClipId: string | null;
}

/** Column 3 tab: automatic genre/reference help vs. manual pitch/beat/key tuning. */
export type MixTab = 'auto' | 'manual';

export type GridValue = 'off' | '1/4' | '1/8' | '1/16';

export interface KeyGuess {
  key: string;
  scale: ScaleName;
}

export interface ManualState {
  grid: GridValue;
  keys: { mr: KeyGuess | null; vocal: KeyGuess | null };
  /** last key-matching result, shown under the key controls */
  note: string | null;
}

export type CoverMoodKey =
  | 'dawn-ballad'
  | 'dark-hiphop'
  | 'lofi-jazz'
  | 'indie-pop'
  | 'dreamy-electronic'
  | 'city-night'
  | 'vintage-soul'
  | 'minimal-white';

export interface CoverTweaks {
  offsetX: number; // % of canvas
  offsetY: number;
  scale: number; // 0.7..1.3
  align: 'left' | 'center' | 'right';
  textColor: string;
  accent: string;
  grain: number; // 0..1
  vignette: number; // 0..1
  brightness: number; // 0.7..1.3
  contrast: number; // 0.7..1.3
  showLyric: boolean;
}

export interface CoverSettings {
  title: string;
  artist: string;
  mood: CoverMoodKey;
  useLyrics: boolean;
  lyricLine: string;
  seed: number;
  selected: number;
  tweaks: CoverTweaks;
}

export interface CoverItem {
  id: string;
  name: string;
  url: string;
  createdAt: number;
  width: number;
  height: number;
  mood: CoverMoodKey;
  variant: number;
  title: string;
  artist: string;
  size: number;
}

export interface LyricsState {
  text: string;
  fontSize: number;
  autoScroll: boolean;
  mode: 'edit' | 'view';
}

export interface PitchInfo {
  status: 'idle' | 'running' | 'done';
  key: string | null;
  scale: ScaleName | null;
  cents: number;
  voiced: number;
  notes: number;
}

export interface AssetMeta {
  id: string;
  bufferId: string;
  name: string;
  duration: number;
  sampleRate: number;
  channels: number;
  kind: 'mr' | 'test' | 'upload';
  createdAt: number;
}

export interface TakeMeta {
  id: string; // clip id
  clipId: string;
  trackId: string;
  name: string;
  duration: number;
  createdAt: number;
  layer: number;
  virtual: boolean;
}

export type InstrumentKind = 'piano' | 'pad' | 'drums';

export interface PatternState {
  instrument: InstrumentKind;
  /** rows x 16 steps */
  steps: boolean[][];
}

/** Minimal project shape the audio engine needs (keeps engine free of UI state). */
export interface EngineProject {
  bpm: number;
  beatsPerBar: number;
  length: number;
  tracks: Track[];
  master: MasterSettings;
  metronome: boolean;
  metronomeVolume: number;
}

export interface MeterData {
  peakDb: number;
  rmsDb: number;
  lufs: number;
}
