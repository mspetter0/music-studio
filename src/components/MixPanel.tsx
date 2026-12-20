import { useEffect, useRef, useState } from 'react';
import { actions, useStudio } from '../store';
import { engine } from '../audio/engine';
import { Knob, Meter, SectionTitle, Toggle, Seg, fmtDb } from './ui';

export function MixPanel() {
  const state = useStudio();
  const selected = state.tracks.find((t) => t.id === state.selectedTrackId) ?? state.tracks[0];
  const [levels, setLevels] = useState<Record<string, number>>({});

  useEffect(() => {
    const id = window.setInterval(() => {
      const next: Record<string, number> = {};
      state.tracks.forEach((t) => (next[t.id] = engine.getTrackLevel(t.id)));
      setLevels(next);
    }, 110);
    return () => window.clearInterval(id);
  }, [state.tracks]);

  return (
    <section className="panel mix">
      <SectionTitle title="믹싱" en="MIXING" right={<span className="livebadge">LIVE</span>} />

      <div className="balance-block">
        <div className="balance-head">
          <span>MR</span>
          <span className="balance-title">보컬 / MR 밸런스</span>
          <span>보컬</span>
        </div>
        <input
          type="range"
          min={-1}
          max={1}
          step={0.02}
          value={state.mixBalance}
          onChange={(e) => actions.setMixBalance(Number(e.target.value))}
        />
        <div className="balance-scale">
          <span>MR {-Math.round((state.mixBalance * 100)) / 2}%</span>
          <span>{state.mixBalance === 0 ? 'BALANCED' : state.mixBalance > 0 ? 'VOCAL UP' : 'MR UP'}</span>
          <span>VOX +{Math.round((state.mixBalance * 100)) / 2}%</span>
        </div>
      </div>

      <div className="mix-viz">
        {state.tracks.map((t) => (
          <div className="viz-row" key={t.id}>
            <span className="viz-name" style={{ color: t.id === selected?.id ? t.color : undefined }}>
              {t.name}
            </span>
            <Meter value={levels[t.id] ?? 0} height={6} color={t.color} />
            <span className="viz-db">{Math.round((levels[t.id] ?? 0) * 60 - 60)}</span>
          </div>
        ))}
        {state.tracks.length === 0 && <div className="empty-note">트랙이 없습니다.</div>}
      </div>

      {selected && (
        <>
          <div className="track-tabs">
            {state.tracks.map((t) => (
              <button
                key={t.id}
                type="button"
                className={t.id === selected.id ? 'on' : ''}
                style={{ borderColor: t.id === selected.id ? t.color : undefined }}
                onClick={() => actions.selectTrack(t.id)}
              >
                {t.name}
              </button>
            ))}
          </div>

          <div className="fx-group">
            <div className="fx-head">
              <span>노이즈 제거</span>
              <Toggle
                on={selected.fx.gate.on}
                onChange={(on) => actions.setTrackFx(selected.id, { gate: { ...selected.fx.gate, on } })}
                small
                label="게이트"
              />
            </div>
            <div className="knob-row">
              <Knob
                label="하이패스"
                value={selected.fx.highpass}
                min={20}
                max={400}
                step={1}
                defaultValue={selected.kind === 'vocal' ? 90 : 28}
                onChange={(v) => actions.setTrackFx(selected.id, { highpass: v })}
                format={(v) => `${Math.round(v)}Hz`}
                color="#38bdf8"
              />
              <Knob
                label="게이트 문턱"
                value={selected.fx.gate.threshold}
                min={-70}
                max={-10}
                step={1}
                defaultValue={-50}
                onChange={(v) => actions.setTrackFx(selected.id, { gate: { ...selected.fx.gate, threshold: v } })}
                format={(v) => `${Math.round(v)}dB`}
                color="#38bdf8"
              />
            </div>
          </div>

          <div className="fx-group">
            <div className="fx-head">
              <span>EQ · 3밴드</span>
              <span className="fx-note">로우셸프 200Hz · 피크 1.8kHz · 하이셸프 7kHz</span>
            </div>
            <div className="eq-wrap">
              <EqCurve low={selected.fx.eq.low} mid={selected.fx.eq.mid} high={selected.fx.eq.high} color={selected.color} />
              <div className="knob-row tight">
                <Knob
                  label="LOW"
                  value={selected.fx.eq.low}
                  min={-12}
                  max={12}
                  step={0.1}
                  defaultValue={0}
                  onChange={(v) => actions.setTrackFx(selected.id, { eq: { ...selected.fx.eq, low: v } })}
                  format={(v) => `${fmtDb(v)}dB`}
                  color="#818cf8"
                />
                <Knob
                  label="MID"
                  value={selected.fx.eq.mid}
                  min={-12}
                  max={12}
                  step={0.1}
                  defaultValue={0}
                  onChange={(v) => actions.setTrackFx(selected.id, { eq: { ...selected.fx.eq, mid: v } })}
                  format={(v) => `${fmtDb(v)}dB`}
                  color="#818cf8"
                />
                <Knob
                  label="HIGH"
                  value={selected.fx.eq.high}
                  min={-12}
                  max={12}
                  step={0.1}
                  defaultValue={0}
                  onChange={(v) => actions.setTrackFx(selected.id, { eq: { ...selected.fx.eq, high: v } })}
                  format={(v) => `${fmtDb(v)}dB`}
                  color="#818cf8"
                />
              </div>
            </div>
          </div>

          <div className="fx-group">
            <div className="fx-head">
              <span>컴프레서</span>
              <Toggle
                on={selected.fx.comp.on}
                onChange={(on) => actions.setTrackFx(selected.id, { comp: { ...selected.fx.comp, on } })}
                small
              />
            </div>
            <div className="comp-type-row">
              <span className="slider-label">타입</span>
              <Seg
                options={[
                  { value: 'opto', label: 'OPTO 부드러움' },
                  { value: 'fet', label: 'FET 펀치' },
                ]}
                value={selected.fx.comp.type ?? 'opto'}
                onChange={(v) => actions.setTrackFx(selected.id, { comp: { ...selected.fx.comp, type: v as 'opto' | 'fet' } })}
              />
            </div>
            <div className="hint-text comp-type-hint">
              {(selected.fx.comp.type ?? 'opto') === 'fet'
                ? 'FET · 빠른 어택 2ms · 짧은 릴리즈 · 약한 포화감 — 랩·센 보컬의 단어 어택'
                : 'OPTO · 느린 어택 20ms · 긴 릴리즈 · 소프트 니 — 부드러운 보컬 글루'}
            </div>
            <div className="knob-row">
              <Knob
                label="THRESH"
                value={selected.fx.comp.threshold}
                min={-60}
                max={0}
                step={1}
                defaultValue={-24}
                onChange={(v) => actions.setTrackFx(selected.id, { comp: { ...selected.fx.comp, threshold: v } })}
                format={(v) => `${Math.round(v)}dB`}
                color="#f59e0b"
              />
              <Knob
                label="RATIO"
                value={selected.fx.comp.ratio}
                min={1}
                max={12}
                step={0.1}
                defaultValue={3}
                onChange={(v) => actions.setTrackFx(selected.id, { comp: { ...selected.fx.comp, ratio: v } })}
                format={(v) => `${v.toFixed(1)}:1`}
                color="#f59e0b"
              />
              <Knob
                label="MAKEUP"
                value={selected.fx.comp.makeup}
                min={0}
                max={12}
                step={0.1}
                defaultValue={4}
                onChange={(v) => actions.setTrackFx(selected.id, { comp: { ...selected.fx.comp, makeup: v } })}
                format={(v) => `${fmtDb(v)}dB`}
                color="#f59e0b"
              />
            </div>
          </div>

          <div className="fx-group">
            <div className="fx-head">
              <span>
                8밴드 다이내믹 EQ <em>EQ8</em>
              </span>
              <span className="fx-right-inline">
                <button className="mini-btn xs" type="button" data-test="eq8-auto" title="스펙트럼에서 공진 피크를 찾아 자동 감쇠" onClick={() => actions.autoEq8(selected.id)}>
                  공진 자동 검출
                </button>
                <Toggle on={selected.fx.eq8.on} small onChange={(on) => actions.setTrackFx(selected.id, { eq8: { ...selected.fx.eq8, on } })} testId="eq8-toggle" />
              </span>
            </div>
            <div className="eq8-bars" data-test="eq8-bars">
              {(selected.fx.eq8.bands.length ? selected.fx.eq8.bands : []).map((b, i) => (
                <div className={`eq8-band ${b.on ? 'on' : ''}`} key={i} title={`${Math.round(b.freq)}Hz · Q ${b.q} · ${fmtDb(b.gainDb)}dB · 다이내믹 ${b.dynRangeDb}dB (문턱 ${b.dynThresholdDb}dB)`}>
                  <span className="eq8-gain">{b.gainDb === 0 ? '0' : b.gainDb.toFixed(0)}</span>
                  <div className="eq8-slot">
                    <div
                      className={`eq8-bar ${b.gainDb < 0 ? 'cut' : b.gainDb > 0 ? 'boost' : ''}`}
                      style={{ height: `${Math.min(100, Math.abs(b.gainDb) * 10 + b.dynRangeDb * 3)}%` }}
                    />
                  </div>
                  <span className="eq8-freq">{b.freq >= 1000 ? `${(b.freq / 1000).toFixed(1)}k` : Math.round(b.freq)}</span>
                </div>
              ))}
              {selected.fx.eq8.bands.length === 0 && <span className="hint-text">‘공진 자동 검출’을 누르면 8개 밴드를 채웁니다.</span>}
            </div>
            <div className="hint-text">AI 어시스턴트의 ‘8밴드 다이내믹 EQ’ 단계로도 설정됩니다 · 거슬리는 공진만 소리가 클 때 더 누릅니다.</div>
          </div>

          <div className="fx-group">
            <div className="fx-head">
              <span>
                디에서 <em>DE-ESSER</em>
              </span>
              <Toggle on={selected.fx.deEsser.on} small onChange={(on) => actions.setDeEsser(selected.id, { on })} testId="deesser-toggle" />
            </div>
            <div className="knob-row">
              <Knob
                label="FREQ"
                value={selected.fx.deEsser.freq}
                min={4000}
                max={10000}
                step={100}
                defaultValue={6000}
                onChange={(v) => actions.setDeEsser(selected.id, { freq: v })}
                format={(v) => `${(v / 1000).toFixed(1)}k`}
                color="#f472b6"
              />
              <Knob
                label="THRESH"
                value={selected.fx.deEsser.threshold}
                min={-50}
                max={-10}
                step={1}
                defaultValue={-30}
                onChange={(v) => actions.setDeEsser(selected.id, { threshold: v })}
                format={(v) => `${Math.round(v)}dB`}
                color="#f472b6"
              />
              <Knob
                label="AMOUNT"
                value={selected.fx.deEsser.amount}
                min={0}
                max={12}
                step={0.5}
                defaultValue={4}
                onChange={(v) => actions.setDeEsser(selected.id, { amount: v })}
                format={(v) => `-${v.toFixed(1)}dB`}
                color="#f472b6"
              />
            </div>
          </div>

          <div className="fx-group">
            <div className="fx-head">
              <span>
                보컬 라이딩 <em>VOCAL RIDING</em>
              </span>
              <Toggle
                on={selected.fx.rider.on}
                small
                onChange={(on) => actions.applyRider(selected.id, { on })}
                testId="rider-toggle"
              />
            </div>
            <div className="knob-row">
              <Knob
                label="강도"
                value={selected.fx.rider.strength}
                min={0}
                max={1}
                step={0.05}
                defaultValue={0.6}
                onChange={(v) => actions.applyRider(selected.id, { on: true, strength: v })}
                format={(v) => `${Math.round(v * 100)}%`}
                color="#34d399"
              />
              <Knob
                label="최대 보정"
                value={selected.fx.rider.rangeDb}
                min={1}
                max={12}
                step={0.5}
                defaultValue={8}
                onChange={(v) => actions.applyRider(selected.id, { on: true, rangeDb: v })}
                format={(v) => `±${v.toFixed(1)}dB`}
                color="#34d399"
              />
              <div className="mini-stat wide">
                <span>곡선</span>
                <b>{selected.fx.rider.curve.length ? `${selected.fx.rider.curve.length}칸` : '미계산'}</b>
                <span>목표</span>
                <b>{selected.fx.rider.targetDb.toFixed(1)}dB</b>
              </div>
            </div>
            <div className="hint-text">구간별 자동 볼륨 레벨링 — 조용한 소절은 올리고 튀는 소절은 내려 평평하게 맞춥니다 (10ms 곡선).</div>
          </div>

          <div className="fx-group">
            <div className="fx-head">
              <span>
                커스텀 슬롯 <em>IR · TONE</em>
              </span>
              <Toggle on={selected.fx.custom.on} small onChange={(on) => actions.setCustomSlot(selected.id, { on })} testId="custom-toggle" />
            </div>
            <div className="custom-slot-row">
              <label className="mini-btn xs">
                IR 불러오기
                <input
                  type="file"
                  accept="audio/*"
                  hidden
                  data-test="custom-ir-input"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void actions.loadCustomIr(selected.id, f);
                  }}
                />
              </label>
              <span className="custom-name">{selected.fx.custom.name || (selected.fx.custom.irBufferId ? 'IR' : 'IR 없음 — 외부 필터/VST3 프리셋 확장 슬롯')}</span>
            </div>
            <div className="knob-row">
              <Knob
                label="MIX"
                value={selected.fx.custom.mix}
                min={0}
                max={1}
                step={0.05}
                defaultValue={0.5}
                onChange={(v) => actions.setCustomSlot(selected.id, { mix: v })}
                format={(v) => `${Math.round(v * 100)}%`}
                color="#a78bfa"
              />
              <Knob
                label="TONE LOW"
                value={selected.fx.custom.tone.low}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                onChange={(v) => actions.setCustomSlot(selected.id, { tone: { ...selected.fx.custom.tone, low: v } })}
                format={(v) => `${fmtDb(v)}dB`}
                color="#a78bfa"
              />
              <Knob
                label="TONE HIGH"
                value={selected.fx.custom.tone.high}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                onChange={(v) => actions.setCustomSlot(selected.id, { tone: { ...selected.fx.custom.tone, high: v } })}
                format={(v) => `${fmtDb(v)}dB`}
                color="#a78bfa"
              />
            </div>
            <div className="hint-text">사용자 IR(WAV)과 톤 셰이핑을 병렬 슬롯으로 겁니다 — 외부 필터·VST3 스타일 프리셋 확장 자리.</div>
          </div>

          <div className="fx-group">
            <div className="fx-head">
              <span>공간계 · 리버브 / 딜레이</span>
            </div>
            <div className="knob-row">
              <Knob
                label="REVERB"
                value={selected.fx.reverb}
                min={0}
                max={0.7}
                step={0.01}
                defaultValue={0.16}
                onChange={(v) => actions.setTrackFx(selected.id, { reverb: v })}
                format={(v) => `${Math.round(v * 100)}%`}
                color="#22d3ee"
              />
              <Knob
                label="DELAY"
                value={selected.fx.delay}
                min={0}
                max={0.6}
                step={0.01}
                defaultValue={0.08}
                onChange={(v) => actions.setTrackFx(selected.id, { delay: v })}
                format={(v) => `${Math.round(v * 100)}%`}
                color="#22d3ee"
              />
              <div className="mini-stat">
                <span>볼륨</span>
                <b>{Math.round(selected.volume * 100)}</b>
                <span>팬</span>
                <b>{selected.pan === 0 ? 'C' : selected.pan < 0 ? `L${Math.round(-selected.pan * 100)}` : `R${Math.round(selected.pan * 100)}`}</b>
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function EqCurve({ low, mid, high, color }: { low: number; mid: number; high: number; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const w = c.clientWidth || 320;
    const h = 64;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.floor(w * dpr);
    c.height = Math.floor(h * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(8,12,17,0.85)';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(148,163,184,0.12)';
    for (let i = 1; i < 4; i++) {
      const x = (w * i) / 4;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const curve = (f: number) => {
      const l = low / (1 + Math.pow(f / 200, 2));
      const bell = Math.exp(-Math.pow(Math.log2(f / 1800) / 0.85, 2) / 2);
      const m = mid * bell;
      const ratio = Math.pow(f / 7000, 2);
      const hi = high * (ratio / (1 + ratio));
      return l + m + hi;
    };
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const f = 20 * Math.pow(1000, x / w);
      const db = curve(f);
      const y = h / 2 - (db / 15) * (h / 2 - 4);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = `${color}22`;
    ctx.fill();
    ctx.fillStyle = 'rgba(148,163,184,0.55)';
    ctx.font = '8px ui-monospace, monospace';
    ctx.fillText('20', 3, h - 3);
    ctx.fillText('1k', w / 2 - 6, h - 3);
    ctx.fillText('20k', w - 20, h - 3);
  }, [low, mid, high, color]);
  return <canvas ref={ref} className="eq-curve" style={{ width: '100%', height: 64 }} />;
}
