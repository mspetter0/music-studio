import { useEffect, useMemo, useRef, useState } from 'react';
import { actions, selectSelectedClip, useStudio } from '../store';
import { engine } from '../audio/engine';
import { formatTime } from '../audio/wav';
import { findOverlaps } from '../audio/dsp';
import { Meter } from './ui';
import type { Clip, GridDivision, Track } from '../types';

const GRID_DIVS: GridDivision[] = ['1/4', '1/8', '1/16'];

export function gridStepOf(bpm: number, double: boolean, division: GridDivision): number {
  const beat = 60 / (double ? bpm * 2 : bpm);
  return division === '1/4' ? beat : division === '1/8' ? beat / 2 : beat / 4;
}

const HEAD_W = 152;
const LANE_H = 96;

export function TrackEditor() {
  const state = useStudio();
  const { tracks, zoom, playhead, length, grid } = state;
  const laneW = Math.max(420, Math.round(length * zoom));
  const lanesH = tracks.length * LANE_H;
  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [liveX, setLiveX] = useState<number | null>(null);
  const sel = selectSelectedClip(state);

  const totalH = 28 + lanesH;

  useEffect(() => {
    const c = rulerRef.current;
    if (!c) return;
    const ctx = setup(c, laneW, 28);
    if (!ctx) return;
    ctx.clearRect(0, 0, laneW, 28);
    ctx.fillStyle = '#0c1117';
    ctx.fillRect(0, 0, laneW, 28);
    const step = zoom >= 70 ? 1 : zoom >= 34 ? 2 : zoom >= 16 ? 5 : 10;
    const effBpm = grid.double ? state.bpm * 2 : state.bpm;
    const beat = 60 / effBpm;
    const barLen = beat * state.beatsPerBar;
    const sub = gridStepOf(state.bpm, grid.double, grid.division);
    // bar grid
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    for (let t = 0; t <= length; t += barLen) {
      const x = Math.round(t * zoom) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 28);
      ctx.stroke();
    }
    // beat & subdivision grid (박자선 · 2× Grid)
    if (grid.on) {
      for (let t = 0, i = 0; t <= length; t += sub, i++) {
        const x = Math.round(t * zoom) + 0.5;
        const isBeat = Math.abs(t / beat - Math.round(t / beat)) < 1e-4;
        ctx.strokeStyle = isBeat ? 'rgba(34,211,238,0.42)' : 'rgba(148,163,184,0.2)';
        ctx.beginPath();
        ctx.moveTo(x, isBeat ? 14 : 20);
        ctx.lineTo(x, 28);
        ctx.stroke();
      }
    }
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= length; t += step) {
      const x = Math.round(t * zoom) + 0.5;
      ctx.strokeStyle = 'rgba(148,163,184,0.32)';
      ctx.beginPath();
      ctx.moveTo(x, 19);
      ctx.lineTo(x, 28);
      ctx.stroke();
      ctx.fillStyle = '#7c8b9e';
      ctx.fillText(formatTime(t, false), x + 4, 11);
    }
  }, [laneW, zoom, length, state.bpm, state.beatsPerBar, grid.on, grid.double, grid.division]);

  const onRuler = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const t = (e.clientX - rect.left) / zoom;
    actions.setPlayhead(t);
    if (e.buttons === 1) {
      const move = (ev: PointerEvent) => actions.setPlayhead((ev.clientX - rect.left) / zoom);
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    }
  };

  return (
    <div className="editor">
      <div className="editor-toolbar">
        <div className="toolbar-left">
          <button className="tool-btn" onClick={() => actions.splitAtPlayhead()} title="재생 헤드에서 클립 나누기" type="button">
            <span>✂</span> 나누기
          </button>
          <button className="tool-btn" onClick={() => actions.duplicateClip()} title="클립 복제" type="button">
            <span>⧉</span> 복제
          </button>
          <button className="tool-btn danger" onClick={() => actions.deleteClip()} title="클립 삭제" type="button">
            <span>🗑</span> 삭제
          </button>
          <button className="tool-btn" onClick={() => actions.normalizeClip()} title="선택 클립 피크 정규화" type="button">
            <span>⇕</span> 노멀
          </button>
        </div>
        <div className="toolbar-right">
          <div className="grid-controls" role="group" aria-label="박자선 · 메트로놈">
            <button
              className={`tool-btn small ${grid.on ? 'on' : ''}`}
              data-test="grid-toggle"
              title="타임라인 박자선(Grid) 켜기/끄기"
              onClick={() => actions.toggleGrid()}
              type="button"
            >
              ▦ 박자선
            </button>
            <button
              className={`tool-btn small ${grid.double ? 'on' : ''}`}
              data-test="grid-double"
              title="느린 곡은 2× 박자선·메트로놈으로 볼 수 있습니다"
              onClick={() => actions.toggleGridDouble()}
              type="button"
            >
              2×
            </button>
            <div className="grid-divs">
              {GRID_DIVS.map((d) => (
                <button
                  key={d}
                  className={`grid-div-btn ${grid.on && grid.division === d ? 'on' : ''}`}
                  data-test={`grid-div-${d}`}
                  title={`박자선 간격 ${d}`}
                  onClick={() => actions.setGridDivision(d)}
                  type="button"
                >
                  {d}
                </button>
              ))}
            </div>
            <button
              className={`tool-btn small ${state.metronome ? 'on' : ''}`}
              data-test="grid-metronome"
              title={`메트로놈 (${Math.round(grid.double ? state.bpm * 2 : state.bpm)} BPM)`}
              onClick={() => actions.toggleMetronome()}
              type="button"
            >
              🥁
            </button>
          </div>
          <span className="zoom-label">줌</span>
          <button className="mini-btn xs" onClick={() => actions.setZoom(zoom - 6)} type="button">
            −
          </button>
          <input
            className="zoom-range"
            type="range"
            min={8}
            max={120}
            value={zoom}
            onChange={(e) => actions.setZoom(Number(e.target.value))}
          />
          <button className="mini-btn xs" onClick={() => actions.setZoom(zoom + 6)} type="button">
            +
          </button>
          <button
            className="mini-btn xs"
            title="화면에 맞추기"
            onClick={() => {
              const el = scrollRef.current;
              if (el) actions.setZoom(Math.max(8, (el.clientWidth - HEAD_W - 16) / Math.max(1, length)));
            }}
            type="button"
          >
            ⤢
          </button>
        </div>
      </div>

      <div className="editor-scroll" ref={scrollRef}>
        <div className="editor-inner" style={{ width: HEAD_W + laneW, height: totalH }}>
          <div className="ruler-row" style={{ width: HEAD_W + laneW }}>
            <div className="ruler-corner">트랙 / TRACKS</div>
            <canvas
              ref={rulerRef}
              className="ruler-canvas"
              style={{ width: laneW, height: 28 }}
              onPointerDown={onRuler}
            />
          </div>

          {tracks.map((track) => (
            <TrackLane
              key={track.id}
              track={track}
              selected={state.selectedTrackId === track.id}
              selectedClipId={state.selectedClipId}
              zoom={zoom}
              width={laneW}
              drag={drag}
              setDrag={setDrag}
              onSeek={(t) => actions.setPlayhead(t)}
            />
          ))}

          {tracks.length === 0 && (
            <div className="editor-empty" style={{ width: HEAD_W + laneW }}>
              1번 칼럼에서 MR을 올리거나 녹음해 트랙을 만들어 주세요.
            </div>
          )}

          {liveX !== null && <div className="drop-line" style={{ left: HEAD_W + liveX }} />}
          <div className="playhead" style={{ left: HEAD_W + playhead * zoom }}>
            <div className="playhead-cap" />
          </div>
          <div className="beat-hint" style={{ left: HEAD_W + Math.min(laneW - 90, playhead * zoom + 8), top: 30 }}>
            {formatTime(playhead)}
          </div>
        </div>
      </div>

      <ClipInspector />
    </div>
  );
}

interface DragState {
  type: 'move' | 'trim-l' | 'trim-r';
  trackId: string;
  clipId: string;
  startX: number;
  orig: Clip;
  delta: number;
}

function TrackLane({
  track,
  selected,
  selectedClipId,
  zoom,
  width,
  drag,
  setDrag,
  onSeek,
}: {
  track: Track;
  selected: boolean;
  selectedClipId: string | null;
  zoom: number;
  width: number;
  drag: DragState | null;
  setDrag: (d: DragState | null) => void;
  onSeek: (t: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const state = useStudio();
  const playhead = state.playhead;

  const displayClips = useMemo(() => {
    return track.clips.map((c) => {
      if (!drag || drag.clipId !== c.id) return { clip: c, preview: false };
      const d = drag.delta;
      if (drag.type === 'move') {
        return { clip: { ...c, start: Math.max(0, drag.orig.start + d) }, preview: true };
      }
      if (drag.type === 'trim-l') {
        const newStart = Math.max(0, Math.min(drag.orig.start + d, drag.orig.start + drag.orig.duration - 0.05));
        const diff = newStart - drag.orig.start;
        return {
          clip: { ...c, start: newStart, offset: Math.max(0, drag.orig.offset + diff), duration: drag.orig.duration - diff },
          preview: true,
        };
      }
      const dur = Math.max(0.05, Math.min(drag.orig.duration + d, 60 * 10));
      return { clip: { ...c, duration: dur }, preview: true };
    });
  }, [track.clips, drag]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = setup(c, width, LANE_H);
    if (!ctx) return;
    ctx.clearRect(0, 0, width, LANE_H);
    ctx.fillStyle = selected ? 'rgba(34,211,238,0.045)' : 'rgba(255,255,255,0.012)';
    ctx.fillRect(0, 0, width, LANE_H);

    // bar grid (+ beat / subdivision grid when 박자선 is on, 2× doubles it)
    const effBpm = state.grid.double ? state.bpm * 2 : state.bpm;
    const beatLen = 60 / effBpm;
    const bar = beatLen * state.beatsPerBar;
    ctx.strokeStyle = 'rgba(148,163,184,0.07)';
    for (let t = 0; t < width / zoom; t += bar) {
      const x = Math.round(t * zoom) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, LANE_H);
      ctx.stroke();
    }
    if (state.grid.on) {
      const sub = gridStepOf(state.bpm, state.grid.double, state.grid.division);
      for (let t = 0; t < width / zoom; t += sub) {
        const isBeat = Math.abs(t / beatLen - Math.round(t / beatLen)) < 1e-4;
        ctx.strokeStyle = isBeat ? 'rgba(34,211,238,0.11)' : 'rgba(148,163,184,0.055)';
        const x = Math.round(t * zoom) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, LANE_H);
        ctx.stroke();
      }
    }
    const overlaps = findOverlaps([{ id: track.id, name: track.name, clips: track.clips }]);
    const overlapIds = new Set<string>();
    for (const h of overlaps) {
      overlapIds.add(h.aId);
      overlapIds.add(h.bId);
    }

    displayClips.forEach(({ clip, preview }) => {
      const x = Math.round(clip.start * zoom);
      const w = Math.max(3, Math.round(clip.duration * zoom));
      const y = 6 + (clip.layer % 3) * 3;
      const h = LANE_H - 14 - (clip.layer % 3) * 3;
      roundedRect(ctx, x + 0.5, y + 0.5, w, h, 4);
      ctx.fillStyle = preview ? 'rgba(34,211,238,0.18)' : hexA(track.color, 0.16);
      ctx.fill();
      ctx.strokeStyle = selectedClipId === clip.id || preview ? track.color : hexA(track.color, 0.55);
      ctx.lineWidth = selectedClipId === clip.id || preview ? 1.6 : 1;
      ctx.stroke();
      // 겹친 오디오 이벤트 — 같은 트랙에서 두 클립이 동시에 소리나는 구간
      if (overlapIds.has(clip.id)) {
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(248,113,113,0.95)';
        ctx.lineWidth = 1.6;
        roundedRect(ctx, x + 1.5, y + 1.5, Math.max(2, w - 3), Math.max(2, h - 3), 4);
        ctx.stroke();
        ctx.restore();
        if (w > 34) {
          ctx.fillStyle = '#fca5a5';
          ctx.font = '8px ui-monospace, monospace';
          ctx.textBaseline = 'bottom';
          ctx.fillText('겹침!', x + 5, y + h - 3);
        }
      }

      const peaks = engine.getPeaks(clip.bufferId, 3200);
      const buffer = engine.getBuffer(clip.bufferId);
      if (peaks && buffer && w > 4) {
        const mid = y + h / 2;
        const amp = h / 2 - 3;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 1, y + 1, w - 2, h - 2);
        ctx.clip();
        ctx.strokeStyle = hexA(track.color, 0.9);
        ctx.lineWidth = 1;
        ctx.beginPath();
        const total = buffer.duration;
        const rate = clip.speed ?? 1;
        const p0 = (clip.offset / total) * (peaks.length / 2);
        const p1 = ((clip.offset + clip.duration * rate) / total) * (peaks.length / 2);
        const stepX = Math.max(1, Math.floor(w / 320));
        for (let px = 0; px < w; px += stepX) {
          const idx = Math.floor(p0 + ((p1 - p0) * px) / Math.max(1, w));
          const min = peaks[Math.max(0, Math.min(peaks.length / 2 - 1, idx)) * 2];
          const max = peaks[Math.max(0, Math.min(peaks.length / 2 - 1, idx)) * 2 + 1];
          const xa = x + px;
          ctx.moveTo(xa + 0.5, mid - max * amp);
          ctx.lineTo(xa + 0.5, mid - min * amp);
        }
        ctx.stroke();
        ctx.restore();
      }

      if (w > 46) {
        ctx.fillStyle = 'rgba(226,238,250,0.92)';
        ctx.font = '10px "Pretendard", system-ui, sans-serif';
        ctx.textBaseline = 'top';
        ctx.fillText(clip.name.slice(0, Math.floor(w / 6)), x + 6, y + 4);
      }
      // manual tuning badge (pitch / speed)
      const semis = clip.pitchSemis ?? 0;
      const rate = clip.speed ?? 1;
      if ((semis !== 0 || (clip.pitchCents ?? 0) !== 0 || Math.abs(rate - 1) > 0.001) && w > 58) {
        const tag = [semis !== 0 ? `${semis > 0 ? '+' : ''}${semis}st` : '', Math.abs(rate - 1) > 0.001 ? `${Math.round(rate * 100)}%` : ''].filter(Boolean).join(' ');
        ctx.font = '8px ui-monospace, monospace';
        const tw = ctx.measureText(tag).width + 8;
        ctx.fillStyle = 'rgba(34,211,238,0.16)';
        ctx.strokeStyle = 'rgba(34,211,238,0.5)';
        roundedRect(ctx, x + w - tw - 4, y + 3, tw, 12, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#9ff0ff';
        ctx.fillText(tag, x + w - tw, y + 6);
      }
      // fade markers
      if (clip.fadeIn > 0.01) {
        ctx.strokeStyle = 'rgba(226,238,250,0.35)';
        ctx.beginPath();
        ctx.moveTo(x + 1, y + h);
        ctx.lineTo(x + Math.min(w, clip.fadeIn * zoom), y + 1);
        ctx.stroke();
      }
      if (clip.fadeOut > 0.01) {
        ctx.strokeStyle = 'rgba(226,238,250,0.35)';
        ctx.beginPath();
        ctx.moveTo(x + w - Math.min(w, clip.fadeOut * zoom), y + 1);
        ctx.lineTo(x + w - 1, y + h);
        ctx.stroke();
      }
    });

    // manual timing lines (타이밍 선)
    for (const { clip } of displayClips) {
      for (const m of clip.timingMarks ?? []) {
        const tx = Math.round((clip.start + m.t) * zoom) + 0.5;
        if (tx < 0 || tx > width) continue;
        ctx.strokeStyle = 'rgba(251,191,36,0.92)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(tx, 4);
        ctx.lineTo(tx, LANE_H - 4);
        ctx.stroke();
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.moveTo(tx - 4, 3);
        ctx.lineTo(tx + 4, 3);
        ctx.lineTo(tx, 9);
        ctx.closePath();
        ctx.fill();
      }
    }

    // playhead line inside lane
    ctx.strokeStyle = 'rgba(248,113,113,0.75)';
    ctx.beginPath();
    ctx.moveTo(Math.round(playhead * zoom) + 0.5, 0);
    ctx.lineTo(Math.round(playhead * zoom) + 0.5, LANE_H);
    ctx.stroke();
  }, [width, zoom, displayClips, track.color, track.id, track.name, track.clips, selectedClipId, selected, playhead, state.bpm, state.beatsPerBar, state.grid.on, state.grid.double, state.grid.division]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const t = x / zoom;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    actions.selectTrack(track.id);

    const hit = [...track.clips].reverse().find((c) => t >= c.start - 2 / zoom && t <= c.start + c.duration + 2 / zoom);
    if (!hit) {
      actions.selectClip(track.id, '');
      onSeek(t);
      return;
    }
    actions.selectClip(track.id, hit.id);
    onSeek(t);
    const pxPerSec = zoom;
    const edge = 7 / pxPerSec;
    let type: DragState['type'] = 'move';
    if (Math.abs(t - hit.start) < edge) type = 'trim-l';
    else if (Math.abs(t - (hit.start + hit.duration)) < edge) type = 'trim-r';
    setDrag({ type, trackId: track.id, clipId: hit.id, startX: e.clientX, orig: { ...hit }, delta: 0 });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag || drag.clipId === undefined) return;
    if (drag.trackId !== track.id) return;
    const raw = (e.clientX - drag.startX) / zoom;
    const beat = 60 / state.bpm / 2;
    const snapped = Math.round(raw / beat) * beat;
    const delta = Math.abs(raw - snapped) < 6 / zoom ? snapped : Math.round(raw * 100) / 100;
    setDrag({ ...drag, delta });
  };

  const onPointerUp = () => {
    if (!drag) return;
    const c = drag.orig;
    if (drag.type === 'move') {
      actions.updateClipGeometry(track.id, c.id, {
        start: Math.max(0, c.start + drag.delta),
        offset: c.offset,
        duration: c.duration,
      });
    } else if (drag.type === 'trim-l') {
      const newStart = Math.max(0, Math.min(c.start + drag.delta, c.start + c.duration - 0.05));
      const diff = newStart - c.start;
      actions.updateClipGeometry(track.id, c.id, {
        start: newStart,
        offset: Math.max(0, c.offset + diff),
        duration: c.duration - diff,
      });
    } else {
      const buffer = engine.getBuffer(c.bufferId);
      const maxDur = buffer ? buffer.duration - c.offset : c.duration;
      actions.updateClipGeometry(track.id, c.id, {
        start: c.start,
        offset: c.offset,
        duration: Math.max(0.05, Math.min(c.duration + drag.delta, maxDur)),
      });
    }
    setDrag(null);
  };

  /** 클립 더블클릭 → 바로 멜로다인 튠 에디터 열기 (보컬·오디오 클립 공통) */
  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const t = (e.clientX - rect.left) / zoom;
    const hit = [...track.clips].reverse().find((c) => t >= c.start - 2 / zoom && t <= c.start + c.duration + 2 / zoom);
    if (!hit) return;
    actions.selectTrack(track.id);
    actions.selectClip(track.id, hit.id);
    actions.openTuneEditor(hit.id);
  };

  return (
    <div className={`lane-row ${selected ? 'selected' : ''}`} style={{ height: LANE_H }}>
      <div className="track-head" style={{ width: HEAD_W }}>
        <div className="th-top">
          <span className="th-dot" style={{ background: track.color }} />
          <input
            className="th-name"
            value={track.name}
            onChange={(e) => actions.renameTrack(track.id, e.target.value)}
            spellCheck={false}
          />
          <button className="th-del" title="트랙 삭제" onClick={() => actions.removeTrack(track.id)} type="button">
            ×
          </button>
        </div>
        <div className="th-mid">
          <button
            className={`ms-btn ${track.mute ? 'on mute' : ''}`}
            onClick={() => actions.toggleMute(track.id)}
            type="button"
            title="뮤트"
          >
            M
          </button>
          <button
            className={`ms-btn ${track.solo ? 'on solo' : ''}`}
            onClick={() => actions.toggleSolo(track.id)}
            type="button"
            title="솔로"
          >
            S
          </button>
          <TrackLevel id={track.id} />
          <button
            className={`th-kind kind-btn ${track.kind === 'vocal' ? 'vox' : ''}`}
            type="button"
            data-test="track-kind"
            title="MR ↔ 보컬 트랙 전환 (기존 보컬 파일을 튠·믹싱에 쓰기)"
            disabled={track.kind !== 'mr' && track.kind !== 'vocal'}
            onClick={() => actions.setTrackKind(track.id, track.kind === 'vocal' ? 'mr' : 'vocal')}
          >
            {track.kind === 'mr' ? 'MR' : track.kind === 'vocal' ? 'VOX' : track.kind === 'inst' ? 'INST' : 'TEST'}
          </button>
        </div>
        <div className="th-slider">
          <span>VOL</span>
          <input
            type="range"
            min={0}
            max={1.4}
            step={0.01}
            value={track.volume}
            onChange={(e) => actions.setTrackVolume(track.id, Number(e.target.value))}
          />
          <span className="th-val">{Math.round(track.volume * 100)}</span>
        </div>
        <div className="th-slider">
          <span>PAN</span>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.02}
            value={track.pan}
            onChange={(e) => actions.setTrackPan(track.id, Number(e.target.value))}
          />
          <span className="th-val">{track.pan === 0 ? 'C' : track.pan < 0 ? `L${Math.round(-track.pan * 100)}` : `R${Math.round(track.pan * 100)}`}</span>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        className="lane-canvas"
        style={{ width, height: LANE_H }}
        title="클립을 더블클릭하면 멜로다인 튠 에디터가 열립니다"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
      />
    </div>
  );
}

function TrackLevel({ id }: { id: string }) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setLevel(engine.getTrackLevel(id)), 110);
    return () => window.clearInterval(t);
  }, [id]);
  return <Meter value={level} height={5} color="#34d399" />;
}

function ClipInspector() {
  const state = useStudio();
  const sel = selectSelectedClip(state);
  if (!sel) {
    return (
      <div className="clip-inspector empty">
        <span>클립을 선택하면 구간·페이드·게인을 세밀하게 조정할 수 있습니다.</span>
        <span className="kbd-hint">파형을 드래그해 이동 · 양 끝을 끌어 자르기(Trim) · 클립을 더블클릭하면 튠 에디터 열기</span>
      </div>
    );
  }
  const { track, clip } = sel;
  const buffer = engine.getBuffer(clip.bufferId);
  return (
    <div className="clip-inspector">
      <div className="ci-head">
        <span className="ci-badge" style={{ borderColor: track.color, color: track.color }}>
          {track.name}
        </span>
        <span className="ci-name" title={clip.name}>
          {clip.name}
        </span>
        <span className="ci-sub">{buffer ? `${buffer.duration.toFixed(1)}초 원본` : '버퍼 없음'}</span>
      </div>
      <div className="ci-grid">
        <label>
          시작
          <span>{formatTime(clip.start)}</span>
        </label>
        <label>
          길이
          <span>{clip.duration.toFixed(2)}s</span>
        </label>
        <label className="ci-range">
          페이드 인
          <input
            type="range"
            min={0}
            max={2}
            step={0.01}
            value={clip.fadeIn}
            onChange={(e) => actions.setClipProps(track.id, clip.id, { fadeIn: Number(e.target.value) })}
          />
          <em>{clip.fadeIn.toFixed(2)}</em>
        </label>
        <label className="ci-range">
          페이드 아웃
          <input
            type="range"
            min={0}
            max={2}
            step={0.01}
            value={clip.fadeOut}
            onChange={(e) => actions.setClipProps(track.id, clip.id, { fadeOut: Number(e.target.value) })}
          />
          <em>{clip.fadeOut.toFixed(2)}</em>
        </label>
        <label className="ci-range">
          게인
          <input
            type="range"
            min={0.1}
            max={2}
            step={0.01}
            value={clip.gain}
            onChange={(e) => actions.setClipProps(track.id, clip.id, { gain: Number(e.target.value) })}
          />
          <em>{(20 * Math.log10(clip.gain)).toFixed(1)}dB</em>
        </label>
        <label>
          버퍼 오프셋
          <span>{clip.offset.toFixed(2)}s</span>
        </label>
      </div>
      <div className="ci-actions">
        <button className="mini-btn" type="button" data-test="ci-tune" title="클립을 더블클릭해도 바로 열립니다" onClick={() => actions.openTuneEditor(clip.id)}>
          🎹 멜로다인 튠 에디터
        </button>
        {(track.kind === 'mr' || track.kind === 'vocal') && (
          <button
            className="mini-btn"
            type="button"
            data-test="ci-kind"
            onClick={() => actions.setTrackKind(track.id, track.kind === 'vocal' ? 'mr' : 'vocal')}
          >
            {track.kind === 'vocal' ? 'MR 트랙으로 전환' : '보컬 트랙으로 전환'}
          </button>
        )}
      </div>
    </div>
  );
}

function setup(canvas: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D | null {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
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

function hexA(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
