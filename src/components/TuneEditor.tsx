import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { actions, useStudio } from '../store';
import { engine } from '../audio/engine';
import { NOTE_NAMES } from '../audio/analysis';
import {
  analyzeTune,
  bodyRange,
  bodyTuneNote,
  keyPc,
  midiToLabel,
  perfectTune,
  scaleConformity,
  SCALE_TOLERANCE_CENTS,
  snapToScale,
  SPLIT_MIN_PIECE,
  splitTuneNote,
  type ScaleStatus,
  type TuneAnalysis,
} from '../audio/tune';
import type { Clip, PitchDrawPoint, ScaleName, TuneNote } from '../types';

/* ---------------------------------------------------------------- geometry */

const MIDI_LOW = 48; // C3
const MIDI_HIGH = 83; // B5
const ROWS = MIDI_HIGH - MIDI_LOW + 1;
const KEY_W = 62;
const RULER_H = 26;
const PPS_MIN = 24;
const PPS_MAX = 280;
const ROW_MIN = 11;
const ROW_MAX = 34;
const EDGE_PX = 7;

type DragMode = 'move' | 'resize-l' | 'resize-r';

interface DragState {
  mode: DragMode;
  noteId: string;
  x: number;
  y: number;
  orig: TuneNote;
  /** Alt를 누른 채 블록을 누른 경우: 움직이지 않고 떼면 이 위치(로컬 초)에서 음절을 자른다 */
  splitAt?: number;
}

/** 스케일 정합 색: 정상(스케일 정음)=파랑 계열 / 이탈·음정 흔들림=빨강 계열. */
interface BlobTone {
  fill: string;
  edge: string;
  ink: string;
}
const TONE_IN: BlobTone = { fill: '#58b4f6', edge: '#1c7ab8', ink: '#03223a' }; // 파랑 — 스케일 정음
const TONE_OUT: BlobTone = { fill: '#f86d6d', edge: '#b62222', ink: '#3d0707' }; // 빨강 — 이탈 음 / 음정 흔들림
const TONE_OFF_PITCH: BlobTone = { fill: '#fb8574', edge: '#c23a1e', ink: '#3d0a05' }; // 빨강 계열 — 스케일 반음이지만 음정이 크게 벗어남

function blobTone(status: ScaleStatus): BlobTone {
  if (status === 'in') return TONE_IN;
  return status === 'off-pitch' ? TONE_OFF_PITCH : TONE_OUT;
}

function scaleStatusText(status: ScaleStatus): string {
  return status === 'in' ? '스케일 정음' : status === 'out-of-scale' ? '스케일 이탈' : '음정 흔들림(이탈)';
}

interface Tip {
  x: number;
  y: number;
  text: string;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Analysis is deterministic per buffer, so the result is reused between openings. */
const analysisCache = new Map<string, TuneAnalysis>();

function rgba(hex: string, a: number): string {
  const h = hex.replace('#', '');
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`;
}

/* ------------------------------------------------------------------ editor */

/**
 * Melodyne / Waves Tune style graphic pitch editor: piano-roll canvas with the vocal waveform
 * behind it, one coloured blob per syllable, the real pitch contour drawn on top, and direct
 * mouse / touch editing (drag up-down = pitch, drag edges = syllable length, double click = snap).
 * Edits are written to `clip.tuneNotes`, which the AudioWorklet curve and the WAV render read.
 */
export function TuneEditor() {
  const state = useStudio();
  const { tune } = state;
  const clip = useMemo(() => {
    if (!tune.clipId) return null;
    for (const t of state.tracks) {
      const c = t.clips.find((x) => x.id === tune.clipId);
      if (c) return { clip: c, track: t };
    }
    return null;
  }, [state.tracks, tune.clipId]);

  const [notes, setNotes] = useState<TuneNote[]>([]);
  const [pps, setPps] = useState(96);
  const [rowH, setRowH] = useState(17);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [message, setMessage] = useState<string>('');
  const [keyRoot, setKeyRoot] = useState(state.master.pitch.key);
  const [scale, setScale] = useState<ScaleName>(state.master.pitch.scale);
  const [analysis, setAnalysis] = useState<TuneAnalysis | null>(null);
  /** 자연스러움(몸통 튠): 어택·테일은 남기고 음이 이어지는 몸통만 스케일 중앙으로 */
  const [bodyMode, setBodyMode] = useState(true);
  /** 직접 음정선 그리기 모드 */
  const [drawMode, setDrawMode] = useState(false);
  const [drawPts, setDrawPts] = useState<PitchDrawPoint[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const drawingRef = useRef(false);
  const drawStrokeRef = useRef<PitchDrawPoint[]>([]);
  const undoRef = useRef<{ notes: TuneNote[]; draw: PitchDrawPoint[] }[]>([]);
  /** Alt+클릭(자르기)과 Alt+드래그(미세 조정)를 가르기 위한 포인터 이동 기록 */
  const dragMetaRef = useRef<{ moved: boolean; undoPushed: boolean }>({ moved: false, undoPushed: false });

  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const loadedFor = useRef<string | null>(null);
  const notesRef = useRef<TuneNote[]>([]);
  notesRef.current = notes;

  const speed = clip ? clip.clip.speed ?? 1 : 1;
  const duration = clip ? Math.max(0.2, clip.clip.duration) : 1;
  const width = Math.round(KEY_W + Math.max(300, duration * pps));
  const height = Math.round(RULER_H + ROWS * rowH);

  const pushUndo = useCallback(() => {
    undoRef.current.push({ notes: notesRef.current.map((n) => ({ ...n, curve: [...n.curve] })), draw: [...drawPts] });
    if (undoRef.current.length > 24) undoRef.current.shift();
    setUndoDepth(undoRef.current.length);
  }, [drawPts]);

  const xOf = useCallback((t: number) => KEY_W + t * pps, [pps]);
  const yOf = useCallback((midi: number) => RULER_H + (MIDI_HIGH - midi + 0.5) * rowH, [rowH]);

  /* --------------------------------------------------------------- analyse */

  useEffect(() => {
    if (!tune.open) {
      loadedFor.current = null;
      return;
    }
    if (!clip || loadedFor.current === clip.clip.id) return;
    loadedFor.current = clip.clip.id;
    const buffer = engine.getBuffer(clip.clip.bufferId);
    if (!buffer) {
      actions.setTuneStatus('error', '원본 오디오를 찾을 수 없습니다.');
      return;
    }
    const cacheKey = `${clip.clip.bufferId}|${clip.clip.speed ?? 1}`;
    const saved = clip.clip.tuneNotes;
    setDrawPts(clip.clip.pitchDraw ? [...clip.clip.pitchDraw] : []);
    undoRef.current = [];
    setUndoDepth(0);
    if (saved && saved.length) {
      setNotes(saved.map((n) => ({ ...n, curve: [...n.curve] })));
      setMessage(`저장된 튠 편집을 불러왔습니다 · 음절 ${saved.length}개`);
      actions.setTuneStatus('ready');
      setAnalysis(analysisCache.get(cacheKey) ?? null);
      return;
    }
    const cached = analysisCache.get(cacheKey);
    if (cached) {
      const use = cached.notes.map((n) => ({ ...n, curve: [...n.curve] }));
      setNotes(use);
      setAnalysis(cached);
      actions.setTuneStatus('ready');
      setMessage(`음절 ${use.length}개 · 분석 완료 · 원음 흔들림 평균 ±${cached.meanAbsCents.toFixed(0)}¢`);
      return;
    }
    actions.setTuneStatus('analyzing', '오디오를 읽고 음절을 나누는 중…');
    const id = window.setTimeout(() => {
      try {
        const result = analyzeTune(buffer, clip.clip.speed ?? 1);
        analysisCache.set(cacheKey, result);
        setAnalysis(result);
        setNotes(result.notes.map((n) => ({ ...n, curve: [...n.curve] })));
        actions.setTuneStatus(result.notes.length ? 'ready' : 'empty');
        setMessage(
          result.notes.length
            ? `음절 ${result.notes.length}개를 찾았습니다 · 원음 흔들림 평균 ±${result.meanAbsCents.toFixed(0)}¢`
            : '이 오디오에서는 음절을 찾지 못했습니다. 피치가 있는 보컬 테이크로 열어 주세요.',
        );
      } catch (err) {
        actions.setTuneStatus('error', (err as Error).message);
      }
    }, 40);
    return () => window.clearTimeout(id);
  }, [tune.open, clip]);

  /* default zoom fits the clip into the viewport height/width reasonably */
  useEffect(() => {
    if (!tune.open || !clip) return;
    const el = scrollRef.current;
    if (!el) return;
    const fit = (el.clientWidth - KEY_W - 24) / Math.max(1, duration);
    setPps(clamp(fit, 26, 150));
    const fitRows = Math.floor((el.clientHeight - RULER_H - 10) / ROWS);
    setRowH(clamp(fitRows, 14, 22));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tune.open, tune.clipId]);

  /* keyboard: space = play/stop, esc = close */
  useEffect(() => {
    if (!tune.open) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        actions.togglePlay();
      } else if (e.key === 'Escape') {
        actions.closeTuneEditor();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedId) {
          e.preventDefault();
          const next = notesRef.current.map((n) =>
            n.id === selectedId ? { ...n, semis: 0, cents: 0 } : n,
          );
          setNotes(next);
          if (clip) actions.setTuneNotes(clip.clip.id, next);
          setSelectedId(null);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [tune.open, selectedId, clip]);

  /* ---------------------------------------------------------------- drawing */

  const drawBase = useCallback(() => {
    const c = baseRef.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.floor(width * dpr) || c.height !== Math.floor(height * dpr)) {
      c.width = Math.floor(width * dpr);
      c.height = Math.floor(height * dpr);
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    /* rows — white / black piano keys */
    const blackPcs = new Set([1, 3, 6, 8, 10]);
    for (let row = 0; row < ROWS; row++) {
      const midi = MIDI_HIGH - row;
      const y = RULER_H + row * rowH;
      const pc = ((midi % 12) + 12) % 12;
      const isC = pc === 0;
      ctx.fillStyle = blackPcs.has(pc) ? '#080c11' : '#0d141b';
      ctx.fillRect(KEY_W, y, width - KEY_W, rowH);
      if (isC) {
        ctx.fillStyle = 'rgba(34,211,238,0.05)';
        ctx.fillRect(KEY_W, y, width - KEY_W, rowH);
      }
      ctx.fillStyle = isC ? 'rgba(148,190,210,0.30)' : blackPcs.has(pc) ? 'rgba(120,140,160,0.09)' : 'rgba(120,140,160,0.16)';
      ctx.fillRect(KEY_W, Math.round(y + rowH) - 1, width - KEY_W, 1);
    }

    /* waveform of the take, behind the blobs */
    const buffer = clip ? engine.getBuffer(clip.clip.bufferId) : null;
    const peaks = clip ? engine.getPeaks(clip.clip.bufferId, 1600) : null;
    if (buffer && peaks && clip) {
      const mid = RULER_H + ROWS * rowH * 0.78;
      ctx.save();
      ctx.beginPath();
      ctx.rect(KEY_W, RULER_H, width - KEY_W, height - RULER_H);
      ctx.clip();
      ctx.fillStyle = 'rgba(148,163,184,0.34)';
      const pxStart = KEY_W;
      const pxEnd = width;
      const total = buffer.duration;
      const p0 = (clip.clip.offset / total) * (peaks.length / 2);
      const p1 = ((clip.clip.offset + clip.clip.duration * speed) / total) * (peaks.length / 2);
      let loudest = 0.001;
      for (let i = Math.floor(p0); i < Math.min(peaks.length / 2, Math.ceil(p1)); i++) {
        loudest = Math.max(loudest, Math.abs(peaks[i * 2]), Math.abs(peaks[i * 2 + 1]));
      }
      const amp = Math.min(220, (Math.min(height * 0.17, 68) / Math.max(0.12, loudest)) * 0.85);
      for (let px = pxStart; px < pxEnd; px += 1) {
        const idx = Math.floor(p0 + ((p1 - p0) * (px - pxStart)) / Math.max(1, pxEnd - pxStart));
        const i = Math.max(0, Math.min(peaks.length / 2 - 1, idx));
        const top = mid - peaks[i * 2 + 1] * amp;
        const bottom = mid - peaks[i * 2] * amp;
        ctx.fillRect(px, top, 1, Math.max(3, bottom - top));
      }
      ctx.restore();
    }

    /* time grid: bars + beats */
    const bar = (60 / state.bpm) * state.beatsPerBar;
    const beat = 60 / state.bpm;
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    for (let t = 0, b = 1; t <= duration + 0.001; t += bar, b++) {
      const x = Math.round(xOf(t)) + 0.5;
      ctx.strokeStyle = 'rgba(148,163,184,0.30)';
      ctx.beginPath();
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.fillStyle = '#6f8199';
      ctx.fillText(`마디 ${b}`, x + 4, 8);
      if (pps >= 60) {
        for (let k = 1; k < state.beatsPerBar; k++) {
          const bx = Math.round(xOf(t + k * beat)) + 0.5;
          ctx.strokeStyle = 'rgba(148,163,184,0.11)';
          ctx.beginPath();
          ctx.moveTo(bx, RULER_H);
          ctx.lineTo(bx, height);
          ctx.stroke();
        }
      }
      if (pps >= 46) {
        ctx.fillStyle = 'rgba(111,129,153,0.55)';
        ctx.font = '8px ui-monospace, monospace';
        ctx.fillText(`${t.toFixed(1)}s`, x + 4, RULER_H - 6);
        ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
      }
    }
    ctx.strokeStyle = 'rgba(148,163,184,0.34)';
    ctx.beginPath();
    ctx.moveTo(KEY_W, RULER_H + 0.5);
    ctx.lineTo(width, RULER_H + 0.5);
    ctx.stroke();

    /* keyboard header */
    ctx.fillStyle = '#0a1017';
    ctx.fillRect(0, RULER_H, KEY_W, height - RULER_H);
    for (let row = 0; row < ROWS; row++) {
      const midi = MIDI_HIGH - row;
      const y = RULER_H + row * rowH;
      const pc = ((midi % 12) + 12) % 12;
      const black = blackPcs.has(pc);
      const isC = pc === 0;
      ctx.fillStyle = black ? '#141c25' : isC ? '#dbe7f3' : '#c2d0de';
      ctx.fillRect(2, y + 0.5, KEY_W - 8, rowH - 1);
      ctx.strokeStyle = 'rgba(8,12,17,0.6)';
      ctx.lineWidth = 1;
      ctx.strokeRect(2.5, y + 0.5, KEY_W - 9, rowH - 1);
      if (rowH >= 14 || isC) {
        ctx.fillStyle = black ? '#93a6ba' : '#21303f';
        ctx.font = `${isC ? 700 : 500} ${Math.min(10, rowH - 3)}px ui-monospace, monospace`;
        ctx.fillText(`${NOTE_NAMES[pc]}${Math.floor(midi / 12) - 1}`, 6, y + rowH / 2 + 0.5);
      }
    }
    ctx.fillStyle = '#0a1017';
    ctx.fillRect(0, 0, KEY_W, RULER_H);
    ctx.fillStyle = '#7c8b9e';
    ctx.font = '8px ui-monospace, monospace';
    ctx.fillText('KEY', 6, RULER_H / 2);
    ctx.fillRect(KEY_W - 2, RULER_H, 2, height - RULER_H);

    /* pitch contour + blobs */
    const off = (n: TuneNote) => n.semis * 100 + n.cents;
    const ordered = [...notes].sort((a, b) => a.start - b.start);
    const kpc = keyPc(keyRoot);

    // connector lines between neighbouring syllables (the vocal glide)
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = 'rgba(8,12,17,0.85)';
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1];
      const next = ordered[i];
      if (next.start - prev.end > 0.18 || !prev.curve.length || !next.curve.length) continue;
      const a = prev.curve[prev.curve.length - 1];
      const b = next.curve[0];
      ctx.beginPath();
      ctx.moveTo(xOf(a.t), yOf(a.midi + off(prev) / 100));
      ctx.lineTo(xOf(b.t), yOf(b.midi + off(next) / 100));
      ctx.stroke();
    }

    for (const n of ordered) {
      const x1 = xOf(n.start);
      const x2 = xOf(n.end);
      const w = Math.max(6, x2 - x1);
      const displayMidi = n.midi + off(n) / 100;
      // 현재 키·스케일 정합 여부로 색 결정 — 정음=파랑 / 이탈·음정 흔들림=빨강
      const conf = scaleConformity(displayMidi, kpc, scale);
      const pal = blobTone(conf.status);
      const bh = Math.max(8, Math.min(rowH - 1, rowH * 0.88));
      const cy = yOf(displayMidi);
      const top = cy - bh / 2;
      const isSel = n.id === selectedId;
      const isHover = n.id === hoverId;

      const grad = ctx.createLinearGradient(0, top, 0, top + bh);
      grad.addColorStop(0, rgba(pal.fill, 0.98));
      grad.addColorStop(0.55, rgba(pal.fill, 0.9));
      grad.addColorStop(1, rgba(pal.edge, 0.92));
      roundRect(ctx, x1 + 0.5, top, w, bh, Math.min(5, bh / 2.4));
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffffff' : isHover ? rgba(pal.edge, 1) : rgba(pal.edge, 0.9);
      ctx.lineWidth = isSel ? 2 : 1;
      ctx.stroke();
      // glossy top highlight
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      roundRect(ctx, x1 + 1.5, top + 1, w - 3, Math.max(1.5, bh * 0.24), Math.min(3, bh / 3));
      ctx.fill();

      // 자연스러움(몸통 튠): 어택·테일 구간은 보존(어둡게)되고 가운데 몸통만 음정 이동 대상
      const hasBody = typeof n.bodyStart === 'number' && typeof n.bodyEnd === 'number' && (n.bodyEnd as number) - (n.bodyStart as number) >= 0.03;
      if (hasBody) {
        const bx1 = xOf(n.bodyStart as number);
        const bx2 = xOf(n.bodyEnd as number);
        if (bodyMode) {
          ctx.fillStyle = 'rgba(8,12,17,0.46)';
          ctx.fillRect(x1 + 0.5, top + 0.5, Math.max(0, bx1 - x1 - 0.5), bh - 1);
          ctx.fillRect(bx2, top + 0.5, Math.max(0, x2 - bx2 - 0.5), bh - 1);
        }
        ctx.save();
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = bodyMode ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.25)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(bx1) + 0.5, top);
        ctx.lineTo(Math.round(bx1) + 0.5, top + bh);
        ctx.moveTo(Math.round(bx2) + 0.5, top);
        ctx.lineTo(Math.round(bx2) + 0.5, top + bh);
        ctx.stroke();
        ctx.restore();
        if (bodyMode && w > 64 && bh >= 12) {
          ctx.fillStyle = 'rgba(10,15,20,0.85)';
          ctx.font = '7px ui-monospace, monospace';
          ctx.textBaseline = 'top';
          if (bx1 - x1 > 16) ctx.fillText('어택', x1 + 3, top + 2);
          if (x2 - bx2 > 16) ctx.fillText('테일', bx2 + 3, top + 2);
        }
      }

      if (w > 30 && rowH >= 13) {
        ctx.fillStyle = pal.ink;
        ctx.font = `600 ${Math.min(9, bh - 3)}px ui-monospace, monospace`;
        ctx.textBaseline = 'middle';
        const label = midiToLabel(displayMidi);
        ctx.fillText(label, x1 + 5, top + bh / 2 + 0.5);
      }

      // original pitch of the selected blob (dashed ghost) so the shift is visible
      if (isSel && (n.semis !== 0 || n.cents !== 0)) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(226,238,250,0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        n.curve.forEach((p, i) => {
          const x = xOf(p.t);
          const y = yOf(p.midi);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      }

      // the real pitch contour of the syllable
      if (n.curve.length > 1) {
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        n.curve.forEach((p, i) => {
          const x = xOf(p.t);
          const y = yOf(p.midi + off(n) / 100);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = '#0a0f14';
        ctx.lineWidth = 1.7;
        ctx.stroke();
      }
    }

    /* direct pitch draw line: 마우스로 그린 음정선을 분홍선으로 표시 (그 구간은 그린 대로 소리가 따라감) */
    const drawLine = drawPts.length >= 2 ? drawPts : [];
    if (drawLine.length >= 2) {
      ctx.save();
      ctx.beginPath();
      drawLine.forEach((p, i) => {
        const x = xOf(p.t);
        const y = yOf(p.midi);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.strokeStyle = '#f472b6';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      for (let i = 0; i < drawLine.length; i += Math.max(1, Math.floor(drawLine.length / 14))) {
        const p = drawLine[i];
        ctx.beginPath();
        ctx.arc(xOf(p.t), yOf(p.midi), 2.2, 0, Math.PI * 2);
        ctx.fillStyle = '#fbcfe8';
        ctx.fill();
      }
      ctx.restore();
    }

    /* playhead area shading of the selected clip is not needed; keep the canvas clean */
    ctx.fillStyle = 'rgba(226,238,250,0.35)';
    ctx.font = '8px ui-monospace, monospace';
    ctx.fillText(`${midiToLabel(MIDI_HIGH)} ↑`, KEY_W + 6, height - 8);
  }, [notes, selectedId, hoverId, pps, rowH, width, height, xOf, yOf, clip, speed, state.bpm, state.beatsPerBar, bodyMode, drawPts, keyRoot, scale]);

  useEffect(() => {
    drawBase();
  }, [drawBase]);

  /* playhead layer */
  const drawOverlay = useCallback(() => {
    const c = overlayRef.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.floor(width * dpr) || c.height !== Math.floor(height * dpr)) {
      c.width = Math.floor(width * dpr);
      c.height = Math.floor(height * dpr);
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!clip) return;
    const local = state.playhead - clip.clip.start;
    if (local < -0.01 || local > duration + 0.05) return;
    const x = Math.round(xOf(clamp(local, 0, duration))) + 0.5;
    ctx.strokeStyle = 'rgba(248,113,113,0.92)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, RULER_H);
    ctx.lineTo(x, height);
    ctx.stroke();
    ctx.fillStyle = 'rgba(248,113,113,0.95)';
    ctx.beginPath();
    ctx.moveTo(x - 5, RULER_H);
    ctx.lineTo(x + 5, RULER_H);
    ctx.lineTo(x, RULER_H + 7);
    ctx.closePath();
    ctx.fill();
  }, [state.playhead, clip, duration, xOf, width, height]);

  useEffect(() => {
    drawOverlay();
  }, [drawOverlay]);

  /* follow the playhead while playing */
  useEffect(() => {
    if (!state.isPlaying || !clip) return;
    const el = scrollRef.current;
    if (!el) return;
    const local = state.playhead - clip.clip.start;
    if (local < 0 || local > duration) return;
    const x = xOf(local);
    const left = el.scrollLeft + KEY_W;
    const right = el.scrollLeft + el.clientWidth;
    if (x < left + 40 || x > right - 60) {
      el.scrollLeft = Math.max(0, x - KEY_W - 40);
    }
  }, [state.playhead, state.isPlaying, clip, duration, xOf]);

  /* ------------------------------------------------------------- interaction */

  const hitTest = (x: number, y: number): TuneNote | null => {
    let best: TuneNote | null = null;
    for (const n of notes) {
      const x1 = xOf(n.start);
      const x2 = xOf(n.end);
      if (x < x1 - EDGE_PX || x > x2 + EDGE_PX) continue;
      const cy = yOf(n.midi + (n.semis * 100 + n.cents) / 100);
      const half = Math.max(rowH * 0.62, 9);
      if (Math.abs(y - cy) > half) continue;
      best = n;
    }
    return best;
  };

  const localPoint = (e: React.PointerEvent | React.MouseEvent) => {
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const toDrawPoint = (x: number, y: number): PitchDrawPoint => {
    const t = clamp(Math.round(((x - KEY_W) / pps) * 1000) / 1000, 0, duration);
    const midi = clamp(Math.round((MIDI_HIGH + 0.5 - (y - RULER_H) / rowH) * 100) / 100, MIDI_LOW - 1, MIDI_HIGH + 1);
    return { t, midi };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!clip) return;
    const { x, y } = localPoint(e);
    if (x < KEY_W) return;
    if (drawMode) {
      // ✏️ 직접 음정선 그리기: 마우스를 그리는 대로 소리가 그 음정선을 따라갑니다
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      pushUndo();
      setSelectedId(null);
      const p = toDrawPoint(x, y);
      drawStrokeRef.current = [p];
      drawingRef.current = true;
      setDrawPts([p]);
      setMessage(`음정선 그리는 중 · ${p.t.toFixed(2)}s → ${midiToLabel(p.midi)}`);
      return;
    }
    const hit = hitTest(x, y);
    if (!hit) {
      setSelectedId(null);
      actions.setPlayhead(clip.clip.start + clamp((x - KEY_W) / pps, 0, duration));
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    // Alt+클릭: 움직이지 않고 떼면 이 위치에서 음절을 자른다. Alt+드래그는 기존처럼 미세 조정(fine).
    const altSplit = e.altKey;
    const splitAt = altSplit ? clamp((x - KEY_W) / pps, hit.start, hit.end) : undefined;
    if (!altSplit) pushUndo();
    dragMetaRef.current = { moved: false, undoPushed: false };
    const dxL = Math.abs(x - xOf(hit.start));
    const dxR = Math.abs(x - xOf(hit.end));
    const nearEdge = Math.min(dxL, dxR) <= EDGE_PX;
    const mode: DragMode = altSplit ? 'move' : nearEdge ? (dxL <= dxR ? 'resize-l' : 'resize-r') : 'move';
    setSelectedId(hit.id);
    setDrag({ mode, noteId: hit.id, x, y, orig: { ...hit }, splitAt });
    if (splitAt !== undefined) {
      setMessage(`Alt+클릭 → ${splitAt.toFixed(2)}s에서 음절 자르기 (그대로 떼면 자르기 · 끌면 미세 조정)`);
    } else if (mode !== 'move') {
      setMessage(`${midiToLabel(hit.midi)} 음절 길이 조절 · ${hit.start.toFixed(2)}–${hit.end.toFixed(2)}s`);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const { x, y } = localPoint(e);
    if (drawingRef.current) {
      const p = toDrawPoint(x, y);
      const stroke = drawStrokeRef.current;
      const last = stroke[stroke.length - 1];
      if (!last || Math.abs(p.t - last.t) >= 0.012 || Math.abs(p.midi - last.midi) >= 0.08) {
        stroke.push(p);
        setDrawPts([...stroke]);
        setTip({ x: x + 14, y: y - 12, text: `음정선 ${p.t.toFixed(2)}s → ${midiToLabel(p.midi)}` });
        setMessage(`음정선 그리는 중 · ${p.t.toFixed(2)}s → ${midiToLabel(p.midi)}`);
      }
      return;
    }
    if (!drag) {
      if (x < KEY_W) {
        setHoverId(null);
        return;
      }
      const hit = hitTest(x, y);
      setHoverId(hit?.id ?? null);
      return;
    }
    const orig = drag.orig;
    if (drag.mode === 'move') {
      // Alt+클릭 후 끌기: 3px 넘게 움직이면 자르기를 취소하고 미세 드래그(fine)로 전환
      if (drag.splitAt !== undefined && !dragMetaRef.current.moved) {
        if (Math.hypot(x - drag.x, y - drag.y) <= 3) {
          setTip({ x: x + 14, y: y - 12, text: `Alt+클릭 → ${drag.splitAt.toFixed(2)}s에서 음절 자르기 (끌면 미세 조정)` });
          return;
        }
        dragMetaRef.current.moved = true;
        if (!dragMetaRef.current.undoPushed) {
          pushUndo();
          dragMetaRef.current.undoPushed = true;
        }
      }
      const fine = e.altKey || e.shiftKey;
      const rawSemis = (drag.y - y) / rowH;
      const baseCents = orig.semis * 100 + orig.cents;
      const deltaCents = fine ? Math.round((rawSemis * 100) / 5) * 5 : Math.round(rawSemis) * 100;
      const total = clamp(baseCents + deltaCents, -2400, 2400);
      const semis = Math.trunc(total / 100);
      const cents = total - semis * 100;
      const shownBefore = orig.midi + baseCents / 100;
      const shownAfter = orig.midi + total / 100;
      const conf = scaleConformity(shownAfter, keyPc(keyRoot), scale);
      const next = notesRef.current.map((n) => (n.id === orig.id ? { ...n, semis, cents } : n));
      setNotes(next);
      setTip({
        x: x + 14,
        y: y - 12,
        text: `${deltaCents >= 0 ? '+' : ''}${(total - baseCents) / 100} 반음 · ${midiToLabel(shownBefore)} → ${midiToLabel(shownAfter)}${
          fine ? ` (${cents >= 0 ? '+' : ''}${cents}¢)` : ''
        } · ${scaleStatusText(conf.status)}`,
      });
      setMessage(`${midiToLabel(shownAfter)} · ${semis >= 0 ? '+' : ''}${semis}st ${cents >= 0 ? '+' : ''}${cents}¢ · ${scaleStatusText(conf.status)}`);
    } else {
      const dt = (x - drag.x) / pps;
      let start = orig.start;
      let end = orig.end;
      if (drag.mode === 'resize-l') start = clamp(orig.start + dt, 0, orig.end - 0.06);
      else end = clamp(orig.end + dt, orig.start + 0.06, duration);
      const next = notesRef.current.map((n) => (n.id === orig.id ? { ...n, start, end } : n));
      setNotes(next);
      setTip({ x: x + 14, y: y - 12, text: `${midiToLabel(orig.midi)} 음절 ${(end - start).toFixed(2)}초` });
      setMessage(`음절 길이 ${start.toFixed(2)}–${end.toFixed(2)}s`);
    }
  };

  const finishDrag = () => {
    if (drawingRef.current) {
      drawingRef.current = false;
      setTip(null);
      const stroke = drawStrokeRef.current;
      drawStrokeRef.current = [];
      if (clip && stroke.length >= 2) {
        actions.setClipPitchDraw(clip.clip.id, stroke);
        setMessage(`음정선 저장 · ${stroke.length}점 · ${stroke[0].t.toFixed(2)}–${stroke[stroke.length - 1].t.toFixed(2)}s 구간은 그린 음정으로 재생됩니다`);
        actions.toast(`음정선을 그렸습니다 · ${stroke.length}점 (그 구간은 그린 대로 소리가 따라갑니다)`, 'ok');
      } else if (clip) {
        setDrawPts(clip.clip.pitchDraw ? [...clip.clip.pitchDraw] : []);
        setMessage('음정선은 두 점 이상 그어 주세요');
      }
      return;
    }
    if (!drag) return;
    // Alt+클릭(움직임 없음) → 누른 위치에서 음절 블록을 앞·뒤 두 조각으로 자른다
    if (drag.splitAt !== undefined && !dragMetaRef.current.moved) {
      const target = notesRef.current.find((n) => n.id === drag.noteId);
      const cutAt = drag.splitAt;
      setDrag(null);
      setTip(null);
      dragMetaRef.current = { moved: false, undoPushed: false };
      if (!target || !clip) return;
      const pieces = splitTuneNote(target, cutAt, SPLIT_MIN_PIECE);
      if (!pieces) {
        setMessage(`양쪽 조각이 ${SPLIT_MIN_PIECE.toFixed(2)}초 이상이어야 자를 수 있습니다 · 블록 가운데를 Alt+클릭하세요`);
        actions.toast(`너무 짧은 조각은 자를 수 없습니다 (양쪽 ${SPLIT_MIN_PIECE.toFixed(2)}초 이상 필요)`, 'err');
        return;
      }
      pushUndo();
      const [a, b] = pieces;
      const next = notesRef.current.flatMap((n) => (n.id === target.id ? [a, b] : n));
      setNotes(next);
      setSelectedId(b.id);
      actions.setTuneNotes(clip.clip.id, next);
      const shown = a.midi + (a.semis * 100 + a.cents) / 100;
      setMessage(
        `${midiToLabel(shown)} 음절을 ${cutAt.toFixed(2)}s에서 두 조각으로 잘랐습니다 (${(a.end - a.start).toFixed(2)}s + ${(b.end - b.start).toFixed(2)}s) · Alt+클릭 자르기`,
      );
      actions.toast(`음절을 두 조각으로 잘랐습니다 · ${cutAt.toFixed(2)}s (되돌리기 가능)`, 'ok');
      return;
    }
    dragMetaRef.current = { moved: false, undoPushed: false };
    setDrag(null);
    setTip(null);
    if (clip) actions.setTuneNotes(clip.clip.id, notesRef.current);
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!clip || drawMode) return;
    const { x, y } = localPoint(e);
    const hit = hitTest(x, y);
    if (!hit) return;
    pushUndo();
    const snapped = perfectTune(hit);
    const before = hit.midi + (hit.semis * 100 + hit.cents) / 100;
    const next = notesRef.current.map((n) => (n.id === hit.id ? { ...n, ...snapped } : n));
    setNotes(next);
    setSelectedId(hit.id);
    setMessage(`${midiToLabel(before)} → ${midiToLabel(hit.midi + (snapped.semis * 100 + snapped.cents) / 100)} · 완벽한 정음으로 스냅`);
    setTip(null);
    actions.setTuneNotes(clip.clip.id, next);
  };

  /* ------------------------------------------------------------- commands */

  /** 전체 정음 스냅: 기본은 자연스러움(몸통 튠) — 어택·테일은 그대로 두고 몸통만 스케일 중앙으로. */
  const autoTuneAll = () => {
    if (!clip) return;
    pushUndo();
    const pc = keyPc(keyRoot);
    const next = bodyMode
      ? notesRef.current.map((n) => ({ ...n, ...bodyTuneNote(n, pc, scale, 1) }))
      : notesRef.current.map((n) => ({ ...n, ...snapToScale(n, pc, scale), bodyAmount: undefined }));
    setNotes(next);
    actions.setTuneNotes(clip.clip.id, next);
    actions.setClipProps(clip.track.id, clip.clip.id, { tuneMode: bodyMode ? 'body' : 'note' });
    actions.setTuneStatus('ready');
    const label = `${keyRoot} ${scale === 'major' ? '장조' : scale === 'minor' ? '단조' : '펜타토닉'}`;
    setMessage(
      bodyMode
        ? `${next.length}개 음절의 몸통만 ${label} 스케일 정음으로 맞췄습니다 · 어택·테일 보존`
        : `${next.length}개 음절을 ${label} 스케일 정음으로 맞췄습니다 (전체 튠)`,
    );
    actions.toast(
      bodyMode
        ? `${label} 자연스러움(몸통) 튠 완료 · 말의 시작과 끝처리는 그대로 둡니다`
        : `${label} 스케일로 전체 튠 완료 · 재생하면 바로 반영됩니다`,
      'ok',
    );
  };

  const resetAll = () => {
    if (!clip) return;
    pushUndo();
    const next = notesRef.current.map((n) => ({ ...n, semis: 0, cents: 0, bodyAmount: undefined }));
    setNotes(next);
    actions.setTuneNotes(clip.clip.id, next);
    setMessage('모든 음절을 원래 피치로 되돌렸습니다');
    actions.toast('튠을 초기화했습니다 · 원래 보컬 피치로 재생됩니다', 'info');
  };

  /** 선택 구간 되돌리기: 선택한 음절의 음정 이동을 취소하고 그 구간의 그린 음정선도 지웁니다. */
  const revertSelected = () => {
    if (!clip || !selectedId) return;
    const target = notesRef.current.find((n) => n.id === selectedId);
    if (!target) return;
    pushUndo();
    const next = notesRef.current.map((n) => (n.id === selectedId ? { ...n, semis: 0, cents: 0, bodyAmount: undefined } : n));
    const nextDraw = drawPts.filter((p) => p.t < target.start || p.t > target.end);
    setNotes(next);
    setDrawPts(nextDraw);
    actions.setTuneNotes(clip.clip.id, next);
    actions.setClipPitchDraw(clip.clip.id, nextDraw.length >= 2 ? nextDraw : null);
    setMessage(`${midiToLabel(target.midi)} 음절을 원음으로 되돌렸습니다 · 그 구간 그린 선도 삭제`);
  };

  const clearDraw = () => {
    if (!clip) return;
    pushUndo();
    setDrawPts([]);
    actions.setClipPitchDraw(clip.clip.id, null);
    setMessage('그린 음정선을 지웠습니다 · 원래 튠 설정으로 재생됩니다');
  };

  /** 선택 구간 되돌리기 · 마지막 편집 되돌리기 (undo stack) */
  const undoLast = () => {
    if (!clip) return;
    const snap = undoRef.current.pop();
    setUndoDepth(undoRef.current.length);
    if (!snap) {
      setMessage('되돌릴 작업이 없습니다');
      return;
    }
    setNotes(snap.notes.map((n) => ({ ...n, curve: [...n.curve] })));
    setDrawPts(snap.draw);
    actions.setTuneNotes(clip.clip.id, snap.notes);
    actions.setClipPitchDraw(clip.clip.id, snap.draw.length >= 2 ? snap.draw : null);
    setMessage('마지막 튠 편집을 되돌렸습니다');
  };

  /* Ctrl+Z / ⌘Z = 마지막 튠 편집 되돌리기 (Alt+클릭 자르기 포함) */
  useEffect(() => {
    if (!tune.open) return;
    const onUndoKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'z') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      undoLast();
    };
    window.addEventListener('keydown', onUndoKey);
    return () => window.removeEventListener('keydown', onUndoKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tune.open, clip]);

  const zoomX = (factor: number) => setPps((p) => clamp(Math.round(p * factor), PPS_MIN, PPS_MAX));
  const zoomY = (delta: number) => setRowH((r) => clamp(r + delta, ROW_MIN, ROW_MAX));

  const nudgeFormant = (delta: number) => {
    if (!clip) return;
    actions.setClipFormant(clip.clip.id, (clip.clip.formant ?? 0) + delta);
  };
  const nudgeTranspose = (delta: number) => {
    if (!clip) return;
    actions.setClipTune(clip.clip.id, { pitchSemis: (clip.clip.pitchSemis ?? 0) + delta });
  };
  const nudgeFine = (delta: number) => {
    if (!clip) return;
    actions.setClipTune(clip.clip.id, { pitchCents: (clip.clip.pitchCents ?? 0) + delta });
  };

  /* metrics for the status bar + automated tests */
  const driftBefore = analysis ? analysis.meanAbsCents : null;
  const driftAfter = useMemo(() => {
    if (!notes.length) return null;
    let sum = 0;
    notes.forEach((n) => {
      const shown = n.midi + (n.semis * 100 + n.cents) / 100;
      sum += Math.abs(shown - Math.round(shown)) * 100;
    });
    return sum / notes.length;
  }, [notes]);

  const selected = notes.find((n) => n.id === selectedId) ?? null;
  const kpc = keyPc(keyRoot);
  const conformity = useMemo(
    () => notes.map((n) => scaleConformity(n.midi + (n.semis * 100 + n.cents) / 100, kpc, scale, SCALE_TOLERANCE_CENTS)),
    [notes, kpc, scale],
  );
  const inScaleCount = conformity.reduce((sum, c) => sum + (c.inScale ? 1 : 0), 0);
  const outOfScaleCount = notes.length - inScaleCount;
  const selectedConf = selected ? scaleConformity(selected.midi + (selected.semis * 100 + selected.cents) / 100, kpc, scale, SCALE_TOLERANCE_CENTS) : null;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as unknown as { __tuneDebug?: unknown }).__tuneDebug = {
      open: tune.open,
      clipId: clip?.clip.id ?? null,
      duration,
      pps,
      rowH,
      width,
      height,
      keyWidth: KEY_W,
      rulerH: RULER_H,
      driftBefore,
      driftAfter,
      bodyMode,
      drawMode,
      undoDepth,
      keyRoot,
      scale,
      scaleToleranceCents: SCALE_TOLERANCE_CENTS,
      inScaleCount,
      outOfScaleCount,
      formant: clip?.clip.formant ?? 0,
      transpose: clip?.clip.pitchSemis ?? 0,
      fineCents: clip?.clip.pitchCents ?? 0,
      tuneMode: clip?.clip.tuneMode ?? null,
      pitchDrawCount: drawPts.length,
      pitchDraw: drawPts.map((p) => ({ ...p })),
      notes: notes.map((n, i) => {
        const shown = n.midi + (n.semis * 100 + n.cents) / 100;
        const body = bodyRange(n);
        const conf = conformity[i];
        return {
          id: n.id,
          start: n.start,
          end: n.end,
          midi: n.midi,
          semis: n.semis,
          cents: n.cents,
          displayed: shown,
          x: xOf((n.start + n.end) / 2),
          y: yOf(shown),
          w: xOf(n.end) - xOf(n.start),
          label: midiToLabel(shown),
          bodyStart: body.start,
          bodyEnd: body.end,
          body: body.hasBody,
          bodyAmount: n.bodyAmount ?? null,
          inScale: conf.inScale,
          scaleStatus: conf.status,
          scaleDeviationCents: Math.round(conf.deviationCents * 10) / 10,
          nearestScaleLabel: midiToLabel(conf.nearestScaleMidi),
          curvePoints: n.curve.length,
        };
      }),
    };
  }, [tune.open, clip, notes, conformity, pps, rowH, width, height, keyRoot, scale, inScaleCount, outOfScaleCount, driftBefore, driftAfter, xOf, yOf, duration, bodyMode, drawMode, undoDepth, drawPts]);

  if (!tune.open) return null;

  if (!clip) {
    return (
      <div className="tune-backdrop" onMouseDown={() => actions.closeTuneEditor()}>
        <div className="tune-panel small" onMouseDown={(e) => e.stopPropagation()}>
          <header className="tune-head">
            <div className="tune-title">
              <span className="tune-mark">🎹</span>
              <div>
                <b>멜로다인 튠 에디터</b>
                <em>GRAPHIC PITCH EDITOR</em>
              </div>
            </div>
            <button className="icon-btn" type="button" onClick={() => actions.closeTuneEditor()} aria-label="닫기">
              ✕
            </button>
          </header>
          <div className="tune-empty">
            <p>튠할 보컬 클립이 없습니다. 1번 칼럼에서 MR·보컬을 올리거나 ‘가상 마이크로 테이크’를 만든 뒤 클립을 선택해 주세요.</p>
            <button className="mini-btn" type="button" onClick={() => actions.closeTuneEditor()}>
              닫기
            </button>
          </div>
        </div>
      </div>
    );
  }

  const busy = tune.status === 'analyzing';

  return (
    <div className="tune-backdrop" onMouseDown={(e) => e.target === e.currentTarget && actions.closeTuneEditor()}>
      <div className="tune-panel" role="dialog" aria-label="멜로다인 튠 에디터">
        <header className="tune-head">
          <div className="tune-title">
            <span className="tune-mark">🎹</span>
            <div>
              <b>멜로다인 튠 에디터</b>
              <em>GRAPHIC PITCH EDITOR</em>
            </div>
          </div>
          <div className="tune-target">
            <span className="tune-target-track" style={{ borderColor: clip.track.color, color: clip.track.color }}>
              {clip.track.name}
            </span>
            <span className="tune-target-clip">{clip.clip.name}</span>
            <span className="tune-target-len">{clip.clip.duration.toFixed(2)}s</span>
          </div>
          <button className="icon-btn" type="button" data-test="tune-close" onClick={() => actions.closeTuneEditor()} aria-label="닫기">
            ✕
          </button>
        </header>

        <div className="tune-toolbar">
          <button className="tune-btn primary" type="button" data-test="tune-autotune" onClick={autoTuneAll} disabled={!notes.length}>
            ✨ 전체 정음 스냅
          </button>
          <div className="tune-scale">
            <span className="tune-scale-label">스케일</span>
            <select
              className="key-select"
              data-test="tune-key"
              value={keyRoot}
              aria-label="루트 키"
              onChange={(e) => setKeyRoot(e.target.value)}
            >
              {NOTE_NAMES.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
            <select
              className="key-select"
              data-test="tune-scale"
              value={scale}
              aria-label="스케일"
              onChange={(e) => setScale(e.target.value as ScaleName)}
            >
              <option value="major">장조 Major</option>
              <option value="minor">단조 Minor</option>
              <option value="pentatonic">펜타토닉 Pentatonic</option>
            </select>
          </div>
          <button className="tune-btn" type="button" data-test="tune-reset" onClick={resetAll} disabled={!notes.length}>
            ↺ 초기화
          </button>
          <div className="tune-zoom">
            <span>줌</span>
            <button className="tune-btn tiny" type="button" data-test="tune-zoom-x-out" onClick={() => zoomX(1 / 1.4)} aria-label="가로 축소">
              −
            </button>
            <span className="tune-zoom-val" data-test="tune-zoom-val">
              ×{(pps / 96).toFixed(1)}
            </span>
            <button className="tune-btn tiny" type="button" data-test="tune-zoom-x-in" onClick={() => zoomX(1.4)} aria-label="가로 확대">
              +
            </button>
            <span className="tune-zoom-sep">/</span>
            <button className="tune-btn tiny" type="button" data-test="tune-zoom-y-out" onClick={() => zoomY(-2)} aria-label="세로 축소">
              ↕−
            </button>
            <button className="tune-btn tiny" type="button" data-test="tune-zoom-y-in" onClick={() => zoomY(2)} aria-label="세로 확대">
              ↕+
            </button>
          </div>
          <button
            className={`tune-btn play ${state.isPlaying ? 'on' : ''}`}
            type="button"
            data-test="tune-play"
            onClick={() => actions.togglePlay()}
          >
            {state.isPlaying ? '⏸ 정지' : '▶ 재생'}
          </button>
          <span
            className="tune-hint"
            data-test="tune-hint"
            title="블록 드래그 = 음정 이동 · 더블클릭 = 완벽한 정음 스냅 · Alt+클릭 = 음절 자르기 · 파랑 = 스케일 정음 / 빨강 = 이탈 음(스케일 밖 또는 음정 흔들림)"
          >
            {drawMode
              ? '✏️ 그리기 모드 — 피아노 롤을 눌러 끌면 그 음정선을 소리가 따라갑니다'
              : '드래그 음정 · 더블클릭 정음 · Alt+클릭 자르기 · 파랑=스케일 정음 / 빨강=이탈 · 어택/테일 어두운 구간(보존)'}
          </span>
        </div>

        <div className="tune-toolbar tune-toolbar2">
          <button
            className={`tune-btn ${bodyMode ? 'primary' : ''}`}
            type="button"
            data-test="tune-body-mode"
            title="말의 시작(어택)·끝처리(테일)는 그대로 두고 음이 이어지는 몸통만 스케일 음 가운데로 정렬"
            onClick={() => setBodyMode((v) => !v)}
          >
            🧍 자연스러움(몸통 튠) {bodyMode ? 'ON' : 'OFF'}
          </button>
          <button
            className={`tune-btn ${drawMode ? 'primary' : ''}`}
            type="button"
            data-test="tune-draw-mode"
            title="음정선을 마우스로 그리는 대로 소리가 따라갑니다"
            onClick={() => {
              setDrawMode((v) => !v);
              setDrag(null);
              drawingRef.current = false;
            }}
          >
            ✏️ 음정선 그리기 {drawMode ? 'ON' : 'OFF'}
          </button>
          <button className="tune-btn" type="button" data-test="tune-undo" onClick={undoLast} disabled={undoDepth === 0} title="마지막 튠 편집 되돌리기">
            ↶ 되돌리기{undoDepth > 0 ? ` (${undoDepth})` : ''}
          </button>
          <button
            className="tune-btn"
            type="button"
            data-test="tune-revert-selected"
            onClick={revertSelected}
            disabled={!selectedId}
            title="선택한 음절만 원음으로 되돌리고 그 구간의 그린 음정선도 삭제"
          >
            ↩ 선택 되돌리기
          </button>
          <button className="tune-btn" type="button" data-test="tune-draw-clear" onClick={clearDraw} disabled={drawPts.length < 2} title="그린 음정선 전체 삭제">
            🧽 음정선 지우기{drawPts.length >= 2 ? ` (${drawPts.length}점)` : ''}
          </button>
          <div className="tune-trim-row">
            <span className="tune-scale-label">포먼트</span>
            <button className="tune-btn tiny" type="button" data-test="tune-formant-dec" onClick={() => nudgeFormant(-0.5)}>
              −
            </button>
            <span className="tune-zoom-val" data-test="tune-formant-value">
              {(clip.clip.formant ?? 0) === 0 ? '원음' : `${(clip.clip.formant ?? 0) > 0 ? '+' : ''}${(clip.clip.formant ?? 0).toFixed(1)}st`}
            </span>
            <button className="tune-btn tiny" type="button" data-test="tune-formant-inc" onClick={() => nudgeFormant(0.5)}>
              +
            </button>
            <span className="tune-zoom-sep">/</span>
            <span className="tune-scale-label">트랜스포즈</span>
            <button className="tune-btn tiny" type="button" data-test="tune-transpose-dec" onClick={() => nudgeTranspose(-1)}>
              −
            </button>
            <span className="tune-zoom-val" data-test="tune-transpose-value">
              {(clip.clip.pitchSemis ?? 0) > 0 ? '+' : ''}
              {clip.clip.pitchSemis ?? 0}st
            </span>
            <button className="tune-btn tiny" type="button" data-test="tune-transpose-inc" onClick={() => nudgeTranspose(1)}>
              +
            </button>
            <span className="tune-zoom-sep">/</span>
            <span className="tune-scale-label">파인튠</span>
            <button className="tune-btn tiny" type="button" data-test="tune-fine-dec" onClick={() => nudgeFine(-5)}>
              −
            </button>
            <span className="tune-zoom-val" data-test="tune-fine-value">
              {(clip.clip.pitchCents ?? 0) > 0 ? '+' : ''}
              {clip.clip.pitchCents ?? 0}¢
            </span>
            <button className="tune-btn tiny" type="button" data-test="tune-fine-inc" onClick={() => nudgeFine(5)}>
              +
            </button>
          </div>
        </div>

        <div className="tune-stage">
          <div className="tune-scroll" ref={scrollRef}>
            <div
              className="tune-grid"
              ref={gridRef}
              style={{ width, height }}
              data-test="tune-grid"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={finishDrag}
              onPointerCancel={finishDrag}
              onDoubleClick={onDoubleClick}
              onPointerLeave={() => {
                if (!drag && !drawingRef.current) setHoverId(null);
              }}
            >
              <canvas ref={baseRef} className="tune-canvas base" style={{ width, height }} />
              <canvas ref={overlayRef} className="tune-canvas overlay" style={{ width, height }} />
              {tip && (
                <div className="tune-tip" data-test="tune-drag-tip" style={{ left: tip.x, top: tip.y }}>
                  {tip.text}
                </div>
              )}
              {busy && <div className="tune-loading">음절을 분석하는 중…</div>}
            </div>
          </div>
        </div>

        <footer className="tune-status">
          <span className="tune-chip" data-test="tune-note-count">
            블록 <b>{notes.length}</b>개
          </span>
          <span className="tune-chip" data-test="tune-selected">
            {selected
              ? `${midiToLabel(selected.midi + (selected.semis * 100 + selected.cents) / 100)} · ${
                  selected.semis !== 0 || selected.cents !== 0
                    ? `${selected.semis >= 0 ? '+' : ''}${selected.semis}st ${selected.cents >= 0 ? '+' : ''}${selected.cents}¢`
                    : '원음'
                } · ${selectedConf ? scaleStatusText(selectedConf.status) : ''}`
              : '블록을 선택하세요'}
          </span>
          <span className="tune-chip" data-test="tune-scale-fit" title={`현재 ${keyRoot} ${scale === 'major' ? '장조' : scale === 'minor' ? '단조' : '펜타토닉'} 기준 — 파랑 = 스케일 정음, 빨강 = 이탈 음(스케일 밖 또는 ±${SCALE_TOLERANCE_CENTS}¢ 초과)`}>
            <i className="tune-swatch in" /> 정음 <b>{inScaleCount}</b>
            <i className="tune-swatch out" /> 이탈 <b>{outOfScaleCount}</b>
          </span>
          <span className="tune-chip dim" data-test="tune-drift">
            원음 흔들림 ±{driftBefore !== null ? driftBefore.toFixed(0) : '–'}¢ → 현재 ±
            {driftAfter !== null ? driftAfter.toFixed(0) : '–'}¢
          </span>
          <span className="tune-chip dim" data-test="tune-scale-label">
            {keyRoot} {scale === 'major' ? '장조' : scale === 'minor' ? '단조' : '펜타토닉'}
          </span>
          <span className="tune-chip dim" data-test="tune-mode-label">
            {bodyMode ? '몸통 튠 · 어택/테일 보존' : '전체 튠'}{drawPts.length >= 2 ? ` · 그린 선 ${drawPts.length}점` : ''}
          </span>
          <span className="tune-message" data-test="tune-message">
            {message}
          </span>
          <span className="tune-legend">
            <i style={{ background: TONE_IN.fill }} data-test="tune-legend-in" /> 파랑=정음
            <i style={{ background: TONE_OUT.fill }} data-test="tune-legend-out" /> 빨강=이탈
            <i className="line" /> 실제 피치 커브
            <i style={{ background: '#f472b6' }} /> 그린 음정선
          </span>
        </footer>
      </div>
    </div>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}
