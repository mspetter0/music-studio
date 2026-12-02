/** Generative album-cover studio: 1400×1400 Canvas artwork, 4 art directions per seed. */
import type { CoverMoodKey, CoverSettings } from '../types';

export const COVER_SIZE = 1400;

export interface CoverMood {
  key: CoverMoodKey;
  label: string;
  desc: string;
  bg: [string, string, string];
  accent: string;
  text: string;
  glow: string;
  dark: boolean;
}

export const COVER_MOODS: CoverMood[] = [
  {
    key: 'dawn-ballad',
    label: '새벽 발라드',
    desc: '푸른 새벽 · 따뜻한 조명 · 세리프',
    bg: ['#101a30', '#2b2142', '#070c16'],
    accent: '#f4c9a3',
    text: '#f8f2e9',
    glow: '#7f8fd8',
    dark: true,
  },
  {
    key: 'dark-hiphop',
    label: '다크 힙합',
    desc: '블랙 · 골드 · 강한 대비',
    bg: ['#08080a', '#171114', '#231316'],
    accent: '#d3a851',
    text: '#efe7d8',
    glow: '#7a4a2a',
    dark: true,
  },
  {
    key: 'lofi-jazz',
    label: '로파이 / 재즈',
    desc: '빈티지 필름 · 브라운 · 그레인',
    bg: ['#241a12', '#3b2a1c', '#100c08'],
    accent: '#e8b97e',
    text: '#f6ead9',
    glow: '#b07a45',
    dark: true,
  },
  {
    key: 'indie-pop',
    label: '인디 팝',
    desc: '틸 · 코랄 · 산세리프',
    bg: ['#17383c', '#2c5951', '#0d211f'],
    accent: '#ffb37a',
    text: '#fdf7ed',
    glow: '#6fd6c6',
    dark: true,
  },
  {
    key: 'dreamy-electronic',
    label: '몽환 일렉트로닉',
    desc: '네온 · 보라 · 글로우 웨이브',
    bg: ['#090e2c', '#2a1b62', '#06081a'],
    accent: '#7be8ff',
    text: '#eaedff',
    glow: '#8b5cf6',
    dark: true,
  },
  {
    key: 'city-night',
    label: '도시 야경',
    desc: '딥 블루 · 시안 · 기하학',
    bg: ['#06121c', '#113246', '#03070a'],
    accent: '#63cfe6',
    text: '#e9f5fc',
    glow: '#2b7f9c',
    dark: true,
  },
  {
    key: 'vintage-soul',
    label: '빈티지 소울',
    desc: '세피아 · 앰버 · 클래식',
    bg: ['#3a2314', '#6a3f22', '#1b0f08'],
    accent: '#f3c78e',
    text: '#fcf1de',
    glow: '#c98a4a',
    dark: true,
  },
  {
    key: 'minimal-white',
    label: '미니멀 화이트',
    desc: '아이보리 · 블랙 · 타이포 중심',
    bg: ['#f4f1ea', '#e7e2d7', '#d5cec0'],
    accent: '#1f1f1f',
    text: '#191919',
    glow: '#b9b2a3',
    dark: false,
  },
];

export const COVER_VARIANTS = [
  { id: 0, name: '오로라 오브', en: 'AURORA ORB', desc: '빛 번짐 · 세리프 중앙 정렬' },
  { id: 1, name: '기하학 파형', en: 'GEOMETRY WAVE', desc: '동심원 · 파형 라인 · 산세리프' },
  { id: 2, name: '타이포 포스터', en: 'TYPE POSTER', desc: '아웃라인 타이포 · 필름 텍스처' },
  { id: 3, name: '몽환 웨이브', en: 'DREAM WAVES', desc: '유영하는 사인 웨이브 · 글로우' },
];

const SERIF = `'Noto Serif CJK KR', 'Nanum Myeongjo', 'Playfair Display', Georgia, serif`;
const SANS = `'Noto Sans CJK KR', 'Pretendard', 'Apple SD Gothic Neo', system-ui, sans-serif`;
const MONO = `'Noto Sans Mono CJK KR', ui-monospace, 'SFMono-Regular', Menlo, monospace`;

function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgba(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function mixColor(a: string, b: string, t: number): string {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  const c = A.map((v, i) => Math.max(0, Math.min(255, Math.round(v + (B[i] - v) * t))));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth || !current) {
      if (ctx.measureText(test).width > maxWidth && !current) {
        // break a single long token by characters
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        current = test;
      }
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function layoutTitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  opts: { family: string; weight: string; baseSize: number; maxWidth: number; maxLines: number; spacing?: string },
): { size: number; lines: string[] } {
  for (let size = opts.baseSize; size >= 42; size -= 4) {
    ctx.font = `${opts.weight} ${size}px ${opts.family}`;
    setLetterSpacing(ctx, opts.spacing ?? '0px');
    const lines = wrapText(ctx, text, opts.maxWidth);
    const fits = lines.length <= opts.maxLines && lines.every((l) => ctx.measureText(l).width <= opts.maxWidth + 1);
    if (fits) return { size, lines };
  }
  ctx.font = `${opts.weight} 42px ${opts.family}`;
  return { size: 42, lines: wrapText(ctx, text, opts.maxWidth) };
}

function setLetterSpacing(ctx: CanvasRenderingContext2D, spacing: string) {
  const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  try {
    c.letterSpacing = spacing;
  } catch {
    /* older engines */
  }
}

function noisePattern(ctx: CanvasRenderingContext2D, size: number, alpha: number, seed: number): CanvasPattern | null {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const nctx = c.getContext('2d');
  if (!nctx) return null;
  const img = nctx.createImageData(size, size);
  const rnd = mulberry32(seed);
  for (let i = 0; i < size * size; i++) {
    const v = 200 + rnd() * 55;
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  nctx.putImageData(img, 0, 0);
  const p = ctx.createPattern(c, 'repeat');
  if (p) {
    // alpha applied at fill time through globalAlpha
    void alpha;
  }
  return p;
}

function fillBackground(ctx: CanvasRenderingContext2D, mood: CoverMood, angle = 160) {
  const rad = (angle * Math.PI) / 180;
  const x = Math.cos(rad) * COVER_SIZE;
  const y = Math.sin(rad) * COVER_SIZE;
  const g = ctx.createLinearGradient(0, 0, x, y);
  g.addColorStop(0, mood.bg[0]);
  g.addColorStop(0.55, mood.bg[1]);
  g.addColorStop(1, mood.bg[2]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);
}

function grain(ctx: CanvasRenderingContext2D, amount: number, seed: number, screen = 'overlay') {
  if (amount <= 0.001) return;
  const pattern = noisePattern(ctx, 256, amount, seed);
  if (!pattern) return;
  ctx.save();
  ctx.globalAlpha = Math.min(0.5, amount * 0.32);
  ctx.globalCompositeOperation = screen as GlobalCompositeOperation;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);
  ctx.restore();
}

function vignette(ctx: CanvasRenderingContext2D, amount: number) {
  if (amount <= 0.001) return;
  const g = ctx.createRadialGradient(COVER_SIZE / 2, COVER_SIZE / 2, COVER_SIZE * 0.25, COVER_SIZE / 2, COVER_SIZE / 2, COVER_SIZE * 0.78);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${amount * 0.72})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);
}

function textAnchor(align: 'left' | 'center' | 'right'): { x: number; align: CanvasTextAlign } {
  if (align === 'left') return { x: COVER_SIZE * 0.1, align: 'left' };
  if (align === 'right') return { x: COVER_SIZE * 0.9, align: 'right' };
  return { x: COVER_SIZE / 2, align: 'center' };
}

/* ------------------------------------------------------------------ art 0 */

function drawAuroraOrb(ctx: CanvasRenderingContext2D, s: CoverSettings, mood: CoverMood, accent: string, textColor: string) {
  const t = s.tweaks;
  const rnd = mulberry32(s.seed * 7 + 11);
  fillBackground(ctx, mood, 155);

  // ambient glows
  for (let i = 0; i < 4; i++) {
    const cx = COVER_SIZE * (0.2 + rnd() * 0.6);
    const cy = COVER_SIZE * (0.18 + rnd() * 0.5);
    const r = COVER_SIZE * (0.28 + rnd() * 0.3);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, rgba(mixColor(mood.glow, accent, rnd() * 0.6), 0.32));
    g.addColorStop(1, rgba(mood.bg[2], 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);
  }

  // central orb
  const cx = COVER_SIZE * 0.5;
  const cy = COVER_SIZE * 0.36;
  const orbR = COVER_SIZE * 0.19;
  const orb = ctx.createRadialGradient(cx - orbR * 0.3, cy - orbR * 0.35, orbR * 0.1, cx, cy, orbR);
  orb.addColorStop(0, rgba(accent, 0.95));
  orb.addColorStop(0.45, rgba(mixColor(accent, mood.glow, 0.5), 0.55));
  orb.addColorStop(1, rgba(mood.glow, 0));
  ctx.fillStyle = orb;
  ctx.beginPath();
  ctx.arc(cx, cy, orbR * 1.9, 0, Math.PI * 2);
  ctx.fill();

  // thin orbit rings
  ctx.strokeStyle = rgba(textColor, 0.14);
  ctx.lineWidth = 1;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, orbR * (1.45 + i * 0.34), orbR * (0.5 + i * 0.24), -0.42 + i * 0.08, 0, Math.PI * 2);
    ctx.stroke();
  }

  // header micro type
  setLetterSpacing(ctx, '0.32em');
  ctx.fillStyle = rgba(textColor, 0.62);
  ctx.font = `500 22px ${MONO}`;
  ctx.textAlign = 'left';
  ctx.fillText('SINGLE', COVER_SIZE * 0.075, COVER_SIZE * 0.085);
  ctx.textAlign = 'right';
  ctx.fillText(mood.label.toUpperCase(), COVER_SIZE * 0.925, COVER_SIZE * 0.085);
  setLetterSpacing(ctx, '0px');

  // title
  const anchor = textAnchor(t.align);
  const maxW = COVER_SIZE * 0.8;
  const { size, lines } = layoutTitle(ctx, s.title || 'Untitled', {
    family: SERIF,
    weight: '600',
    baseSize: Math.round(126 * t.scale),
    maxWidth: maxW,
    maxLines: 3,
  });
  const baseY = COVER_SIZE * 0.62 + (t.offsetY / 100) * COVER_SIZE;
  const lineH = size * 1.12;
  const totalH = lineH * (lines.length - 1);
  ctx.textAlign = anchor.align;
  ctx.fillStyle = textColor;
  ctx.shadowColor = rgba('#000000', 0.35);
  ctx.shadowBlur = 26;
  lines.forEach((line, i) => {
    ctx.fillText(line, anchor.x + (t.offsetX / 100) * COVER_SIZE, baseY - totalH / 2 + i * lineH);
  });
  ctx.shadowBlur = 0;

  // rule + artist
  const ruleW = 96;
  ctx.strokeStyle = rgba(accent, 0.85);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(anchor.x - (anchor.align === 'left' ? 0 : ruleW / 2), baseY + lineH * 0.62);
  ctx.lineTo(anchor.x + (anchor.align === 'left' ? ruleW : ruleW / 2), baseY + lineH * 0.62);
  ctx.stroke();

  setLetterSpacing(ctx, '0.4em');
  ctx.font = `500 26px ${SANS}`;
  ctx.fillStyle = rgba(textColor, 0.86);
  ctx.textAlign = anchor.align;
  ctx.fillText(s.artist.toUpperCase(), anchor.x + (t.offsetX / 100) * COVER_SIZE, baseY + lineH * 0.62 + 62);
  setLetterSpacing(ctx, '0px');

  if (t.showLyric && s.lyricLine) {
    ctx.font = `italic 400 30px ${SERIF}`;
    ctx.fillStyle = rgba(textColor, 0.62);
    ctx.textAlign = 'center';
    ctx.fillText(s.lyricLine.slice(0, 64), COVER_SIZE / 2, COVER_SIZE * 0.9);
  }

  grain(ctx, Math.max(0.18, t.grain), s.seed + 3, 'overlay');
  vignette(ctx, Math.max(0.2, t.vignette));
}

/* ------------------------------------------------------------------ art 1 */

function drawGeometry(ctx: CanvasRenderingContext2D, s: CoverSettings, mood: CoverMood, accent: string, textColor: string) {
  const t = s.tweaks;
  const rnd = mulberry32(s.seed * 13 + 5);
  fillBackground(ctx, mood, 30);

  // concentric arcs from lower-left
  const cx = COVER_SIZE * 0.12;
  const cy = COVER_SIZE * 0.86;
  for (let i = 0; i < 16; i++) {
    const r = COVER_SIZE * (0.22 + i * 0.072);
    ctx.beginPath();
    ctx.strokeStyle = rgba(i % 4 === 0 ? accent : textColor, i % 4 === 0 ? 0.34 : 0.09);
    ctx.lineWidth = i % 4 === 0 ? 2 : 1;
    ctx.arc(cx, cy, r, -Math.PI * 0.62, Math.PI * 0.06);
    ctx.stroke();
  }

  // dot grid top-right
  ctx.fillStyle = rgba(textColor, 0.18);
  for (let x = 0; x < 12; x++) {
    for (let y = 0; y < 6; y++) {
      ctx.beginPath();
      ctx.arc(COVER_SIZE * 0.56 + x * 34, COVER_SIZE * 0.11 + y * 34, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // waveform
  const waveY = COVER_SIZE * 0.5;
  const points: [number, number][] = [];
  let phase = rnd() * 10;
  for (let x = 0; x <= COVER_SIZE; x += 6) {
    const p = x / COVER_SIZE;
    const env = Math.sin(Math.PI * p) ** 1.4;
    const y =
      waveY +
      Math.sin(p * 17 + phase) * 46 * env +
      Math.sin(p * 43 + phase * 2) * 20 * env +
      Math.sin(p * 7 + phase / 2) * 66 * env;
    points.push([x, y]);
    phase += 0.0004;
  }
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.strokeStyle = rgba(accent, 0.9);
  ctx.lineWidth = 2.2;
  ctx.shadowColor = rgba(accent, 0.8);
  ctx.shadowBlur = 26;
  ctx.stroke();
  ctx.shadowBlur = 0;

  // mirrored faint wave
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    const yy = waveY - (y - waveY) * 0.55;
    if (i === 0) ctx.moveTo(x, yy);
    else ctx.lineTo(x, yy);
  });
  ctx.strokeStyle = rgba(textColor, 0.14);
  ctx.lineWidth = 1;
  ctx.stroke();

  // big index
  ctx.font = `700 96px ${MONO}`;
  ctx.fillStyle = rgba(textColor, 0.1);
  ctx.textAlign = 'right';
  ctx.fillText('01', COVER_SIZE * 0.93, COVER_SIZE * 0.16);

  // title
  const anchor = textAnchor(t.align);
  const { size, lines } = layoutTitle(ctx, s.title || 'Untitled', {
    family: SANS,
    weight: '800',
    baseSize: Math.round(132 * t.scale),
    maxWidth: COVER_SIZE * 0.8,
    maxLines: 3,
  });
  const baseY = COVER_SIZE * 0.74 + (t.offsetY / 100) * COVER_SIZE;
  const lineH = size * 1.08;
  ctx.textAlign = anchor.align;
  ctx.fillStyle = textColor;
  lines.forEach((line, i) => {
    ctx.fillText(line.toUpperCase(), anchor.x + (t.offsetX / 100) * COVER_SIZE, baseY - lineH * (lines.length - 1) + i * lineH);
  });

  // accent bar + artist
  const bx = anchor.align === 'left' ? anchor.x : anchor.align === 'right' ? anchor.x - 64 : anchor.x - 32;
  ctx.fillStyle = accent;
  ctx.fillRect(bx, baseY - lineH * (lines.length - 1) - size - 44, 64, 6);
  setLetterSpacing(ctx, '0.3em');
  ctx.font = `500 25px ${SANS}`;
  ctx.fillStyle = rgba(textColor, 0.85);
  ctx.fillText(s.artist.toUpperCase(), anchor.x + (t.offsetX / 100) * COVER_SIZE, baseY - lineH * (lines.length - 1) - size - 76);
  setLetterSpacing(ctx, '0px');

  if (t.showLyric && s.lyricLine) {
    ctx.font = `400 27px ${SANS}`;
    ctx.fillStyle = rgba(textColor, 0.55);
    ctx.textAlign = 'right';
    ctx.fillText(s.lyricLine.slice(0, 52), COVER_SIZE * 0.93, COVER_SIZE * 0.93);
  }

  grain(ctx, Math.max(0.16, t.grain), s.seed + 9, 'overlay');
  vignette(ctx, Math.max(0.22, t.vignette));
}

/* ------------------------------------------------------------------ art 2 */

function drawTypePoster(ctx: CanvasRenderingContext2D, s: CoverSettings, mood: CoverMood, accent: string, textColor: string) {
  const t = s.tweaks;
  const rnd = mulberry32(s.seed * 17 + 23);
  fillBackground(ctx, mood, 200);

  // soft color fields
  for (let i = 0; i < 5; i++) {
    const cx = COVER_SIZE * rnd();
    const cy = COVER_SIZE * rnd();
    const r = COVER_SIZE * (0.2 + rnd() * 0.35);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, rgba(i % 2 ? accent : mood.glow, 0.2));
    g.addColorStop(1, rgba(mood.bg[2], 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);
  }
  // bottom accent wash for depth
  const wash = ctx.createLinearGradient(0, COVER_SIZE * 0.45, 0, COVER_SIZE);
  wash.addColorStop(0, rgba(accent, 0));
  wash.addColorStop(1, rgba(accent, 0.14));
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);

  // scanlines
  ctx.save();
  ctx.globalAlpha = 0.07;
  ctx.fillStyle = '#000';
  for (let y = 0; y < COVER_SIZE; y += 4) ctx.fillRect(0, y, COVER_SIZE, 1);
  ctx.restore();

  // outline ghost title (large, offset behind the solid title)
  const anchor = textAnchor(t.align);
  const { size, lines } = layoutTitle(ctx, s.title || 'Untitled', {
    family: SERIF,
    weight: '700',
    baseSize: Math.round(148 * t.scale),
    maxWidth: COVER_SIZE * 0.8,
    maxLines: 3,
  });
  const baseY = COVER_SIZE * 0.6 + (t.offsetY / 100) * COVER_SIZE;
  const lineH = size * 1.1;
  ctx.textAlign = anchor.align;
  ctx.save();
  ctx.beginPath();
  ctx.rect(46, 46, COVER_SIZE - 92, COVER_SIZE - 92);
  ctx.clip();
  ctx.font = `700 ${Math.round(size * 1.9)}px ${SERIF}`;
  ctx.strokeStyle = rgba(textColor, 0.12);
  ctx.lineWidth = 3;
  lines.forEach((line, i) => {
    ctx.strokeText(line, anchor.x + (t.offsetX / 100) * COVER_SIZE - 18, baseY - lineH * (lines.length - 1) + i * lineH - size * 0.72);
  });
  ctx.restore();

  ctx.font = `700 ${size}px ${SERIF}`;
  ctx.fillStyle = textColor;
  lines.forEach((line, i) => {
    ctx.fillText(line, anchor.x + (t.offsetX / 100) * COVER_SIZE, baseY - lineH * (lines.length - 1) + i * lineH);
  });

  // frame
  ctx.strokeStyle = rgba(textColor, 0.28);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(46, 46, COVER_SIZE - 92, COVER_SIZE - 92);

  // top labels
  setLetterSpacing(ctx, '0.36em');
  ctx.font = `500 20px ${MONO}`;
  ctx.fillStyle = rgba(textColor, 0.7);
  ctx.textAlign = 'left';
  ctx.fillText('SINGLE', 84, 112);
  ctx.textAlign = 'right';
  ctx.fillText(`${mood.label}`, COVER_SIZE - 84, 112);
  setLetterSpacing(ctx, '0px');

  // accent rule + artist
  ctx.fillStyle = rgba(accent, 0.85);
  ctx.fillRect(anchor.x + (t.offsetX / 100) * COVER_SIZE - (anchor.align === 'center' ? 32 : 0), baseY + 48, 64, 2);
  setLetterSpacing(ctx, '0.55em');
  ctx.font = `400 30px ${SANS}`;
  ctx.fillStyle = accent;
  ctx.textAlign = anchor.align;
  ctx.fillText(s.artist.toUpperCase(), anchor.x + (t.offsetX / 100) * COVER_SIZE, baseY + 104);
  setLetterSpacing(ctx, '0px');

  // year mark bottom-left
  setLetterSpacing(ctx, '0.3em');
  ctx.font = `400 18px ${MONO}`;
  ctx.fillStyle = rgba(textColor, 0.42);
  ctx.textAlign = 'left';
  ctx.fillText(String(new Date().getFullYear()), 84, COVER_SIZE - 84);
  setLetterSpacing(ctx, '0px');

  if (t.showLyric && s.lyricLine) {
    ctx.font = `italic 400 29px ${SERIF}`;
    ctx.fillStyle = rgba(textColor, 0.6);
    ctx.textAlign = 'center';
    ctx.fillText(s.lyricLine.slice(0, 60), COVER_SIZE / 2, COVER_SIZE * 0.88);
  }

  grain(ctx, Math.max(0.3, t.grain), s.seed + 15, 'overlay');
  vignette(ctx, Math.max(0.25, t.vignette));
}

/* ------------------------------------------------------------------ art 3 */

function drawDreamWaves(ctx: CanvasRenderingContext2D, s: CoverSettings, mood: CoverMood, accent: string, textColor: string) {
  const t = s.tweaks;
  const rnd = mulberry32(s.seed * 23 + 31);
  fillBackground(ctx, mood, 120);

  // glow field
  const g = ctx.createRadialGradient(COVER_SIZE * 0.5, COVER_SIZE * 0.45, 0, COVER_SIZE * 0.5, COVER_SIZE * 0.45, COVER_SIZE * 0.7);
  g.addColorStop(0, rgba(mood.glow, 0.3));
  g.addColorStop(1, rgba(mood.bg[2], 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, COVER_SIZE, COVER_SIZE);

  // flowing waves
  const waveCount = 22;
  for (let i = 0; i < waveCount; i++) {
    const baseY = COVER_SIZE * (0.52 + (i - waveCount / 2) * 0.021);
    const amp = COVER_SIZE * (0.02 + rnd() * 0.055);
    const freq = 1.6 + rnd() * 3.4;
    const ph = rnd() * Math.PI * 2;
    const grad = ctx.createLinearGradient(0, 0, COVER_SIZE, 0);
    grad.addColorStop(0, rgba(accent, 0.05));
    grad.addColorStop(0.35, rgba(accent, 0.55));
    grad.addColorStop(0.62, rgba(mood.glow, 0.5));
    grad.addColorStop(1, rgba(accent, 0.03));
    ctx.beginPath();
    for (let x = 0; x <= COVER_SIZE; x += 8) {
      const p = x / COVER_SIZE;
      const y = baseY + Math.sin(p * Math.PI * freq + ph) * amp * Math.sin(Math.PI * p);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = grad;
    ctx.lineWidth = i % 6 === 0 ? 2.4 : 1.1;
    ctx.shadowColor = rgba(accent, 0.55);
    ctx.shadowBlur = i % 6 === 0 ? 26 : 0;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  // stars
  for (let i = 0; i < 90; i++) {
    const x = rnd() * COVER_SIZE;
    const y = rnd() * COVER_SIZE;
    const r = rnd() * 1.6 + 0.3;
    ctx.fillStyle = rgba('#ffffff', 0.1 + rnd() * 0.5);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // title
  const anchor = textAnchor(t.align);
  const { size, lines } = layoutTitle(ctx, s.title || 'Untitled', {
    family: SANS,
    weight: '300',
    baseSize: Math.round(116 * t.scale),
    maxWidth: COVER_SIZE * 0.82,
    maxLines: 3,
    spacing: '0.04em',
  });
  const baseY = COVER_SIZE * 0.36 + (t.offsetY / 100) * COVER_SIZE;
  const lineH = size * 1.18;
  ctx.textAlign = anchor.align;
  ctx.fillStyle = textColor;
  ctx.shadowColor = rgba(accent, 0.55);
  ctx.shadowBlur = 30;
  lines.forEach((line, i) => {
    ctx.fillText(line, anchor.x + (t.offsetX / 100) * COVER_SIZE, baseY - lineH * (lines.length - 1) + i * lineH);
  });
  ctx.shadowBlur = 0;
  setLetterSpacing(ctx, '0px');

  setLetterSpacing(ctx, '0.42em');
  ctx.font = `400 24px ${SANS}`;
  ctx.fillStyle = rgba(textColor, 0.82);
  ctx.fillText(s.artist.toUpperCase(), anchor.x + (t.offsetX / 100) * COVER_SIZE, baseY + 62);
  setLetterSpacing(ctx, '0px');

  if (t.showLyric && s.lyricLine) {
    ctx.font = `300 italic 30px ${SANS}`;
    ctx.fillStyle = rgba(textColor, 0.55);
    ctx.textAlign = 'center';
    ctx.fillText(s.lyricLine.slice(0, 56), COVER_SIZE / 2, COVER_SIZE * 0.88);
  }

  grain(ctx, Math.max(0.2, t.grain), s.seed + 27, 'soft-light');
  vignette(ctx, Math.max(0.28, t.vignette));
}

/* ------------------------------------------------------------------ main */

export function drawCoverAt(canvas: HTMLCanvasElement, settings: CoverSettings, variant: number, size = COVER_SIZE): void {
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const mood = COVER_MOODS.find((m) => m.key === settings.mood) ?? COVER_MOODS[0];
  const accent = settings.tweaks.accent || mood.accent;
  const textColor = settings.tweaks.textColor || mood.text;

  ctx.save();
  ctx.clearRect(0, 0, size, size);
  ctx.scale(size / COVER_SIZE, size / COVER_SIZE);
  if (variant === 0) drawAuroraOrb(ctx, settings, mood, accent, textColor);
  else if (variant === 1) drawGeometry(ctx, settings, mood, accent, textColor);
  else if (variant === 2) drawTypePoster(ctx, settings, mood, accent, textColor);
  else drawDreamWaves(ctx, settings, mood, accent, textColor);
  ctx.restore();

  // brightness / contrast post pass
  const { brightness, contrast } = settings.tweaks;
  if (Math.abs(brightness - 1) > 0.001 || Math.abs(contrast - 1) > 0.001) {
    const tmp = document.createElement('canvas');
    tmp.width = size;
    tmp.height = size;
    const tctx = tmp.getContext('2d');
    if (tctx) {
      tctx.filter = `brightness(${brightness}) contrast(${contrast})`;
      tctx.drawImage(canvas, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(tmp, 0, 0);
    }
  }
}

export function drawCover(canvas: HTMLCanvasElement, settings: CoverSettings, variant: number): void {
  drawCoverAt(canvas, settings, variant, COVER_SIZE);
}

export function coverToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG 변환 실패'))), 'image/png');
  });
}
