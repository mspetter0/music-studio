import { useEffect, useRef, useState } from 'react';
import { actions, useStudio } from '../store';
import { engine } from '../audio/engine';
import { KEY_OPTIONS } from '../audio/analysis';
import { API_MODE_LABEL } from '../audio/externalApi';
import { Knob, Meter, SectionTitle, Seg, Toggle, fmtDb } from './ui';

export function MasterPanel() {
  const state = useStudio();
  const m = state.master;
  const ai = state.ai;
  const vocal = state.tracks.some((t) => t.kind === 'vocal' && t.clips.length);
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (ai.result && !ai.running) {
      rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [ai.result, ai.running]);

  return (
    <section className="panel master" ref={rootRef}>
      <SectionTitle
        title="마스터링"
        en="MASTERING"
        right={
          <div className="ab-toggle">
            <button
              type="button"
              className={m.bypass ? 'on before' : ''}
              onClick={() => actions.setBypass(!m.bypass)}
              title="마스터링 전 원본 듣기"
            >
              BEFORE
            </button>
            <button
              type="button"
              className={!m.bypass ? 'on after' : ''}
              onClick={() => actions.setBypass(false)}
              title="마스터링 후"
            >
              AFTER
            </button>
          </div>
        }
      />

      <div className={`ab-note ${m.bypass ? 'before' : 'after'}`}>
        {m.bypass ? '원본(가공 전)으로 재생 중 — A/B 비교' : '마스터링 체인 적용 중'} · 재생 중 전환하면 같은 위치에서 다시 시작합니다
      </div>

      <div className="fx-group pitch">
        <div className="fx-head">
          <span>
            자동 음정 보정 <em>AUTO PITCH</em>
          </span>
          <Toggle on={m.pitch.on} onChange={(on) => actions.setPitch({ on })} small />
        </div>
        <div className="pitch-row">
          <label className="sel-wrap">
            <span>KEY</span>
            <select value={m.pitch.key} onChange={(e) => actions.setPitch({ key: e.target.value })}>
              {KEY_OPTIONS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          <Seg
            options={[
              { value: 'major', label: '장조' },
              { value: 'minor', label: '단조' },
              { value: 'pentatonic', label: '펜타' },
            ]}
            value={m.pitch.scale}
            onChange={(v) => actions.setPitch({ scale: v })}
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
            onChange={(e) => actions.setPitch({ strength: Number(e.target.value) })}
          />
          <span className="slider-value">{Math.round(m.pitch.strength)}%</span>
        </div>
        <div className="pitch-actions">
          <button className="mini-btn" onClick={() => void actions.analyzeVocal()} disabled={state.pitchInfo.status === 'running'} type="button">
            {state.pitchInfo.status === 'running' ? '분석 중…' : '보컬 음정 분석'}
          </button>
          <span className="pitch-info">
            {state.pitchInfo.status === 'done'
              ? `${state.pitchInfo.key} ${state.pitchInfo.scale === 'minor' ? '단조' : '장조'} · 평균 ${state.pitchInfo.cents.toFixed(0)} cents · 유성 ${Math.round(state.pitchInfo.voiced * 100)}%`
              : vocal
                ? '분석하면 조성과 음정 편차를 측정합니다'
                : '보컬 테이크가 없습니다'}
          </span>
        </div>
      </div>

      <button className={`ai-btn ${ai.running ? 'running' : ''}`} onClick={() => void actions.runAutoFix()} type="button">
        <span className="ai-spark">✦</span>
        <span className="ai-text">
          <b>{ai.running ? 'AI 분석 · 보정 중…' : 'AI 자동 수정 (원클릭)'}</b>
          <em>음정 + EQ·컴프·리버브 + 리미터 · {m.targetLufs.toFixed(1)} LUFS 타깃</em>
        </span>
      </button>
      {ai.running && (
        <div className="ai-progress">
          <div className="ai-bar">
            <div style={{ width: `${Math.round(ai.progress * 100)}%` }} />
          </div>
          <span>{ai.step}</span>
        </div>
      )}
      {ai.result && !ai.running && (
        <div className="ai-result">
          <div className="ai-result-head">
            <span className="ok-dot" /> 자동 보정 완료
            <button className="link-btn" onClick={() => actions.resetAiResult()} type="button">
              닫기
            </button>
          </div>
          <div className="ai-metrics">
            <div>
              <span>LUFS</span>
              <b>
                {ai.result.lufsBefore.toFixed(1)} → {ai.result.lufsAfter.toFixed(1)}
              </b>
            </div>
            <div>
              <span>PEAK</span>
              <b>
                {ai.result.peakBefore.toFixed(1)} → {ai.result.peakAfter.toFixed(1)}
              </b>
            </div>
            <div>
              <span>KEY</span>
              <b>
                {ai.result.key} {ai.result.scale === 'minor' ? 'm' : ''}
              </b>
            </div>
            <div>
              <span>GAIN</span>
              <b>{fmtDb(ai.result.gainDb)}dB</b>
            </div>
          </div>
          <ul className="ai-notes">
            {ai.result.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      <MasterMeters />

      <div className="fx-group premaster">
        <div className="fx-head">
          <span>프리마스터 체인</span>
          <span className="fx-note">EQ → 컴프 → 소프트 클립 → 리미터 → 이미저</span>
        </div>
        <div className="pm-chain">
          <span className="pm-node on">EQ</span>
          <span className="pm-node on">컴프</span>
          <span className={`pm-node ${m.softClip.on ? 'on' : ''}`}>소프트 클립</span>
          <span className={`pm-node ${m.limiterOn ? 'on' : ''}`}>리미터</span>
          <span className={`pm-node ${m.imager.on ? 'on' : ''}`}>이미저</span>
        </div>
        <div className="fx-head">
          <span>소프트 클리퍼 <em>CLIP</em></span>
          <Toggle on={m.softClip.on} onChange={(on) => actions.setMaster({ softClip: { ...m.softClip, on } })} small testId="softclip-toggle" />
        </div>
        <div className="knob-row">
          <Knob
            label="DRIVE"
            value={m.softClip.driveDb}
            min={0}
            max={12}
            step={0.5}
            defaultValue={3}
            onChange={(v) => actions.setMaster({ softClip: { ...m.softClip, driveDb: v } })}
            format={(v) => `+${v.toFixed(1)}dB`}
            color="#fb923c"
          />
          <div className="mini-stat wide">
            <span>역할</span>
            <b>리미터 앞단 포화</b>
            <span>천장</span>
            <b>0.97</b>
          </div>
        </div>
        <div className="fx-head">
          <span>스테레오 이미저 <em>IMAGER</em></span>
          <Toggle on={m.imager.on} onChange={(on) => actions.setMaster({ imager: { ...m.imager, on } })} small testId="imager-toggle" />
        </div>
        <div className="knob-row">
          <Knob
            label="WIDTH"
            value={m.imager.width}
            min={0.5}
            max={1.5}
            step={0.02}
            defaultValue={1}
            onChange={(v) => actions.setMaster({ imager: { ...m.imager, width: v } })}
            format={(v) => `×${v.toFixed(2)}`}
            color="#38bdf8"
          />
          <Knob
            label="BASS MONO"
            value={m.imager.bassMonoHz}
            min={0}
            max={200}
            step={5}
            defaultValue={110}
            onChange={(v) => actions.setMaster({ imager: { ...m.imager, bassMonoHz: v } })}
            format={(v) => (v < 20 ? 'OFF' : `${Math.round(v)}Hz`)}
            color="#38bdf8"
          />
        </div>
      </div>

      <div className="fx-group">
        <div className="fx-head">
          <span>마스터 EQ</span>
          <span className="fx-note">전체 믹스 톤 밸런스</span>
        </div>
        <div className="knob-row">
          <Knob
            label="LOW"
            value={m.eq.low}
            min={-10}
            max={10}
            step={0.1}
            defaultValue={0}
            onChange={(v) => actions.setMaster({ eq: { ...m.eq, low: v } })}
            format={(v) => `${fmtDb(v)}dB`}
            color="#a78bfa"
          />
          <Knob
            label="MID"
            value={m.eq.mid}
            min={-10}
            max={10}
            step={0.1}
            defaultValue={0}
            onChange={(v) => actions.setMaster({ eq: { ...m.eq, mid: v } })}
            format={(v) => `${fmtDb(v)}dB`}
            color="#a78bfa"
          />
          <Knob
            label="HIGH"
            value={m.eq.high}
            min={-10}
            max={10}
            step={0.1}
            defaultValue={0}
            onChange={(v) => actions.setMaster({ eq: { ...m.eq, high: v } })}
            format={(v) => `${fmtDb(v)}dB`}
            color="#a78bfa"
          />
        </div>
      </div>

      <div className="fx-group">
        <div className="fx-head">
          <span>마스터 컴프레서</span>
          <Toggle on={m.comp.on} onChange={(on) => actions.setMaster({ comp: { ...m.comp, on } })} small />
        </div>
        <div className="knob-row">
          <Knob
            label="THRESH"
            value={m.comp.threshold}
            min={-40}
            max={0}
            step={0.5}
            defaultValue={-18}
            onChange={(v) => actions.setMaster({ comp: { ...m.comp, threshold: v } })}
            format={(v) => `${v.toFixed(0)}dB`}
            color="#f59e0b"
          />
          <Knob
            label="RATIO"
            value={m.comp.ratio}
            min={1}
            max={10}
            step={0.1}
            defaultValue={2.5}
            onChange={(v) => actions.setMaster({ comp: { ...m.comp, ratio: v } })}
            format={(v) => `${v.toFixed(1)}:1`}
            color="#f59e0b"
          />
          <Knob
            label="GAIN"
            value={m.gainDb}
            min={-12}
            max={18}
            step={0.1}
            defaultValue={0}
            onChange={(v) => actions.setMaster({ gainDb: v })}
            format={(v) => `${fmtDb(v)}dB`}
            color="#34d399"
          />
        </div>
      </div>

      <div className="fx-group">
        <div className="fx-head">
          <span>리미터 · 목표 {m.targetLufs.toFixed(1)} LUFS</span>
          <Toggle on={m.limiterOn} onChange={(on) => actions.setMaster({ limiterOn: on })} small />
        </div>
        <div className="knob-row">
          <Knob
            label="CEILING"
            value={m.ceilingDb}
            min={-6}
            max={0}
            step={0.1}
            defaultValue={-1}
            onChange={(v) => actions.setMaster({ ceilingDb: v })}
            format={(v) => `${v.toFixed(1)}dB`}
            color="#f87171"
          />
          <Knob
            label="TARGET"
            value={m.targetLufs}
            min={-20}
            max={-4}
            step={0.5}
            defaultValue={-14}
            onChange={(v) => actions.setTargetLufs(v)}
            format={(v) => `${v.toFixed(1)}`}
            color="#22d3ee"
          />
          <div className="mini-stat wide">
            <span>현재 게인</span>
            <b>{fmtDb(m.gainDb)} dB</b>
            <span>타깃</span>
            <b>{m.targetLufs.toFixed(1)} LUFS</b>
          </div>
        </div>
        <div className="slider-row lufs-target-row">
          <span className="slider-label">목표 음압</span>
          <input
            type="range"
            min={-20}
            max={-4}
            step={0.5}
            value={m.targetLufs}
            data-test="target-lufs"
            aria-label="목표 음압 LUFS"
            onChange={(e) => actions.setTargetLufs(Number(e.target.value))}
          />
          <span className="slider-value" data-test="target-lufs-value">
            {m.targetLufs.toFixed(1)} LUFS
          </span>
        </div>
        <div className="lufs-ticks">
          <span>−20</span>
          <span>−16</span>
          <span>−12</span>
          <span>−8</span>
          <span>−4</span>
        </div>
      </div>

      <div className="ext-block">
        <div className="ext-head">
          <span className={`engine-chip ${state.api.mode}`}>{API_MODE_LABEL[state.api.mode]}</span>
          <button className="link-btn" onClick={() => actions.setApiOpen(true)} type="button">
            설정
          </button>
        </div>
        <p className="hint-text">
          {state.api.mode === 'builtin'
            ? '무료 내장 DSP로 모든 처리가 브라우저 안에서 실행됩니다. 실제 AI 키를 넣으면 외부 엔진으로 마스터링할 수 있습니다.'
            : '외부 엔진이 선택되어 있습니다. 아래 버튼으로 실제 API 마스터링을 실행할 수 있습니다.'}
        </p>
        <button
          className="mini-btn wide"
          onClick={() => void actions.runExternalMaster()}
          disabled={state.externalBusy || state.api.mode === 'builtin'}
          type="button"
        >
          {state.externalBusy ? '외부 엔진 처리 중…' : `${API_MODE_LABEL[state.api.mode]}로 마스터링`}
        </button>
      </div>
    </section>
  );
}

function MasterMeters() {
  const state = useStudio();
  const targetLufs = state.master.targetLufs;
  const [meters, setMeters] = useState({ peakDb: -60, rmsDb: -60, lufs: -70, truePeakDb: -120, shortTermLufs: -70, integratedLufs: -70, stereoWidth: 0, stereoCorr: 1 });
  const [hold, setHold] = useState(-60);
  const [tpHold, setTpHold] = useState(-120);
  const scopeRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let alive = true;
    let raf = 0;
    const draw = () => {
      if (!alive) return;
      const canvas = scopeRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (ctx && w > 0) {
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          if (canvas.width !== Math.floor(w * dpr)) {
            canvas.width = Math.floor(w * dpr);
            canvas.height = Math.floor(h * dpr);
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          ctx.fillStyle = 'rgba(6,10,14,0.9)';
          ctx.fillRect(0, 0, w, h);
          ctx.strokeStyle = 'rgba(148,163,184,0.18)';
          ctx.beginPath();
          ctx.moveTo(0, h / 2);
          ctx.lineTo(w, h / 2);
          ctx.stroke();
          const data = engine.getMasterScope();
          ctx.beginPath();
          ctx.strokeStyle = '#4fd1e8';
          ctx.lineWidth = 1.2;
          if (data) {
            for (let i = 0; i < data.length; i += 2) {
              const x = (i / data.length) * w;
              const y = h / 2 - data[i] * (h / 2 - 1);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
          }
          ctx.stroke();
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  useEffect(() => {
    const id = window.setInterval(() => {
      const m = engine.getMasterMeters();
      setMeters({
        peakDb: m.peakDb,
        rmsDb: m.rmsDb,
        lufs: m.lufs,
        truePeakDb: m.truePeakDb ?? -120,
        shortTermLufs: m.shortTermLufs ?? -70,
        integratedLufs: m.integratedLufs ?? -70,
        stereoWidth: m.stereoWidth ?? 0,
        stereoCorr: m.stereoCorr ?? 1,
      });
      setHold((h) => Math.max(m.peakDb, h - 0.5));
      setTpHold((h) => Math.max(m.truePeakDb ?? -120, h - 0.4));
    }, 60);
    return () => window.clearInterval(id);
  }, []);
  const peakNorm = Math.max(0, Math.min(1, (meters.peakDb + 60) / 60));
  const rmsNorm = Math.max(0, Math.min(1, (meters.rmsDb + 60) / 60));
  const lufsNorm = Math.max(0, Math.min(1, (meters.lufs + 40) / 36));
  const targetNorm = Math.max(0, Math.min(1, (targetLufs + 40) / 36));
  const tpNorm = Math.max(0, Math.min(1, (meters.truePeakDb + 24) / 24));
  const widthNorm = Math.max(0, Math.min(1, meters.stereoWidth / 1.2));
  return (
    <div className="master-meters">
      <div className="mm-head">
        <span>MASTER OUT · STEREO</span>
        <span className="mm-peak">{meters.peakDb > -59 ? `${meters.peakDb.toFixed(1)} dBFS` : '—'}</span>
      </div>
      <canvas ref={scopeRef} className="mm-scope" />
      <div className="mm-row">
        <span>PEAK</span>
        <Meter value={peakNorm} peak={Math.max(0, Math.min(1, (hold + 60) / 60))} height={7} />
      </div>
      <div className="mm-row">
        <span>RMS</span>
        <Meter value={rmsNorm} height={7} color="#38bdf8" />
      </div>
      <div className="mm-row">
        <span>LUFS</span>
        <div className="lufs-meter">
          <Meter value={lufsNorm} height={9} color="#a78bfa" warnAt={1.1} />
          <i className="lufs-target" style={{ left: `${targetNorm * 100}%` }} />
        </div>
        <b className="mm-lufs" data-test="mm-lufs">{meters.lufs > -69 ? meters.lufs.toFixed(1) : '—'}</b>
      </div>
      <div className="mm-row">
        <span>TRUE PK</span>
        <Meter value={tpNorm} peak={Math.max(0, Math.min(1, (tpHold + 24) / 24))} height={7} color="#f59e0b" />
        <b className={`mm-tp ${meters.truePeakDb > -1 ? 'hot' : ''}`} data-test="true-peak">{meters.truePeakDb > -119 ? `${meters.truePeakDb.toFixed(1)}` : '—'}</b>
      </div>
      <div className="mm-row">
        <span>STEREO</span>
        <Meter value={widthNorm} height={7} color="#22d3ee" />
        <b className="mm-width" data-test="stereo-width">W {meters.stereoWidth.toFixed(2)} · {meters.stereoCorr.toFixed(2)}</b>
      </div>
      <div className="mm-foot">
        <span>타깃 {targetLufs.toFixed(1)} LUFS</span>
        <span className={meters.lufs > targetLufs + 2 ? 'hot' : ''}>{meters.lufs > targetLufs - 0.8 && meters.lufs < targetLufs + 0.8 ? 'ON TARGET' : 'ADJUST GAIN'}</span>
      </div>
      <div className="mm-foot mm-foot2" data-test="mm-loudness">
        <span>단기 {meters.shortTermLufs > -69 ? meters.shortTermLufs.toFixed(1) : '—'} LUFS</span>
        <span>통합 {meters.integratedLufs > -69 ? meters.integratedLufs.toFixed(1) : '—'} LUFS</span>
        <span>TP {meters.truePeakDb > -119 ? `${meters.truePeakDb.toFixed(1)}dBTP` : '—'}</span>
      </div>
    </div>
  );
}
