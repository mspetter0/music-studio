import { useEffect, useMemo, useRef, useState } from 'react';
import { selectMistakes, useStudio } from '../store';
import { engine } from '../audio/engine';

/**
 * 실시간 실수 감지 HUD — MIRA 스타일 미리 알림.
 *  - 녹음·입력 모니터링 중: 파형 깨짐(클리핑) · 너무 작은 입력 레벨을 즉시 경고
 *  - 편집 중: 클립 버퍼의 파형 깨짐 + 같은 트랙의 겹친 오디오 이벤트를 배지로 표시
 */
export function MistakeHud() {
  const state = useStudio();
  const live = state.isRecording || state.meterOn || state.monitor;
  const [inDb, setInDb] = useState(-120);
  const [clip, setClip] = useState(false);
  const [lowSustained, setLowSustained] = useState(false);
  const lowSince = useRef<number | null>(null);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (!live) {
      setInDb(-120);
      setClip(false);
      setLowSustained(false);
      lowSince.current = null;
      return;
    }
    const id = window.setInterval(() => {
      const read = engine.getInputPeak();
      setInDb(read.db);
      setClip(read.clipped);
      const now = performance.now();
      // too low: below −42 dBFS for more than ~1.2 s while the input should be live
      if (read.db < -42 && read.peak > 0) {
        if (lowSince.current === null) lowSince.current = now;
        if (now - lowSince.current > 1200) setLowSustained(true);
      } else if (read.db >= -36) {
        lowSince.current = null;
        setLowSustained(false);
      } else if (lowSince.current === null) {
        lowSince.current = now;
      }
    }, 90);
    return () => window.clearInterval(id);
  }, [live]);

  const staticItems = useMemo(() => selectMistakes(state), [state]);
  const liveCount = (clip ? 1 : 0) + (lowSustained ? 1 : 0);
  const total = staticItems.length + liveCount;
  const worst: 'ok' | 'warn' | 'bad' = staticItems.some((m) => m.severity === 'bad') || clip ? 'bad' : total > 0 ? 'warn' : 'ok';

  return (
    <aside className={`hud ${open ? 'open' : 'closed'} ${worst}`} data-test="mistake-hud" aria-live="polite">
      <button className="hud-head" type="button" data-test="hud-toggle" onClick={() => setOpen((v) => !v)} title="실수 감지 HUD 접기/펼치기">
        <span className={`hud-dot ${worst}`} />
        <span className="hud-title">실수 감지 HUD</span>
        <span className={`hud-count ${total ? worst : ''}`} data-test="hud-count">
          {total ? `${total}건` : '이상 없음'}
        </span>
        <span className="hud-caret">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="hud-body">
          <div className={`hud-live ${live ? 'on' : ''}`} data-test="hud-live">
            <span className="hud-live-label">{state.isRecording ? '● 녹음 중' : live ? '입력 모니터링' : '대기'}</span>
            <span className={`hud-pill ${inDb > -3 ? 'hot' : ''}`} data-test="hud-input-db">
              {live && inDb > -119 ? `${inDb.toFixed(1)} dB` : '—'}
            </span>
            {live && (
              <>
                <span className={`hud-pill ${clip ? 'bad' : 'ok'}`} data-test="hud-live-clip">
                  {clip ? '파형 깨짐' : '클립 없음'}
                </span>
                {lowSustained && (
                  <span className="hud-pill warn" data-test="hud-live-low">
                    레벨 너무 작음
                  </span>
                )}
              </>
            )}
          </div>
          {clip && (
            <div className="hud-item bad" data-test="hud-alert-clip">
              <b>파형 깨짐 감지</b>
              <span>입력이 0dBFS를 넘었습니다 — 입력 게인을 낮추거나 [자동 게인]을 누르세요</span>
            </div>
          )}
          {lowSustained && (
            <div className="hud-item warn" data-test="hud-alert-low">
              <b>입력 레벨 너무 작음</b>
              <span>마이크에 조금 더 가까이 대거나 입력 게인을 올리세요</span>
            </div>
          )}
          {staticItems.map((m) => (
            <div className={`hud-item ${m.severity}`} key={m.id} data-test={`hud-item-${m.kind}`}>
              <b>{m.title}</b>
              <span>{m.detail}</span>
            </div>
          ))}
          {!total && !live && <div className="hud-ok">파형 깨짐 · 작은 레벨 · 겹친 이벤트가 없습니다.</div>}
          {!total && live && !clip && !lowSustained && <div className="hud-ok">지금 들어오는 소리 — 이상 없음.</div>}
        </div>
      )}
    </aside>
  );
}
