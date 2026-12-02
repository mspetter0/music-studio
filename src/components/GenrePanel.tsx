import { useRef } from 'react';
import { actions, useStudio } from '../store';
import { GENRES, fmtDb, genrePreset } from '../audio/genre';
import { SectionTitle } from './ui';

/**
 * Column 3 top block: one-click genre presets and the reference-song matching panel
 * (audio file · song title text · generated sample reference).
 */
export function GenrePanel() {
  const state = useStudio();
  const g = state.genre;
  const fileRef = useRef<HTMLInputElement>(null);
  const active = g.selected ? genrePreset(g.selected) : null;
  const hasAudio = state.tracks.some((t) => t.clips.length);

  return (
    <section className="panel genre">
      <SectionTitle
        title="장르 · 레퍼런스"
        en="GENRE · REFERENCE"
        right={
          <button className="mini-btn xs" type="button" onClick={() => actions.resetGenrePreset()} title="장르·레퍼런스 설정을 기본값으로">
            초기화
          </button>
        }
      />

      <div className="genre-chips" role="group" aria-label="장르 프리셋">
        {GENRES.map((def) => {
          const on = g.selected === def.key;
          return (
            <button
              key={def.key}
              type="button"
              className={`genre-chip ${on ? 'on' : ''}`}
              onClick={() => actions.applyGenrePreset(def.key)}
              title={`${def.hint} · 타깃 ${def.target.targetLufs} LUFS · 음정 ${def.target.pitchStrength}%`}
              aria-pressed={on}
            >
              <span className="gc-name">{def.label}</span>
              <span className="gc-en">{def.en}</span>
            </button>
          );
        })}
      </div>

      {active ? (
        <div className="genre-active">
          <b>{active.label}</b>
          <span>
            EQ {fmtDb(active.target.eq.low)} / {fmtDb(active.target.eq.mid)} / {fmtDb(active.target.eq.high)}dB · 타깃{' '}
            {active.target.targetLufs.toFixed(1)} LUFS · 음정 {active.target.pitchStrength}%
          </span>
        </div>
      ) : (
        <p className="hint-text">장르를 고르면 EQ·컴프·리버브·음정·타깃 LUFS가 바로 적용됩니다.</p>
      )}

      <div className="ref-block">
        <div className="fx-head">
          <span>
            레퍼런스 곡 매칭 <em>REFERENCE</em>
          </span>
          {g.busy && <span className="ref-busy">분석 중…</span>}
        </div>
        <input
          className="ref-input"
          type="text"
          value={g.refInput}
          placeholder="예: 폴킴 - 너를 만나 / 빌 에반스 재즈"
          onChange={(e) => actions.setReferenceInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void actions.applyReferenceText();
          }}
          aria-label="레퍼런스 곡명 또는 스타일"
        />
        <div className="row-2">
          <button className="mini-btn solid" type="button" onClick={() => void actions.applyReferenceText()} disabled={g.busy}>
            레퍼런스 느낌 적용
          </button>
          <button className="mini-btn" type="button" onClick={() => fileRef.current?.click()} disabled={g.busy}>
            음원 파일 매칭
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
          hidden
          data-testid="reference-file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void actions.applyReferenceFile(file);
          }}
        />
        <div className="row-2">
          <button className="mini-btn wide" type="button" onClick={() => void actions.generateReferenceSample()} disabled={g.busy}>
            샘플 레퍼런스 생성 · 매칭
          </button>
          {g.refBufferId && (
            <button className="mini-btn" type="button" onClick={() => actions.previewReferenceSample()} title="생성한 샘플 레퍼런스 듣기">
              ▶
            </button>
          )}
        </div>

        {g.busy && (
          <div className="genre-progress">
            <span className="gp-dot" />
            {g.step}
          </div>
        )}

        {g.refStats && !g.busy && (
          <div className="ref-stats">
            <span className="rs-label">레퍼런스</span>
            <span>{g.refLabel}</span>
            <div className="rs-bars">
              <span>
                저 <b>{Math.round(g.refStats.lowShare * 100)}%</b>
              </span>
              <span>
                중 <b>{Math.round(g.refStats.midShare * 100)}%</b>
              </span>
              <span>
                고 <b>{Math.round(g.refStats.highShare * 100)}%</b>
              </span>
              <span>
                크레스트 <b>{g.refStats.crestDb.toFixed(1)}dB</b>
              </span>
            </div>
          </div>
        )}

        {g.result && !g.busy && (
          <div className="genre-result">
            <div className="gr-badge">
              <span className="ok-dot" />
              {g.result.badge}
            </div>
            <div className="gr-meta">
              <span>{g.result.label}</span>
              <span>
                {g.result.source === 'preset' ? '프리셋' : g.result.source === 'file' ? '음원 파일' : g.result.source === 'sample' ? '샘플 레퍼런스' : '곡명 입력'}
                {g.result.measuredLufs !== null ? ` · 실측 ${g.result.measuredLufs.toFixed(1)} LUFS` : ''}
              </span>
            </div>
            <ul className="gr-notes">
              {g.result.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </div>
        )}

        {!hasAudio && <p className="hint-text">레퍼런스 매칭은 1번 칼럼에서 MR·보컬을 먼저 추가한 뒤 사용할 수 있습니다.</p>}
      </div>
    </section>
  );
}
