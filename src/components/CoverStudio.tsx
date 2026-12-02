import { useEffect, useMemo, useRef, useState } from 'react';
import { actions, store, useStudio } from '../store';
import { COVER_MOODS, COVER_SIZE, COVER_VARIANTS, coverToBlob, drawCoverAt } from '../cover/coverGen';
import { formatBytes } from '../audio/wav';
import { SectionTitle, Seg, Toggle } from './ui';
import type { CoverSettings, CoverTweaks } from '../types';

const THUMB_SIZE = 640;

export function CoverStudio() {
  const state = useStudio();
  const cover = state.cover;
  const mood = COVER_MOODS.find((m) => m.key === cover.mood) ?? COVER_MOODS[0];
  const lyricLines = useMemo(
    () => state.lyrics.text.split('\n').map((l) => l.trim()).filter(Boolean),
    [state.lyrics.text],
  );
  const [saveName, setSaveName] = useState(`${cover.title} - ${cover.artist}`);
  const candidatesRef = useRef<HTMLDivElement>(null);
  const generate = () => {
    actions.reseedCover();
    window.setTimeout(() => candidatesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
  };
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSaveName(`${cover.title} - ${cover.artist}`.trim() || 'album-cover');
  }, [cover.title, cover.artist]);

  const exportCover = async (download: boolean) => {
    setBusy(true);
    try {
      const canvas = document.createElement('canvas');
      drawCoverAt(canvas, cover, cover.selected, COVER_SIZE);
      const blob = await coverToBlob(canvas);
      actions.addCover({
        blob,
        name: saveName || `${cover.title} - ${cover.artist}`,
        mood: cover.mood,
        variant: cover.selected,
        title: cover.title,
        artist: cover.artist,
      });
      if (download) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(saveName || 'album-cover').replace(/[\\/:*?"<>|]/g, '_')}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
    } catch (err) {
      actions.toast(`커버 저장 실패: ${(err as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="cover-grid">
      <section className="col cover-col">
        <div className="col-head">
          <span className="col-num">1</span>
          <div className="col-head-text">
            <div className="col-title">
              곡 정보 <em>SONG INFO</em>
            </div>
            <div className="col-desc">제목 · 아티스트 · 분위기 · 가사 연동</div>
          </div>
        </div>
        <div className="col-body">
          <section className="panel">
            <SectionTitle title="곡 정보" en="METADATA" />
            <label className="field">
              <span>곡 제목</span>
              <input
                value={cover.title}
                onChange={(e) => actions.setCover({ title: e.target.value })}
                placeholder="새벽의 편지"
                maxLength={48}
              />
            </label>
            <label className="field">
              <span>아티스트명</span>
              <input
                value={cover.artist}
                onChange={(e) => actions.setCover({ artist: e.target.value })}
                placeholder="Minsoo Im"
                maxLength={40}
              />
            </label>
            <div className="artist-chips">
              {['Minsoo Im', 'Soufflier'].map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`chip ${cover.artist === a ? 'on' : ''}`}
                  onClick={() => actions.setCover({ artist: a })}
                >
                  {a}
                </button>
              ))}
            </div>
          </section>

          <section className="panel">
            <SectionTitle title="장르 · 분위기" en="MOOD" />
            <div className="mood-grid">
              {COVER_MOODS.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  className={`mood-card ${cover.mood === m.key ? 'on' : ''}`}
                  onClick={() => actions.setCover({ mood: m.key })}
                  title={m.desc}
                >
                  <span
                    className="mood-swatch"
                    style={{ background: `linear-gradient(135deg, ${m.bg[0]}, ${m.bg[1]} 55%, ${m.accent})` }}
                  />
                  <span className="mood-label">{m.label}</span>
                </button>
              ))}
            </div>
            <p className="hint-text">{mood.desc} · 팔레트와 질감이 이 분위기에 맞춰 생성됩니다.</p>
          </section>

          <section className="panel">
            <SectionTitle
              title="가사 연동"
              en="LYRICS"
              right={<Toggle on={cover.useLyrics} onChange={(v) => actions.setCover({ useLyrics: v })} small />}
            />
            {cover.useLyrics ? (
              <>
                <label className="field compact">
                  <span>커버에 넣을 한 줄</span>
                  <select
                    value={cover.lyricLine}
                    onChange={(e) => actions.setCover({ lyricLine: e.target.value })}
                  >
                    {lyricLines.length === 0 && <option value="">가사가 비어 있습니다</option>}
                    {lyricLines.map((l, i) => (
                      <option key={`${i}-${l}`} value={l}>
                        {l.length > 40 ? `${l.slice(0, 40)}…` : l}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="hint-text">4번 칼럼 가사 창과 자동으로 연결됩니다. 가사를 고치면 여기도 함께 바뀝니다.</p>
              </>
            ) : (
              <label className="field compact">
                <span>커버 문구 (직접 입력)</span>
                <input
                  value={cover.lyricLine}
                  onChange={(e) => actions.setCover({ lyricLine: e.target.value })}
                  placeholder="한 줄 문구"
                  maxLength={64}
                />
              </label>
            )}
          </section>

          <button className="gen-btn" onClick={generate} type="button">
            <span className="gen-spark">✦</span>
            <span>
              <b>시안 4종 생성 / 다시 뽑기</b>
              <em>같은 설정으로 새로운 아트워크 조합</em>
            </span>
          </button>
          <div className="spec-box">
            <div>
              <span>출력 규격</span>
              <b>1400 × 1400 px</b>
            </div>
            <div>
              <span>포맷</span>
              <b>PNG · RGB</b>
            </div>
            <div>
              <span>용도</span>
              <b>DistroKid / 유통</b>
            </div>
          </div>
        </div>
      </section>

      <section className="col cover-main">
        <div className="col-head">
          <span className="col-num">2</span>
          <div className="col-head-text">
            <div className="col-title">
              시안 4종 <em>4 DIRECTIONS</em>
            </div>
            <div className="col-desc">마음에 드는 시안을 눌러 선택하세요 · seed #{cover.seed}</div>
          </div>
          <button className="mini-btn" onClick={generate} type="button">
            ⟳ 다시 생성
          </button>
        </div>
        <div className="col-body" ref={candidatesRef}>
          <div className="candidate-grid">
            {COVER_VARIANTS.map((v) => (
              <CoverThumb
                key={v.id}
                settings={cover}
                variant={v.id}
                selected={cover.selected === v.id}
                onSelect={() => actions.selectCoverVariant(v.id)}
              />
            ))}
          </div>
          <div className="candidate-note">
            <span>✦</span> 네 가지 아트 디렉션은 같은 제목·분위기에서 서로 다른 팔레트·질감·타이포로 그려집니다.
          </div>
        </div>
      </section>

      <section className="col cover-refine">
        <div className="col-head">
          <span className="col-num">3</span>
          <div className="col-head-text">
            <div className="col-title">
              미세 조정 <em>REFINE</em>
            </div>
            <div className="col-desc">{COVER_VARIANTS[cover.selected]?.name} · 실시간 미리보기</div>
          </div>
        </div>
        <div className="col-body">
          <div className="cover-preview">
            <CoverCanvas settings={cover} variant={cover.selected} size={COVER_SIZE} className="cover-preview-canvas" />
            <span className="preview-badge">1400 × 1400</span>
          </div>

          <section className="panel">
            <SectionTitle title="타이포" en="TYPE" />
            <div className="refine-row">
              <span className="refine-label">정렬</span>
              <Seg
                options={[
                  { value: 'left', label: '좌' },
                  { value: 'center', label: '중앙' },
                  { value: 'right', label: '우' },
                ]}
                value={cover.tweaks.align}
                onChange={(v) => actions.setCoverTweaks({ align: v })}
              />
            </div>
            <RangeRow
              label="가로 위치"
              value={cover.tweaks.offsetX}
              min={-18}
              max={18}
              step={0.5}
              onChange={(v) => actions.setCoverTweaks({ offsetX: v })}
              format={(v) => `${v > 0 ? '+' : ''}${v}%`}
            />
            <RangeRow
              label="세로 위치"
              value={cover.tweaks.offsetY}
              min={-18}
              max={18}
              step={0.5}
              onChange={(v) => actions.setCoverTweaks({ offsetY: v })}
              format={(v) => `${v > 0 ? '+' : ''}${v}%`}
            />
            <RangeRow
              label="제목 크기"
              value={cover.tweaks.scale}
              min={0.7}
              max={1.3}
              step={0.01}
              onChange={(v) => actions.setCoverTweaks({ scale: v })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <div className="color-row">
              <label>
                <span>글자색</span>
                <input
                  type="color"
                  value={cover.tweaks.textColor || mood.text}
                  onChange={(e) => actions.setCoverTweaks({ textColor: e.target.value })}
                />
              </label>
              <label>
                <span>포인트색</span>
                <input
                  type="color"
                  value={cover.tweaks.accent || mood.accent}
                  onChange={(e) => actions.setCoverTweaks({ accent: e.target.value })}
                />
              </label>
              <button
                className="mini-btn xs"
                onClick={() => actions.setCoverTweaks({ textColor: '', accent: '' })}
                type="button"
              >
                팔레트 복원
              </button>
            </div>
          </section>

          <section className="panel">
            <SectionTitle title="필터 · 질감" en="FILTER" />
            <RangeRow
              label="그레인"
              value={cover.tweaks.grain}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => actions.setCoverTweaks({ grain: v })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <RangeRow
              label="비네트"
              value={cover.tweaks.vignette}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => actions.setCoverTweaks({ vignette: v })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <RangeRow
              label="밝기"
              value={cover.tweaks.brightness}
              min={0.7}
              max={1.3}
              step={0.01}
              onChange={(v) => actions.setCoverTweaks({ brightness: v })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <RangeRow
              label="대비"
              value={cover.tweaks.contrast}
              min={0.7}
              max={1.3}
              step={0.01}
              onChange={(v) => actions.setCoverTweaks({ contrast: v })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <div className="refine-row">
              <span className="refine-label">가사 한 줄 표시</span>
              <Toggle
                on={cover.tweaks.showLyric}
                onChange={(v) => actions.setCoverTweaks({ showLyric: v })}
                small
              />
              <button className="mini-btn xs" onClick={() => actions.resetCoverTweaks()} type="button">
                초기화
              </button>
            </div>
          </section>

          <section className="panel">
            <SectionTitle title="저장" en="EXPORT" />
            <label className="field compact">
              <span>파일명</span>
              <input value={saveName} onChange={(e) => setSaveName(e.target.value)} maxLength={80} />
            </label>
            <button className="save-cover-btn" onClick={() => void exportCover(true)} disabled={busy} type="button">
              {busy ? 'PNG 생성 중…' : 'PNG 다운로드 (1400×1400)'}
            </button>
            <button className="mini-btn wide" onClick={() => void exportCover(false)} disabled={busy} type="button">
              보관함에만 저장
            </button>
            <p className="hint-text">보관함에 저장된 커버는 4분할 스튜디오 4번 칼럼에서도 확인할 수 있습니다.</p>
          </section>
        </div>
      </section>

      <section className="col cover-archive">
        <div className="col-head">
          <span className="col-num">4</span>
          <div className="col-head-text">
            <div className="col-title">
              커버 보관함 <em>ARCHIVE</em>
            </div>
            <div className="col-desc">{state.covers.length}개 저장됨 · PNG 1400px</div>
          </div>
        </div>
        <div className="col-body">
          <div className="cover-list">
            {state.covers.length === 0 && (
              <div className="empty-block">
                <span className="empty-icon">🖼</span>
                <b>저장된 커버가 없습니다</b>
                <span>3번 칼럼에서 PNG로 저장하면 여기에 쌓입니다.</span>
              </div>
            )}
            {state.covers.map((c) => (
              <div className="cover-item" key={c.id}>
                <img src={c.url} alt={c.name} className="cover-thumb" />
                <div className="cover-item-main">
                  <span className="cover-item-name" title={c.name}>
                    {c.name}
                  </span>
                  <span className="cover-item-meta">
                    {COVER_MOODS.find((m) => m.key === c.mood)?.label ?? c.mood} · {COVER_VARIANTS[c.variant]?.name} ·{' '}
                    {formatBytes(c.size)}
                  </span>
                  <div className="cover-item-actions">
                    <a className="mini-btn xs" href={c.url} download={`${c.name}.png`}>
                      ⬇ PNG
                    </a>
                    <button className="mini-btn xs danger" onClick={() => actions.deleteCover(c.id)} type="button">
                      삭제
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <section className="panel linked">
            <SectionTitle title="스튜디오 WAV 보관함" en="LINKED" right={<span className="count-chip">{state.library.length}</span>} />
            {state.library.length === 0 && <div className="empty-note">아직 렌더링한 WAV가 없습니다.</div>}
            {state.library.slice(0, 5).map((item) => (
              <div className="linked-row" key={item.id}>
                <span className={`mode-badge ${item.mode}`}>{item.mode === 'master' ? 'MASTER' : 'MIX'}</span>
                <span className="linked-name">{item.name}</span>
              </div>
            ))}
            <p className="hint-text">보관함은 이 브라우저 세션에 유지됩니다 · PNG로 내려받아 보관하세요.</p>
            <button className="mini-btn wide" onClick={() => actions.setView('studio')} type="button">
              4분할 스튜디오로 이동
            </button>
          </section>
        </div>
      </section>
    </main>
  );
}

function CoverCanvas({
  settings,
  variant,
  size,
  className,
  onDrawn,
}: {
  settings: CoverSettings;
  variant: number;
  size: number;
  className?: string;
  onDrawn?: (canvas: HTMLCanvasElement) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let raf = 0;
    raf = requestAnimationFrame(() => {
      drawCoverAt(canvas, settingsRef.current, variant, size);
      onDrawn?.(canvas);
    });
    return () => cancelAnimationFrame(raf);
  }, [settings, variant, size, onDrawn]);
  return <canvas ref={ref} className={className} />;
}

function CoverThumb({
  settings,
  variant,
  selected,
  onSelect,
}: {
  settings: CoverSettings;
  variant: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const info = COVER_VARIANTS[variant];
  return (
    <button type="button" className={`candidate ${selected ? 'on' : ''}`} onClick={onSelect}>
      <div className="candidate-canvas-wrap">
        <CoverCanvas settings={settings} variant={variant} size={THUMB_SIZE} className="candidate-canvas" />
        {selected && <span className="candidate-check">✓ 선택</span>}
        <span className="candidate-index">0{variant + 1}</span>
      </div>
      <div className="candidate-meta">
        <b>{info.name}</b>
        <span>{info.desc}</span>
      </div>
    </button>
  );
}

function RangeRow({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) {
  return (
    <div className="refine-range">
      <span className="refine-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="refine-value">{format ? format(value) : value.toFixed(2)}</span>
    </div>
  );
}

export function CoverArchiveMini() {
  const state = useStudio();
  if (!state.covers.length) return null;
  return (
    <section className="panel covers-mini">
      <SectionTitle
        title="앨범 커버"
        en="COVERS"
        right={
          <button className="link-btn" onClick={() => actions.setView('cover')} type="button">
            커버 스튜디오
          </button>
        }
      />
      <div className="covers-mini-grid">
        {state.covers.slice(0, 4).map((c) => (
          <a key={c.id} href={c.url} download={`${c.name}.png`} title={`${c.name} · PNG 다운로드`}>
            <img src={c.url} alt={c.name} />
          </a>
        ))}
      </div>
    </section>
  );
}
