import { useEffect, useRef, useState } from 'react';
import { actions, useStudio } from '../store';
import { engine } from '../audio/engine';
import { Knob, Meter, SectionTitle, Toggle, fmtDb } from './ui';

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
