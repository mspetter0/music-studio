import { actions, useStudio } from '../store';
import { GenrePanel } from './GenrePanel';
import { ManualPanel } from './ManualPanel';
import { MixPanel } from './MixPanel';
import { MasterPanel } from './MasterPanel';

/**
 * Column 3: tab bar (automatic genre/reference ↔ manual pitch·beat·key) on top of the
 * mixing and mastering panels, which stay available in both tabs.
 */
export function MixColumn({ className = 'col-body' }: { className?: string }) {
  const state = useStudio();
  const tab = state.mixTab;
  return (
    <div className={className}>
      <div className="mix-tabs" role="tablist" aria-label="믹싱·마스터링 모드">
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
          aria-selected={tab === 'manual'}
          className={tab === 'manual' ? 'on' : ''}
          data-test="tab-manual"
          onClick={() => actions.setMixTab('manual')}
        >
          <span className="mtab-ico">🎹</span>
          <span className="mtab-text">
            <b>수동 음정·박자·키</b>
            <em>클립 직접 조정</em>
          </span>
        </button>
      </div>
      {tab === 'auto' ? <GenrePanel /> : <ManualPanel />}
      <MixPanel />
      <MasterPanel />
    </div>
  );
}
