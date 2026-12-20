import { useMemo, useState } from 'react';
import { actions, useStudio } from '../store';
import { ASSISTANT_STYLES, ROLE_LABELS, chainSummary } from '../audio/assistant';
import { HARMONY_INTERVALS } from '../audio/dsp';
import { SectionTitle, Seg, Toggle, fmtDb } from './ui';
import type { AssistantStyle, HarmonyInterval, TrackRole } from '../types';

const ROLE_OPTIONS: { value: TrackRole; label: string }[] = [
  { value: 'main', label: '메인 보컬' },
  { value: 'backing', label: '백킹·코러스' },
  { value: 'harmony', label: '화음' },
  { value: 'rap', label: '랩' },
];

/**
 * Column 3 · AI 어시스턴트 tab.
 * 1) 트랙 역할 + 스타일 선택 → 2) 미리보기(어떤 값을 얼마나 바꾸는지, 이유까지) → 3) 확인 후 일괄 적용
 * → 4) 체인/작업 내역에서 단계별 ON/OFF · 수치 수정.
 * Below: 인공 화음(3도·5도·옥타브) + 스테레오 더블러 + 백킹 그룹 체인.
 */
export function AssistantPanel() {
  const state = useStudio();
  const a = state.assistant;
  const draft = a.draft;
  const vocalTracks = state.tracks.filter((t) => t.kind === 'vocal' && t.clips.length);
  const track = (a.trackId ? state.tracks.find((t) => t.id === a.trackId) : undefined) ?? vocalTracks[0] ?? state.tracks.find((t) => t.clips.length);
  const [formantAuto, setFormantAuto] = useState(true);
  const [interval, setInterval_] = useState<HarmonyInterval>('third-above');
  const history = a.history;
  const group = state.groupFx;
  const harmonyInfo = state.harmony;
  const harmonyCount = useMemo(
    () => state.tracks.reduce((n, t) => n + t.clips.filter((c) => c.harmony).length, 0),
    [state.tracks],
  );

  return (
    <section className="panel assistant" data-test="assistant-panel">
      <SectionTitle
        title="AI 어시스턴트"
        en="MIRA · CHAIN"
        right={<span className="livebadge">{a.appliedCount ? `적용 ${a.appliedCount}회` : '미리보기'}</span>}
      />

      <div className="as-block">
        <div className="as-label">대상 트랙</div>
        <div className="as-chips" role="group" aria-label="대상 트랙">
          {state.tracks.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`as-chip ${track?.id === t.id ? 'on' : ''} ${t.clips.length ? '' : 'empty'}`}
              style={{ borderColor: track?.id === t.id ? t.color : undefined }}
              disabled={!t.clips.length}
              data-test="assistant-track-chip"
              onClick={() => actions.setAssistantTrack(t.id)}
            >
              {t.name}
              {t.role ? <em>{ROLE_LABELS[t.role]}</em> : null}
            </button>
          ))}
          {vocalTracks.length === 0 && <span className="hint-text">보컬 테이크가 없습니다. 먼저 녹음하거나 가상 마이크로 테이크를 만들어 주세요.</span>}
        </div>
      </div>

      <div className="as-block">
        <div className="as-label">트랙 역할</div>
        <Seg options={ROLE_OPTIONS} value={a.role} onChange={(v) => actions.setAssistantRole(v)} />
        <p className="hint-text">역할에 따라 컴프 타입(OPTO/FET)·공간감·그룹 체인 적용이 달라집니다.</p>
      </div>

      <div className="as-block">
        <div className="as-label">스타일</div>
        <div className="as-styles" role="group" aria-label="스타일 선택">
          {ASSISTANT_STYLES.map((s) => (
            <button
              key={s.value}
              type="button"
              className={`as-style ${a.style === s.value ? 'on' : ''}`}
              data-test={`assistant-style-${s.value}`}
              title={s.hint}
              onClick={() => actions.setAssistantStyle(s.value as AssistantStyle)}
            >
              <b>{s.label}</b>
              <em>{s.en}</em>
            </button>
          ))}
        </div>
      </div>

      {track && (
        <div className="as-current-chain" data-test="assistant-current-chain">
          <span>현재 체인 · {track.name}</span>
          <b>{chainSummary(track.fx)}</b>
        </div>
      )}

      <button
        className="as-preview-btn"
        type="button"
        data-test="assistant-preview"
        disabled={a.busy || !track}
        onClick={() => void actions.buildAssistantDraft()}
      >
        <span>🤖</span>
        <span>
          <b>{a.busy ? '분석 중…' : 'AI 어시스턴트 미리보기'}</b>
          <em>바뀌는 값을 먼저 보여 주고, 확인해야 적용합니다</em>
        </span>
      </button>
      {a.busy && (
        <div className="as-progress" data-test="assistant-progress">
          <span className="gp-dot" /> {a.step}
        </div>
      )}
      {a.lastMessage && !a.busy && (
        <div className="as-message" data-test="assistant-message">
          {a.lastMessage}
        </div>
      )}

      {draft && !a.busy && (
        <div className="as-draft" data-test="assistant-draft">
          <div className="as-draft-head">
            <b>실행 전 미리보기</b>
            <span>
              {draft.trackName} · {ROLE_LABELS[draft.role]} · {ASSISTANT_STYLES.find((s) => s.value === draft.style)?.label}
            </span>
          </div>
          <ul className="as-summary">
            {draft.summary.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          {draft.alreadyCompressed && (
            <div className="as-smart" data-test="assistant-compressed">
              ⚠ 이미 압축된 녹음({draft.compressedHint}) — 두 번 누르지 않도록 컴프레서를 약하게 잡았습니다
            </div>
          )}
          <div className="as-steps">
            {draft.steps.map((s) => (
              <div className={`as-step ${s.enabled ? '' : 'off'}`} key={s.id} data-test={`assistant-step-${s.id}`}>
                <button
                  type="button"
                  className={`as-step-toggle ${s.enabled ? 'on' : ''}`}
                  data-test={`assistant-step-toggle-${s.id}`}
                  title="이 단계 적용 여부"
                  onClick={() => actions.toggleDraftStep(s.id)}
                >
                  {s.enabled ? '✓' : '○'}
                </button>
                <div className="as-step-body">
                  <div className="as-step-label">{s.label}</div>
                  <div className="as-step-diff">
                    <span className="before">지금 · {s.before}</span>
                    <span className="arrow">→</span>
                    <span className="after">제안 · {s.after}</span>
                  </div>
                  <div className="as-step-reason">{s.reason}</div>
                </div>
              </div>
            ))}
          </div>
          <div className="as-draft-actions">
            <button className="mini-btn solid" type="button" data-test="assistant-apply" onClick={() => actions.applyAssistantDraft()}>
              ✓ 확인 후 일괄 적용
            </button>
            <button className="mini-btn" type="button" data-test="assistant-discard" onClick={() => actions.discardAssistantDraft()}>
              취소
            </button>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------- chain history */}
      <div className="as-block as-history" data-test="assistant-history">
        <div className="fx-head">
          <span>
            플러그인 체인 · 작업 내역 <em>CHAIN</em>
          </span>
          <span className="fx-note">{history.filter((h) => h.active).length}/{history.length} ON</span>
        </div>
        {history.length === 0 && (
          <p className="hint-text">확인 후 적용하면 어떤 체인이 걸렸는지 여기에 남습니다. 각 단계는 따로 끄거나 숫자를 바꿀 수 있습니다.</p>
        )}
        {history.map((h) => (
          <div className={`as-hist ${h.active ? '' : 'off'}`} key={h.id} data-test="assistant-history-row">
            <div className="as-hist-top">
              <Toggle
                on={h.active}
                small
                onChange={() => actions.toggleAssistantHistory(h.id)}
                testId={`history-toggle-${h.id}`}
              />
              <div className="as-hist-title">
                <b>{h.label}</b>
                <em>
                  {h.trackName} · {ASSISTANT_STYLES.find((s) => s.value === h.style)?.label ?? h.style}
                </em>
              </div>
            </div>
            {h.editable.length > 0 && (
              <div className="as-hist-controls">
                {h.editable.map((e) => (
                  <label className="as-ctl" key={e.key}>
                    <span>{e.label}</span>
                    <input
                      type="range"
                      min={e.min}
                      max={e.max}
                      step={e.step}
                      value={h.values[e.key] ?? e.value}
                      data-test={`history-input-${h.plugin}-${e.key}`}
                      onChange={(ev) => actions.editAssistantHistoryValue(h.id, e.key, Number(ev.target.value))}
                    />
                    <b>
                      {e.unit === 'dB' || e.unit === 'LUFS'
                        ? `${fmtDb(h.values[e.key] ?? e.value)}${e.unit}`
                        : e.unit === '%'
                          ? `${Math.round((h.values[e.key] ?? e.value) * 100)}%`
                          : e.unit === '×'
                            ? `×${(h.values[e.key] ?? e.value).toFixed(2)}`
                            : `${(h.values[e.key] ?? e.value).toFixed(1)}${e.unit}`}
                    </b>
                  </label>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* ---------------------------------------------------- harmony · doubler */}
      <div className="as-block as-harmony" data-test="harmony-panel">
        <div className="fx-head">
          <span>
            인공 화음 <em>AI HARMONY</em>
          </span>
          <span className="fx-note">화음 {harmonyCount}개</span>
        </div>
        <p className="hint-text">
          메인 보컬을 복사해 MR 코드(스케일)에 맞게 음높이만 옮깁니다. 새 목소리·가사는 만들지 않고, 화음은 박자선이 아니라 메인 보컬 파형에 맞춥니다.
        </p>
        <div className="as-harmony-grid" role="group" aria-label="화음 간격">
          {HARMONY_INTERVALS.map((h) => (
            <button
              key={h.value}
              type="button"
              className={`as-hbtn ${interval === h.value ? 'on' : ''}`}
              data-test={`harmony-option-${h.value}`}
              onClick={() => setInterval_(h.value)}
            >
              {h.label}
            </button>
          ))}
        </div>
        <label className="check-line tiny">
          <input type="checkbox" checked={formantAuto} data-test="harmony-formant-auto" onChange={(e) => setFormantAuto(e.target.checked)} />
          포먼트 보정 자동 (높은 화음은 목소리 굵기를 살짝 낮춰 메인과 구분)
        </label>
        <div className="row-2">
          <button className="mini-btn solid" type="button" data-test="harmony-generate" onClick={() => actions.generateHarmony(interval, formantAuto)}>
            🎼 인공 화음 생성
          </button>
          <button className="mini-btn" type="button" data-test="stereo-doubler" onClick={() => actions.applyStereoDoubler()}>
            🔊 스테레오 더블러
          </button>
        </div>
        <div className="row-2">
          <button className="mini-btn" type="button" data-test="harmony-align" onClick={() => actions.alignHarmonyToMain()}>
            🎯 메인 보컬 파형에 맞추기
          </button>
          <span className="as-mini-note">화음 1개면 좌우로 나눠 넓은 스테레오</span>
        </div>
        {harmonyInfo && (
          <div className="as-harmony-info" data-test="harmony-info">
            마지막 화음 · {harmonyInfo.label} · 평균 {harmonyInfo.meanShiftSemis.toFixed(1)}반음 이동 · 포먼트 {harmonyInfo.formantSemis >= 0 ? '+' : ''}
            {harmonyInfo.formantSemis}st
          </div>
        )}
      </div>

      {/* ---------------------------------------------------- backing group chain */}
      <div className="as-block as-group" data-test="group-chain">
        <div className="fx-head">
          <span>
            백킹 보컬 그룹 체인 <em>GROUP</em>
          </span>
          <Toggle on={group.on} small onChange={(on) => actions.setGroupFx({ on })} testId="group-toggle" />
        </div>
        <p className="hint-text">화음·더블링·코러스(백킹 역할)가 그룹 버스 하나를 거칩니다. 그룹만 솔로하면 리버브 없이 깨끗하게 확인됩니다.</p>
        <div className="as-ctl-grid">
          <label className="as-ctl">
            <span>저역</span>
            <input type="range" min={-10} max={10} step={0.5} value={group.eq.low} data-test="group-eq-low" onChange={(e) => actions.setGroupFx({ eq: { ...group.eq, low: Number(e.target.value) } })} />
            <b>{fmtDb(group.eq.low)}dB</b>
          </label>
          <label className="as-ctl">
            <span>고역</span>
            <input type="range" min={-10} max={10} step={0.5} value={group.eq.high} data-test="group-eq-high" onChange={(e) => actions.setGroupFx({ eq: { ...group.eq, high: Number(e.target.value) } })} />
            <b>{fmtDb(group.eq.high)}dB</b>
          </label>
          <label className="as-ctl">
            <span>컴프 문턱</span>
            <input type="range" min={-40} max={0} step={0.5} value={group.comp.threshold} data-test="group-comp-threshold" onChange={(e) => actions.setGroupFx({ comp: { ...group.comp, threshold: Number(e.target.value) } })} />
            <b>{group.comp.threshold.toFixed(0)}dB</b>
          </label>
          <label className="as-ctl">
            <span>컴프 비율</span>
            <input type="range" min={1} max={8} step={0.1} value={group.comp.ratio} data-test="group-comp-ratio" onChange={(e) => actions.setGroupFx({ comp: { ...group.comp, ratio: Number(e.target.value) } })} />
            <b>{group.comp.ratio.toFixed(1)}:1</b>
          </label>
        </div>
      </div>
    </section>
  );
}
