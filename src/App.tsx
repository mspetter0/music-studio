import { useEffect, useState } from 'react';
import { actions, useStudio } from './store';
import { engine } from './audio/engine';
import { Header } from './components/Header';
import { SourcesPanel } from './components/SourcesPanel';
import { TrackEditor } from './components/TrackEditor';
import { MixColumn } from './components/MixColumn';
import { Column4 } from './components/Column4';
import { ApiModal, HelpModal } from './components/ApiModal';
import { CoverStudio } from './components/CoverStudio';
import { MobileStudio } from './components/MobileStudio';
import { TuneEditor } from './components/TuneEditor';
import { ProjectHub } from './components/ProjectHub';
import { MistakeHud } from './components/MistakeHud';

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => (typeof window !== 'undefined' ? window.matchMedia(query).matches : false));
  useEffect(() => {
    const mq = window.matchMedia(query);
    const handler = () => setMatches(mq.matches);
    handler();
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [query]);
  return matches;
}

export default function App() {
  const state = useStudio();
  const isMobile = useMediaQuery('(max-width: 1023px)');

  useEffect(() => {
    const unlock = () => {
      engine.ensure().then(() => actions.setEngineReady(true)).catch(() => undefined);
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  useEffect(() => {
    if (!state.isPlaying) return;
    const id = window.setInterval(() => {
      const t = engine.getPlayhead();
      if (t >= state.length) {
        const pos = engine.pause();
        engine.stopMetronome();
        actions.pause();
        actions.setPlayhead(Math.min(pos, state.length));
      } else {
        actions.setPlayhead(t);
      }
    }, 90);
    return () => window.clearInterval(id);
  }, [state.isPlaying, state.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      if (e.key === 'Escape') {
        actions.setHelpOpen(false);
        actions.setApiOpen(false);
        return;
      }
      if (state.view !== 'studio') return;
      if (e.code === 'Space') {
        e.preventDefault();
        actions.togglePlay();
      } else if (e.key === 'r' || e.key === 'R') {
        void actions.toggleRecord();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedClipId) {
          e.preventDefault();
          actions.deleteClip();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.selectedClipId, state.view]);

  const clipCount = state.tracks.reduce((n, t) => n + t.clips.length, 0);

  return (
    <div className={`app ${isMobile ? 'is-mobile' : ''}`}>
      <Header />
      {state.view === 'hub' ? (
        <ProjectHub />
      ) : isMobile ? (
        <MobileStudio />
      ) : state.view === 'cover' ? (
        <CoverStudio />
      ) : (
        <main className="grid">
          <Column n={1} title="소스 · 녹음" en="SOURCES · RECORD" desc="MR · 마이크 · 테이크 · 가상 악기">
            <SourcesPanel />
          </Column>
          <Column n={2} title="트랙 · 파형 편집" en="TRACKS · EDIT" desc={`${state.tracks.length}트랙 · ${clipCount}클립`}>
            <TrackEditor />
          </Column>
          <Column
            n={3}
            title="믹싱 · 마스터링"
            en="MIX · MASTER"
            desc="EQ · 컴프 · 리버브 · AI 보조"
            action={
              <button
                className="hdr-ai"
                onClick={() => void actions.runAutoFix()}
                disabled={state.ai.running}
                type="button"
                title="AI 자동 수정 실행"
              >
                ✦ {state.ai.running ? `${Math.round(state.ai.progress * 100)}%` : 'AI 자동 수정'}
              </button>
            }
          >
            <MixColumn />
          </Column>
          <Column n={4} title="가사 · 저장" en="LYRICS · BOUNCE" desc="가사 창 · 최종 WAV 보관함">
            <Column4 />
          </Column>
        </main>
      )}

      <ApiModal />
      <HelpModal />
      <TuneEditor />
      {state.view === 'studio' && <MistakeHud />}
      {state.toast && <div className={`toast ${state.toast.kind}`}>{state.toast.text}</div>}
    </div>
  );
}

function Column({
  n,
  title,
  en,
  desc,
  action,
  children,
}: {
  n: number;
  title: string;
  en: string;
  desc: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className={`col col-${n}`}>
      <div className="col-head">
        <span className="col-num">{n}</span>
        <div className="col-head-text">
          <div className="col-title">
            {title} <em>{en}</em>
          </div>
          <div className="col-desc">{desc}</div>
        </div>
        {action && <div className="col-head-action">{action}</div>}
      </div>
      {children}
    </section>
  );
}
