import { useCallback, useRef, useState, type ReactNode } from 'react';

export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const fmtDb = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
export const pct = (v: number) => `${Math.round(v * 100)}%`;

interface KnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  size?: number;
  color?: string;
  defaultValue?: number;
  title?: string;
}

export function Knob({
  label,
  value,
  min,
  max,
  step = 0.1,
  onChange,
  format,
  size = 38,
  color = '#22d3ee',
  defaultValue,
  title,
}: KnobProps) {
  const drag = useRef<{ y: number; v: number } | null>(null);
  const [active, setActive] = useState(false);
  const norm = clamp((value - min) / (max - min || 1), 0, 1);
  const angle = -135 + norm * 270;
  const radius = size / 2 - 4;
  const cx = size / 2;
  const cy = size / 2;
  const start = polar(cx, cy, radius, -135);
  const end = polar(cx, cy, radius, angle);
  const bigArc = angle - -135 > 180 ? 1 : 0;

  const handleDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, v: value };
    setActive(true);
  };
  const handleMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag.current) return;
    const dy = drag.current.y - e.clientY;
    const next = clamp(drag.current.v + (dy * (max - min)) / 140, min, max);
    const snapped = Math.round(next / step) * step;
    onChange(Number(snapped.toFixed(4)));
  };
  const handleUp = () => {
    drag.current = null;
    setActive(false);
  };

  return (
    <div className={`knob ${active ? 'is-active' : ''}`} title={title ?? `${label} · 더블클릭 초기화`}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={handleUp}
        onPointerCancel={handleUp}
        onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
        className="knob-svg"
      >
        <circle cx={cx} cy={cy} r={radius} className="knob-track" />
        <path
          d={`M ${start.x} ${start.y} A ${radius} ${radius} 0 ${bigArc} 1 ${end.x} ${end.y}`}
          stroke={color}
          strokeWidth={2.4}
          fill="none"
          strokeLinecap="round"
        />
        <line
          x1={cx}
          y1={cy}
          x2={polar(cx, cy, radius - 5, angle).x}
          y2={polar(cx, cy, radius - 5, angle).y}
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
        />
      </svg>
      <div className="knob-label">{label}</div>
      <div className="knob-value">{format ? format(value) : value.toFixed(1)}</div>
    </div>
  );
}

function polar(cx: number, cy: number, r: number, deg: number) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

export function Meter({
  value,
  peak,
  vertical = false,
  height = 6,
  color = '#34d399',
  warnAt = 0.86,
}: {
  value: number;
  peak?: number;
  vertical?: boolean;
  height?: number;
  color?: string;
  warnAt?: number;
}) {
  const v = clamp(value, 0, 1);
  const hot = v > warnAt;
  const style = vertical
    ? { height: '100%', width: height }
    : { width: '100%', height };
  return (
    <div className={`meter ${vertical ? 'meter-v' : ''}`} style={style}>
      <div
        className="meter-fill"
        style={{
          [vertical ? 'height' : 'width']: `${v * 100}%`,
          background: hot ? 'linear-gradient(90deg,#f59e0b,#f87171)' : color,
        }}
      />
      {peak !== undefined && (
        <div
          className="meter-peak"
          style={vertical ? { bottom: `${clamp(peak, 0, 1) * 100}%` } : { left: `${clamp(peak, 0, 1) * 100}%` }}
        />
      )}
    </div>
  );
}

export function Toggle({
  on,
  onChange,
  label,
  small = false,
  testId,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  small?: boolean;
  testId?: string;
}) {
  return (
    <button
      className={`toggle ${on ? 'on' : ''} ${small ? 'sm' : ''} ${label ? 'labeled' : ''}`}
      onClick={() => onChange(!on)}
      type="button"
      data-test={testId}
    >
      <span className="toggle-dot" />
      {label && <span className="toggle-label">{label}</span>}
    </button>
  );
}

export function Seg<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={o.value === value ? 'on' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SectionTitle({
  title,
  en,
  right,
  hint,
}: {
  title: string;
  en?: string;
  right?: ReactNode;
  hint?: string;
}) {
  return (
    <div className="sec-title">
      <div className="sec-title-text">
        <span className="sec-title-ko">{title}</span>
        {en && <span className="sec-title-en">{en}</span>}
        {hint && <span className="sec-hint">{hint}</span>}
      </div>
      {right && <div className="sec-title-right">{right}</div>}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  width = 560,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  width?: number;
}) {
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" style={{ width }} onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <div>
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} type="button" aria-label="닫기">
            ✕
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function useDragValue(onChange: (v: number) => void, opts: { min: number; max: number; step?: number }) {
  const drag = useRef<{ x: number; v: number } | null>(null);
  const down = useCallback((e: React.PointerEvent<HTMLElement>, value: number) => {
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, v: value };
  }, []);
  const move = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (!drag.current) return;
      const dx = e.clientX - drag.current.x;
      const next = clamp(drag.current.v + (dx * (opts.max - opts.min)) / 160, opts.min, opts.max);
      const step = opts.step ?? 0.01;
      onChange(Math.round(next / step) * step);
    },
    [onChange, opts.max, opts.min, opts.step],
  );
  const up = useCallback(() => {
    drag.current = null;
  }, []);
  return { down, move, up };
}

export function InlineNumber({
  value,
  min,
  max,
  step = 1,
  onChange,
  suffix,
  width = 44,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  suffix?: string;
  width?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  return (
    <span className="inline-number" style={{ width }}>
      <input
        value={editing ? draft : `${Math.round(value * 10) / 10}${suffix ?? ''}`}
        onFocus={() => {
          setEditing(true);
          setDraft(String(Math.round(value * 10) / 10));
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          const n = Number(draft);
          if (!Number.isNaN(n)) onChange(clamp(n, min, max));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        inputMode="decimal"
      />
    </span>
  );
}
