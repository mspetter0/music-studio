import { actions, useStudio } from '../store';
import { GenrePanel } from './GenrePanel';
import { ManualPanel } from './ManualPanel';
import { MixPanel } from './MixPanel';
import { MasterPanel } from './MasterPanel';
import { AssistantPanel } from './AssistantPanel';

/**
 * Column 3: tab bar (automatic genre/reference ↔ AI assistant ↔ manual pitch·beat·key) on top of
 * the mixing and mastering panels, which stay available in every tab.
 */
export function MixColumn({ className = 'col-body' }: { className?: string }) {
  const state = useStudio();
  const tab = state.mixTab;
  return (
    <div className={className}>
      <div className="mix-tabs three" role="tablist" aria-label="믹싱·마스터링 모드">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'auto'}
          className={tab === 'auto' ? 'on' : ''}
          data-test="tab-auto"
          onClick={() => actions.setMixTab('auto')}
        >
          <span className="mtab-ico">🎛️</span>
          <span className="mtab-text">
            <b>자동 · 레퍼런스</b>
            <em>장르 · 곡 매칭</em>
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'assistant'}
          className={tab === 'assistant' ? 'on' : ''}
          data-test="tab-assistant"
          onClick={() => actions.setMixTab('assistant')}
        >
          <span className="mtab-ico">🤖</span>
          <span className="mtab-text">
            <b>AI 어시스턴트</b>
            <em>미리보기 · 체인</em>
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'manual'}
          className={tab === 'manual' ? 'on' : ''}
          data-test="tab-manual"
          onClick={() => actions.setMixTab('manual')}
        >
          <span className="mtab-ico">🎹</span>
          <span className="mtab-text">
            <b>수동 편집</b>
            <em>음정 · 박자 · 키</em>
          </span>
        </button>
      </div>
      {tab === 'auto' ? <GenrePanel /> : tab === 'assistant' ? <AssistantPanel /> : <ManualPanel />}
      <MixPanel />
      <MasterPanel />
    </div>
  );
}
