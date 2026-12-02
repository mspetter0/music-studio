import { useRef, useState } from 'react';
import { actions, useStudio } from '../store';
import { formatTime } from '../audio/wav';
import { VR_STRENGTHS } from '../audio/vocalRemover';
import { SectionTitle } from './ui';

const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}dB`;

/**
 * 원곡 → 반주(MR) 추출 카드.
 * 원곡 파일을 넣고 강도를 고른 뒤 한 번 누르면 브라우저 안에서 보컬을 지운 반주가 만들어지고,
 * (기본값으로) 2번 칼럼 MR 트랙에 바로 들어간다. 원곡 / 분리된 MR을 번갈아 들어보고 WAV로 받을 수 있다.
 */
export function VocalRemovePanel() {
  const state = useStudio();
  const vr = state.vocalRemove;
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const addedClip = vr.addedClipId
    ? state.tracks.flatMap((t) => t.clips).find((c) => c.id === vr.addedClipId)
    : undefined;
  // 지금 결과가 실제로 MR 트랙에 올라가 있는지(예전 결과가 남아 있으면 다시 추가할 수 있다)
  const added = !!addedClip && !!vr.resultBufferId && addedClip.bufferId === vr.resultBufferId;
  const busy = vr.status === 'running' || vr.status === 'loading';

  const pick = () => inputRef.current?.click();

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void actions.loadRemovalSong(file);
  };

  return (
    <section className="panel vr-panel" data-test="vr-panel">
      <SectionTitle
        title="원곡 → 반주(MR)"
        en="VOCAL REMOVER"
        right={
          <span className={`vr-chip ${vr.stats?.mode === 'mono' ? 'mono' : ''}`} data-test="vr-mode">
            {vr.status === 'done' && vr.stats
              ? vr.stats.mode === 'stereo'
                ? '센터 소거'
                : vr.stats.channels >= 2
                  ? '중역 감쇄'
                  : '모노 폴백'
              : '내장 DSP'}
          </span>
        }
      />

      <div
        className={`dropzone vr-drop ${dragging ? 'drag' : ''}`}
        role="button"
        tabIndex={0}
        data-test="vr-drop"
        onClick={pick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            pick();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <div className="drop-icon">♪</div>
        <div className="drop-main" data-test="vr-file-name">
          {vr.sourceName ?? '원곡 음원 파일 끌어다 놓기'}
        </div>
        <div className="drop-sub">
          {vr.sourceName
            ? `${formatTime(vr.sourceDuration, false)} · ${vr.sourceChannels >= 2 ? '스테레오' : '모노'} · 눌러서 변경`
            : 'MP3 · WAV · M4A · FLAC'}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="audio/*"
          hidden
          data-test="vr-file-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void actions.loadRemovalSong(file);
            e.target.value = '';
          }}
        />
      </div>

      <div className="vr-strengths" role="group" aria-label="보컬 제거 강도">
        {VR_STRENGTHS.map((s) => (
          <button
            key={s.value}
            type="button"
            title={s.hint}
            data-test={`vr-strength-${s.value}`}
            className={`vr-strength ${vr.strength === s.value ? 'on' : ''}`}
            onClick={() => actions.setVrStrength(s.value)}
          >
            {s.label}
          </button>
        ))}
      </div>

      <label className="check-line">
        <input
          type="checkbox"
          checked={vr.autoAdd}
          data-test="vr-auto-add"
          onChange={(e) => actions.setVrAutoAdd(e.target.checked)}
        />
        분리하면 MR 트랙에 자동 추가
      </label>

      <button
        className="mini-btn solid wide"
        type="button"
        data-test="vr-run"
        disabled={!vr.sourceBufferId || busy}
        onClick={() => void actions.runVocalRemove()}
      >
        {vr.status === 'running' ? `${vr.step}…` : vr.status === 'loading' ? '파일 여는 중…' : '반주(MR) 분리 실행'}
      </button>

      {vr.status === 'running' && (
        <div className="vr-progress" data-test="vr-progress">
          <div style={{ width: `${Math.round(vr.progress * 100)}%` }} />
        </div>
      )}

      {vr.error && (
        <div className="vr-error" data-test="vr-error">
          {vr.error}
        </div>
      )}

      {vr.status === 'done' && vr.stats && (
        <div className="vr-result" data-test="vr-result">
          <div className="vr-stats" data-test="vr-stats">
            <span>
              {vr.stats.mode === 'stereo'
                ? `스테레오 센터 −${Math.abs(vr.stats.centerDropDb).toFixed(1)}dB`
                : `중역 감쇄 −${Math.abs(vr.stats.bands.midDb).toFixed(1)}dB`}
            </span>
            <span>
              중역 {signed(vr.stats.bands.midDb)} · 저역 {signed(vr.stats.bands.lowDb)} · 고역{' '}
              {signed(vr.stats.bands.highDb)} · {(vr.stats.elapsedMs / 1000).toFixed(1)}초
            </span>
          </div>
          {vr.stats.mode === 'mono' && (
            <p className="hint-text mono-note" data-test="vr-mono-note">
              {vr.stats.channels >= 2
                ? '이 파일은 좌우가 거의 같아 센터 소거 대신 보컬 중역대 감쇄로만 동작합니다.'
                : '모노 파일은 좌우 분리가 없어 보컬 중역대 감쇄로만 동작합니다.'}
            </p>
          )}
          <div className="vr-grid">
            <button
              className={`mini-btn ${vr.previewing === 'source' ? 'on' : ''}`}
              type="button"
              data-test="vr-preview-source"
              onClick={() => actions.previewVocalRemove('source')}
            >
              {vr.previewing === 'source' ? '■ 원곡' : '▶ 원곡 듣기'}
            </button>
            <button
              className={`mini-btn ${vr.previewing === 'result' ? 'on' : ''}`}
              type="button"
              data-test="vr-preview-result"
              onClick={() => actions.previewVocalRemove('result')}
            >
              {vr.previewing === 'result' ? '■ MR' : '▶ 분리된 MR 듣기'}
            </button>
          </div>
          <div className="vr-grid">
            <button
              className="mini-btn solid"
              type="button"
              data-test="vr-add"
              disabled={added}
              onClick={() => actions.addRemovalToTimeline()}
            >
              {added ? '✓ MR 트랙에 추가됨' : '＋ MR 트랙에 추가'}
            </button>
            <button className="mini-btn" type="button" data-test="vr-download" onClick={() => actions.downloadVocalRemove()}>
              MR WAV 다운로드
            </button>
          </div>
          <div className="vr-file-line">
            <span>{vr.sourceName} (MR) · {formatTime(state.vocalRemove.stats?.duration ?? 0, false)}</span>
          </div>
        </div>
      )}

      <p className="hint-text" data-test="vr-hint">
        스테레오 좌우 차분으로 가운데 보컬을 지우고, 저역(&lt;180Hz)·초고역(&gt;7kHz)은 그대로 살립니다. 코러스·리버브가 넓게
        퍼진 곡은 보컬이 일부 남을 수 있어요(LALAL.AI 같은 AI 스템 분리와는 방식이 다릅니다).
      </p>
    </section>
  );
}
