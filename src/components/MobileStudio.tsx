import { actions, useStudio } from '../store';
import { SourcesPanel } from './SourcesPanel';
import { TrackEditor } from './TrackEditor';
import { MixColumn } from './MixColumn';
import { Column4 } from './Column4';
import { CoverStudio } from './CoverStudio';
import type { MobileTab } from '../types';

const TABS: { key: MobileTab; icon: string; label: string; sub: string }[] = [
  { key: 'sources', icon: '1', label: '파일·녹음', sub: 'MR · 녹음' },
  { key: 'mix', icon: '2·3', label: '믹싱·마스터링', sub: '파형 · AI' },
  { key: 'lyrics', icon: '4', label: '가사·저장', sub: '가사 · WAV' },
  { key: 'cover', icon: '🎨', label: '앨범 커버', sub: '1400px' },
];

export function MobileStudio() {
  const state = useStudio();
  const tab: MobileTab = state.view === 'cover' ? 'cover' : state.mobileTab === 'cover' ? 'sources' : state.mobileTab;

  return (
    <>
      <div className="mobile-scroll" key={tab}>
        {tab === 'cover' && (
          <div className="mobile-cover">
            <CoverStudio />
          </div>
        )}
        {tab === 'sources' && (
          <div className="mobile-page">
            <MobileHead n="1" title="파일 · 녹음" desc="MR 업로드 · 마이크 녹음 · 테이크 · 가상 악기" />
            <SourcesPanel />
          </div>
        )}
        {tab === 'mix' && (
          <div className="mobile-page">
            <MobileHead n="2·3" title="믹싱 · 마스터링" desc="파형 편집 · 이펙트 · 자동 음정 · AI 보정" />
            <div className="mob-editor">
              <TrackEditor />
            </div>
            <MixColumn className="mix-column-mobile" />
            <div className="mob-bottom-gap" />
          </div>
        )}
        {tab === 'lyrics' && (
          <div className="mobile-page">
            <MobileHead n="4" title="가사 · 저장" desc="녹음하며 보는 가사 · 최종 WAV 보관함" />
            <Column4 />
            <div className="mob-bottom-gap" />
          </div>
        )}
      </div>
      <nav className="mobile-tabs" aria-label="스튜디오 탭">
        {TABS.map((t) => (
          <button key={t.key} type="button" className={tab === t.key ? 'on' : ''} onClick={() => actions.setMobileTab(t.key)}>
            <span className="mt-icon">{t.icon}</span>
            <span className="mt-label">{t.label}</span>
            <span className="mt-sub">{t.sub}</span>
          </button>
        ))}
      </nav>
    </>
  );
}

function MobileHead({ n, title, desc }: { n: string; title: string; desc: string }) {
  return (
    <div className="mobile-head">
      <span className="col-num">{n}</span>
      <div>
        <div className="mobile-head-title">{title}</div>
        <div className="mobile-head-desc">{desc}</div>
      </div>
    </div>
  );
}
