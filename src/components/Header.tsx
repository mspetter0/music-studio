import { useEffect, useRef, useState } from 'react';
import { actions, useStudio } from '../store';
import { engine } from '../audio/engine';
import { formatTime } from '../audio/wav';
import { Meter, InlineNumber } from './ui';
import { API_MODE_LABEL } from '../audio/externalApi';

export function Header() {
  const state = useStudio();
  const apiLabel = state.api.mode === 'builtin' ? '내장 DSP' : API_MODE_LABEL[state.api.mode];

  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark">
          <span>4</span>
        </div>
        <div className="brand-text">
          <div className="brand-title">
            STUDIO <b>4</b>
          </div>
          <div className="brand-sub">녹음 · 믹싱 · 앨범 커버</div>
        </div>
      </div>

      <button
        className={`hub-open-btn ${state.view === 'hub' ? 'on' : ''}`}
        type="button"
        data-test="hub-open"
        title="프로젝트 허브 — 작업을 닫고 다음 곡 열기"
        onClick={() => actions.openHub()}
      >
        <span className="hub-open-ico">🗂</span>
        <span className="hub-open-name">{state.currentProjectName}</span>
      </button>

      <nav className="view-tabs">
        <button
          type="button"
          className={state.view === 'studio' ? 'on' : ''}
          onClick={() => actions.setView('studio')}
        >
          <span className="tab-emoji">🎙️</span>
          4분할 녹음·믹싱 스튜디오
        </button>
        <button
          type="button"
          className={state.view === 'cover' ? 'on' : ''}
          onClick={() => actions.setView('cover')}
        >
          <span className="tab-emoji">🎨</span>
          앨범 커버 추천 스튜디오
        </button>
      </nav>

      {state.view === 'studio' ? (
        <div className="transport">
          <button className="tbtn" title="처음으로" onClick={() => actions.stop()} type="button">
            <svg viewBox="0 0 24 24" width="15" height="15">
              <rect x="5" y="5" width="3.5" height="14" rx="1" fill="currentColor" />
              <path d="M19 5.5v13L9.5 12z" fill="currentColor" />
            </svg>
          </button>
          <button
            className={`tbtn play ${state.isPlaying ? 'on' : ''}`}
            title={state.isPlaying ? '일시정지' : '재생 (Space)'}
            onClick={() => actions.togglePlay()}
            type="button"
          >
            {state.isPlaying ? (
              <svg viewBox="0 0 24 24" width="17" height="17">
                <rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" />
                <rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="17" height="17">
                <path d="M8 5.5v13L19 12z" fill="currentColor" />
              </svg>
            )}
          </button>
          <button
            className={`tbtn rec ${state.isRecording ? 'on' : ''}`}
            title="녹음 시작/정지"
            onClick={() => actions.toggleRecord()}
            type="button"
          >
            <span className="rec-dot" />
          </button>
          <div className="timecode">
            <span className="tc-now">{formatTime(state.playhead)}</span>
            <span className="tc-sep">/</span>
            <span className="tc-total">{formatTime(state.length)}</span>
          </div>
          <div className="bpm-box">
            <span className="bpm-label">BPM</span>
            <InlineNumber value={state.bpm} min={40} max={220} onChange={(v) => actions.setBpm(v)} width={38} />
            <button
              className={`tbtn metro ${state.metronome ? 'on' : ''}`}
              title="메트로놈"
              onClick={() => actions.toggleMetronome()}
              type="button"
            >
              <svg viewBox="0 0 24 24" width="15" height="15">
                <path d="M10 4h4l3.5 16h-11z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                <path d="M12 16l3-9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
      ) : (
        <div className="cover-top-meta">
          <span className="cover-top-chip">1400 × 1400 PNG</span>
          <span className="cover-top-text">DistroKid · 유통 규격 커버</span>
          {state.isPlaying && <span className="cover-top-playing">● 재생 중</span>}
        </div>
      )}

      <div className="topbar-right">
        <MiniMasterMeter />
        <button className={`api-btn ${state.api.mode !== 'builtin' ? 'active' : ''}`} onClick={() => actions.setApiOpen(true)} type="button">
          <span className="api-gear">⚙</span>
          <span className="api-btn-text">
            <b>AI API 설정</b>
            <em>{apiLabel}</em>
          </span>
        </button>
        <button className="icon-btn ghost" title="사용법" onClick={() => actions.setHelpOpen(true)} type="button">
          ?
        </button>
      </div>
    </header>
  );
}

function MiniMasterMeter() {
  const [peak, setPeak] = useState(0);
  const [lufs, setLufs] = useState(-70);
  const raf = useRef(0);
  const state = useStudio();

  useEffect(() => {
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const m = engine.getMasterMeters();
      setPeak((p) => Math.max(p * 0.82, Math.min(1, (m.peakDb + 60) / 60)));
      setLufs(m.lufs);
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf.current);
    };
  }, []);

  return (
    <div className="mini-meter" title={`피크 ${(peak * 60 - 60).toFixed(1)} dBFS · ${lufs.toFixed(1)} LUFS`}>
      <div className="mini-meter-row">
        <span>PEAK</span>
        <Meter value={peak} height={5} peak={peak} />
      </div>
      <div className="mini-meter-lufs">
        <span>{lufs > -69 ? lufs.toFixed(1) : '—'}</span> LUFS
        {state.isPlaying && <i className="live-dot" />}
      </div>
    </div>
  );
}
