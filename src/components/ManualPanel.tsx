import { useEffect, useState } from 'react';
import { actions, selectSelectedClip, useStudio } from '../store';
import { engine } from '../audio/engine';
import { NOTE_NAMES } from '../audio/analysis';
import { Seg, SectionTitle, fmtDb } from './ui';
import type { Clip, GridValue, ScaleName, Track } from '../types';

const SCALE_LABEL: Record<ScaleName, string> = { major: '장조', minor: '단조', pentatonic: '펜타토닉' };

/** Manual pitch / beat / key editing for a chosen vocal track or clip (column 3, second tab). */
export function ManualPanel() {
  const state = useStudio();
  const selected = selectSelectedClip(state);
  const withClips = state.tracks.filter((t) => t.clips.length);
  const fallback = withClips.find((t) => t.kind === 'vocal') ?? withClips[0];
  const track: Track | undefined = selected?.track ?? fallback;
  const clip: Clip | undefined = selected?.clip ?? track?.clips[0];
  const m = state.master;
  const keys = state.manual.keys;

  if (!track || !clip) {
    return (
      <section className="panel manual">
        <SectionTitle title="수동 음정 · 박자 · 키" en="MANUAL TUNING" />
        <p className="hint-text">1번 칼럼에서 MR을 올리거나 보컬을 녹음하면 클립별로 음정·박자·키를 직접 조정할 수 있습니다.</p>
      </section>
    );
  }

  const speed = clip.speed ?? 1;
  const semis = clip.pitchSemis ?? 0;
  const cents = clip.pitchCents ?? 0;
  const nudge = clip.nudgeMs ?? 0;
  const segments = clip.pitchSegments ?? [];
  const ratio = Math.pow(2, (semis * 100 + cents) / 1200);

  return (
    <section className="panel manual">
      <SectionTitle
        title="수동 음정 · 박자 · 키"
        en="MANUAL TUNING"
        right={
          <button className="mini-btn xs" type="button" onClick={() => actions.resetClipTune(clip.id)} title="선택 클립의 수동 설정 초기화">
            초기화
          </button>
        }
      />

      <button
        className="tune-open-btn"
        type="button"
        data-test="open-tune-editor"
        onClick={() => actions.openTuneEditor(clip.id)}
      >
        <span className="tob-ico">🎹</span>
        <span className="tob-text">
          <b>멜로다인 튠 에디터 열기</b>
          <em>음절 블록 드래그 · 더블클릭 정음 · Alt+클릭 자르기 · 트랙 클립 더블클릭으로 열기</em>
        </span>
        <span className="tob-arrow">›</span>
      </button>

      <div className="man-target">
        <div className="man-tracks" role="group" aria-label="대상 트랙">
          {state.tracks.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`man-chip ${t.id === track.id ? 'on' : ''} ${t.clips.length ? '' : 'empty'}`}
              style={{ borderColor: t.id === track.id ? t.color : undefined }}
              onClick={() => t.clips.length && actions.selectClip(t.id, t.clips[0].id)}
            >
              {t.name}
            </button>
          ))}
        </div>
        <div className="man-clips" role="group" aria-label="대상 클립">
          {track.clips.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`man-clip ${c.id === clip.id ? 'on' : ''}`}
              onClick={() => actions.selectClip(track.id, c.id)}
            >
              {c.name} · {c.start.toFixed(2)}s
            </button>
          ))}
        </div>
      </div>

      {/* ------------------------------------------------------------ pitch */}
      <div className="fx-group">
        <div className="fx-head">
          <span>
            음정 <em>PITCH</em>
          </span>
          <span className="fx-note">
            {semis > 0 ? '+' : ''}
            {semis}st {cents > 0 ? '+' : ''}
            {cents}¢ · ×{ratio.toFixed(4)}
          </span>
        </div>
        <div className="slider-row">
          <span className="slider-label">반음</span>
          <input
            type="range"
            min={-12}
            max={12}
            step={1}
            value={semis}
            data-test="pitch-semis"
            onChange={(e) => actions.setClipTune(clip.id, { pitchSemis: Number(e.target.value) })}
          />
          <span className="slider-value">
            {semis > 0 ? '+' : ''}
            {semis} st
          </span>
        </div>
        <div className="slider-row">
          <span className="slider-label">센트</span>
          <input
            type="range"
            min={-50}
            max={50}
            step={1}
            value={cents}
            data-test="pitch-cents"
            onChange={(e) => actions.setClipTune(clip.id, { pitchCents: Number(e.target.value) })}
          />
          <span className="slider-value">
            {cents > 0 ? '+' : ''}
            {cents} ¢
          </span>
        </div>
        <div className="man-actions">
          <button className="mini-btn xs" type="button" onClick={() => actions.setClipTune(clip.id, { pitchSemis: semis - 1 })}>
            −1 st
          </button>
          <button className="mini-btn xs" type="button" onClick={() => actions.setClipTune(clip.id, { pitchSemis: semis + 1 })}>
            +1 st
          </button>
          <button className="mini-btn xs" type="button" onClick={() => actions.setClipTune(clip.id, { pitchSemis: 0, pitchCents: 0 })}>
            원음
          </button>
          <span className="man-hint">재생·WAV 저장에 그대로 반영</span>
        </div>
        <div className="slider-row">
          <span className="slider-label">포먼트</span>
          <input
            type="range"
            min={-6}
            max={6}
            step={0.5}
            value={clip.formant ?? 0}
            data-test="formant"
            title="Mira Formant — 음 높이(피치)는 그대로 두고 목소리 굵기(공명)만 바꿉니다"
            onChange={(e) => actions.setClipFormant(clip.id, Number(e.target.value))}
          />
          <span className="slider-value">
            {(clip.formant ?? 0) === 0 ? '원음' : `${(clip.formant ?? 0) > 0 ? '+' : ''}${(clip.formant ?? 0).toFixed(1)} st`}
          </span>
        </div>
        <div className="man-hint">포먼트 · 미세 음정(센트) · 트랜스포즈(반음)를 따로 조절합니다</div>
      </div>

      {/* --------------------------------------------------------- segments */}
      <div className="fx-group">
        <div className="fx-head">
          <span>
            구간 피치 <em>SECTION OFFSET</em>
          </span>
          <button className="mini-btn xs" type="button" onClick={() => actions.addPitchSegment(clip.id)}>
            + 현재 위치
          </button>
        </div>
        {segments.length === 0 && <p className="hint-text">재생 헤드를 클립 위에 두고 추가하면 그 구간만 ±100센트로 미세 조정할 수 있습니다.</p>}
        {segments.map((s) => (
          <div className="seg-row" key={s.id}>
            <span className="seg-time">
              {s.start.toFixed(2)}–{s.end.toFixed(2)}s
            </span>
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              value={s.cents}
              onChange={(e) => actions.setPitchSegmentCents(clip.id, s.id, Number(e.target.value))}
            />
            <span className="seg-val">
              {s.cents > 0 ? '+' : ''}
              {s.cents}¢
            </span>
            <button className="seg-del" type="button" onClick={() => actions.removePitchSegment(clip.id, s.id)} title="구간 삭제">
              ×
            </button>
          </div>
        ))}
      </div>

      {/* ------------------------------------------------------------ timing */}
      <div className="fx-group">
        <div className="fx-head">
          <span>
            박자 · 타이밍 <em>TIMING</em>
          </span>
          <span className="fx-note">시작 {clip.start.toFixed(2)}s</span>
        </div>
        <div className="slider-row">
          <span className="slider-label">오프셋</span>
          <input
            type="range"
            min={-250}
            max={250}
            step={5}
            value={nudge}
            data-test="nudge"
            onChange={(e) => actions.setClipTune(clip.id, { nudgeMs: Number(e.target.value) })}
          />
          <span className="slider-value">
            {nudge > 0 ? '+' : ''}
            {nudge} ms
          </span>
        </div>
        <div className="grid-row">
          <span className="slider-label">그리드</span>
          <Seg
            options={[
              { value: '1/4', label: '1/4' },
              { value: '1/8', label: '1/8' },
              { value: '1/16', label: '1/16' },
              { value: 'off', label: 'OFF' },
            ]}
            value={state.manual.grid as GridValue}
            onChange={(v) => actions.setManualGrid(v)}
          />
        </div>
        <div className="man-actions">
          <button className="mini-btn xs" type="button" onClick={() => actions.snapClipToGrid(clip.id)}>
            클립 스냅
          </button>
          <button className="mini-btn xs" type="button" onClick={() => actions.quantizeTrack(track.id)}>
            트랙 퀀타이즈
          </button>
          <span className="man-hint">{state.bpm}BPM · 1/8 = {(30 / state.bpm).toFixed(3)}s</span>
        </div>
        <div className="man-actions man-timing-row">
          <button
            className="mini-btn xs solid"
            type="button"
            data-test="timing-align"
            title="파형이 커지는 시작점(Transient)만 박자선에 맞추고 꼬리와 플로우는 유지합니다"
            onClick={() => actions.alignTiming(clip.id)}
          >
            ⚡ AI 박자 정렬
          </button>
          {clip.timingAlign && (
            <button className="mini-btn xs" type="button" data-test="timing-undo" onClick={() => actions.undoTimingAlign(clip.id)}>
              ↶ 박자 정렬 되돌리기
            </button>
          )}
          <span className="man-hint" data-test="timing-info">
            {clip.timingAlign
              ? `정렬 ${clip.timingAlign.snapped}/${clip.timingAlign.total}개 · ${clip.timingAlign.grid} @ ${clip.timingAlign.bpm}BPM · 꼬리 유지`
              : '시작점만 박자선에 스냅 · 꼬리 유지'}
          </span>
        </div>
        <div className="man-actions">
          <button className="mini-btn xs" type="button" data-test="timing-mark-add" onClick={() => actions.addTimingMark(clip.id)} title="재생 헤드 위치에 수동 타이밍 선 추가">
            ＋ 타이밍 선
          </button>
          <button
            className="mini-btn xs"
            type="button"
            data-test="timing-mark-undo"
            onClick={() => actions.undoLastTimingMark(clip.id)}
            title="마지막 타이밍 선 삭제"
          >
            ↶ 선 되돌리기
          </button>
          <span className="man-hint">타이밍 선 {(clip.timingMarks ?? []).length}개ㅂ{clip.timingMarks?.length ? ` · ${clip.timingMarks.map((m) => m.t.toFixed(2)).join(', ')}s` : ''}</span>
        </div>
        <div className="slider-row">
          <span className="slider-label">속도</span>
          <input
            type="range"
            min={0.85}
            max={1.15}
            step={0.01}
            value={speed}
            data-test="speed"
            onChange={(e) => actions.setClipTune(clip.id, { speed: Number(e.target.value) })}
          />
          <span className="slider-value">{Math.round(speed * 100)}%</span>
        </div>
        <div className="man-hint">
          타임 스트레치 {Math.round(speed * 100)}% · 피치 유지 · 길이 {clip.duration.toFixed(2)}s
        </div>
      </div>

      {/* --------------------------------------------------------------- key */}
      <div className="fx-group">
        <div className="fx-head">
          <span>
            키 · 스케일 <em>KEY</em>
          </span>
          <span className="fx-note">{m.pitch.on ? `보정 ${Math.round(m.pitch.strength)}%` : '보정 꺼짐'}</span>
        </div>
        <div className="key-row">
          <select
            className="key-select"
            value={m.pitch.key}
            data-test="key-root"
            onChange={(e) => actions.setPitch({ key: e.target.value, on: true })}
            aria-label="루트 음"
          >
            {NOTE_NAMES.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <Seg
            options={[
              { value: 'major', label: '장조' },
              { value: 'minor', label: '단조' },
              { value: 'pentatonic', label: '펜타' },
            ]}
            value={m.pitch.scale}
            onChange={(v) => actions.setPitch({ scale: v, on: true })}
          />
        </div>
        <div className="slider-row">
          <span className="slider-label">보정 강도</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={m.pitch.strength}
            onChange={(e) => actions.setPitch({ strength: Number(e.target.value), on: true })}
          />
          <span className="slider-value">{Math.round(m.pitch.strength)}%</span>
        </div>
        <div className="row-2">
          <button className="mini-btn" type="button" onClick={() => actions.matchKeys('vocal-to-mr')} title="MR의 조성을 검출해 보컬을 이동">
            MR 키에 보컬 맞추기
          </button>
          <button className="mini-btn" type="button" onClick={() => actions.matchKeys('mr-to-vocal')} title="보컬의 조성을 검출해 MR을 이동">
            보컬 키에 MR 맞추기
          </button>
        </div>
        <div className="key-info">
          <button className="link-btn" type="button" onClick={() => actions.analyzeManualKeys()}>
            키 검출
          </button>
          <span>{state.manual.note ?? '키 검출을 누르면 MR·보컬의 조성을 분석합니다.'}</span>
        </div>
        {(keys.mr || keys.vocal) && (
          <div className="key-badges">
            <span>MR {keys.mr ? `${keys.mr.key} ${SCALE_LABEL[keys.mr.scale]}` : '—'}</span>
            <span>보컬 {keys.vocal ? `${keys.vocal.key} ${SCALE_LABEL[keys.vocal.scale]}` : '—'}</span>
          </div>
        )}
        {track.kind === 'vocal' && (
          <>
            <div className="row-2">
              <button
                className="mini-btn"
                type="button"
                data-test="harmony-align-manual"
                title="화음을 박자선이 아니라 메인 보컬 파형에 교차상관으로 맞춥니다"
                onClick={() => actions.alignHarmonyToMain(track.id)}
              >
                🎯 화음을 메인 보컬 파형에 맞추기
              </button>
            </div>
            <div className="man-hint">
              화음 정렬 대상 · {clip.alignTo === 'main' ? '메인 보컬 파형' : '박자선(그리드)'}
              {clip.harmony ? ` · 화음 ${clip.harmony.interval} (평균 ${clip.harmony.meanShiftSemis.toFixed(1)}반음)` : ''}
            </div>
          </>
        )}
      </div>

      <ClipStatus clip={clip} />
    </section>
  );
}

function ClipStatus({ clip }: { clip: Clip }) {
  const state = useStudio();
  const [duration, setDuration] = useState<number | null>(null);
  useEffect(() => {
    const buf = engine.getBuffer(clip.bufferId);
    setDuration(buf ? buf.duration : null);
  }, [clip.bufferId]);
  const speed = clip.speed ?? 1;
  return (
    <div className="man-status">
      <span>
        <i>원본</i> {duration ? `${duration.toFixed(2)}s` : '—'}
      </span>
      <span>
        <i>타임라인</i> {clip.duration.toFixed(2)}s · ×{speed.toFixed(2)}
      </span>
      <span>
        <i>음정</i> {fmtDb((clip.pitchSemis ?? 0) * 100 + (clip.pitchCents ?? 0))}¢
      </span>
      <span>
        <i>구간</i> {(clip.pitchSegments ?? []).length}개
      </span>
      <span>
        <i>배치</i> {state.manual.grid === 'off' ? '자유' : state.manual.grid}
      </span>
      <span>
        <i>포먼트</i> {clip.formant ? `${clip.formant > 0 ? '+' : ''}${clip.formant}st` : '원음'}
      </span>
      {clip.timingAlign && (
        <span>
          <i>박자 정렬</i> {clip.timingAlign.snapped}개 스냅
        </span>
      )}
      {clip.harmony && (
        <span>
          <i>화음</i> {clip.alignTo === 'main' ? '메인 파형' : '박자선'} ·{' '}
          {clip.harmony.meanShiftSemis.toFixed(1)}st
        </span>
      )}
    </div>
  );
}
