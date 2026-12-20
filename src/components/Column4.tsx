import { useEffect, useMemo, useRef, useState } from 'react';
import { actions, useStudio } from '../store';
import { formatBytes, formatTime } from '../audio/wav';
import { SectionTitle } from './ui';
import { CoverArchiveMini } from './CoverStudio';
import type { ExportItem } from '../types';

export function Column4() {
  const state = useStudio();
  const tab = state.col4Tab;
  return (
    <div className="col4-wrap">
      <div className="col4-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'files'}
          className={tab === 'files' ? 'on' : ''}
          onClick={() => actions.setCol4Tab('files')}
        >
          <span className="c4-ico">📁</span> 저장된 파일
          <em>{state.library.length}</em>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'lyrics'}
          className={tab === 'lyrics' ? 'on' : ''}
          onClick={() => actions.setCol4Tab('lyrics')}
        >
          <span className="c4-ico">📝</span> 가사 메모
          {state.lyrics.text.trim() && <i className="c4-dot" />}
        </button>
      </div>
      <div className="col4-body">{tab === 'files' ? <LibraryPanel /> : <LyricsPanel />}</div>
    </div>
  );
}

function LyricsPanel() {
  const state = useStudio();
  const lyrics = state.lyrics;
  const areaRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const lines = useMemo(() => lyrics.text.split('\n'), [lyrics.text]);
  const progress = state.length > 0 ? Math.min(0.999, state.playhead / state.length) : 0;
  const activeIndex = Math.floor(progress * lines.length);

  useEffect(() => {
    if (!savedAt) return;
    const id = window.setTimeout(() => setSavedAt(null), 1600);
    return () => window.clearTimeout(id);
  }, [savedAt]);

  useEffect(() => {
    if (lyrics.mode !== 'view' || !lyrics.autoScroll) return;
    const el = areaRef.current?.querySelector<HTMLElement>(`[data-line="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [activeIndex, lyrics.mode, lyrics.autoScroll]);

  const update = (patch: Partial<typeof lyrics>) => {
    actions.setLyrics(patch);
    setSavedAt(Date.now());
  };

  const insertTag = (tag: string) => {
    const el = textRef.current;
    const text = lyrics.text;
    const pos = el?.selectionStart ?? text.length;
    const prefix = pos > 0 && text[pos - 1] !== '\n' ? '\n' : '';
    const next = `${text.slice(0, pos)}${prefix}[${tag}]\n${text.slice(pos)}`;
    update({ text: next });
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const caret = pos + prefix.length + tag.length + 3;
      el.setSelectionRange(caret, caret);
    });
  };

  return (
    <section className="panel lyrics-panel">
      <SectionTitle
        title="가사"
        en="LYRICS"
        right={
          <div className="lyrics-tools">
            <span className={`save-chip ${savedAt ? 'on' : ''}`}>{savedAt ? '저장됨' : '자동 저장'}</span>
            <div className="seg tiny">
              <button type="button" className={lyrics.mode === 'edit' ? 'on' : ''} onClick={() => update({ mode: 'edit' })}>
                편집
              </button>
              <button type="button" className={lyrics.mode === 'view' ? 'on' : ''} onClick={() => update({ mode: 'view' })}>
                보기
              </button>
            </div>
          </div>
        }
      />
      <div className="lyrics-bar">
        <button className="mini-btn xs" onClick={() => update({ fontSize: Math.max(11, lyrics.fontSize - 1) })} type="button" title="글자 작게">
          A−
        </button>
        <span className="font-size">{lyrics.fontSize}px</span>
        <button className="mini-btn xs" onClick={() => update({ fontSize: Math.min(28, lyrics.fontSize + 1) })} type="button" title="글자 크게">
          A+
        </button>
        <label className="check-line tiny">
          <input
            type="checkbox"
            checked={lyrics.autoScroll}
            onChange={(e) => update({ autoScroll: e.target.checked })}
          />
          자동 스크롤
        </label>
      </div>

      {lyrics.mode === 'edit' ? (
        <>
          <div className="tag-row">
            {['Verse', 'Chorus', 'Bridge', 'Outro'].map((t) => (
              <button key={t} className="tag-btn" onClick={() => insertTag(t)} type="button">
                [{t}]
              </button>
            ))}
          </div>
          <div className="lyrics-editor">
            <textarea
              ref={textRef}
              value={lyrics.text}
              onChange={(e) => update({ text: e.target.value })}
              style={{ fontSize: lyrics.fontSize }}
              placeholder={'[Verse]\n가사를 입력하세요…\n[Chorus]\n녹음하면서 바로 고칠 수 있습니다.'}
              spellCheck={false}
            />
          </div>
        </>
      ) : (
        <div className="lyrics-view" ref={areaRef} style={{ fontSize: lyrics.fontSize }}>
          {lines.map((line, i) => {
            const isTag = /^\s*\[.+\]\s*$/.test(line);
            const active = i === activeIndex && (state.isPlaying || state.isRecording);
            return (
              <div
                key={i}
                data-line={i}
                className={`lyric-line ${isTag ? 'tag' : ''} ${active ? 'active' : ''} ${i === activeIndex ? 'current' : ''}`}
                onClick={() => actions.setPlayhead(((i + 0.5) / lines.length) * state.length)}
                title="클릭하면 이 위치로 이동"
              >
                {line || ' '}
              </div>
            );
          })}
          <div className="lyrics-foot">
            {state.isRecording ? '● 녹음 중 · 가사가 재생 위치를 따라갑니다' : state.isPlaying ? '재생 위치를 따라가는 중' : '재생하거나 녹음하면 현재 줄이 강조됩니다'}
          </div>
        </div>
      )}
    </section>
  );
}

function LibraryPanel() {
  const state = useStudio();
  const [playing, setPlaying] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const togglePlay = (item: ExportItem) => {
    if (!audioRef.current) audioRef.current = new Audio();
    const a = audioRef.current;
    if (playing === item.id) {
      a.pause();
      setPlaying(null);
      return;
    }
    a.src = item.url;
    a.onended = () => setPlaying(null);
    void a.play();
    setPlaying(item.id);
  };

  const download = (item: ExportItem) => {
    const a = document.createElement('a');
    a.href = item.url;
    a.download = `${item.name}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <section className="panel library-panel">
      <SectionTitle
        title="저장된 파일"
        en="BOUNCE"
        right={<span className="count-chip">{state.library.length}</span>}
      />
      <div className="render-buttons">
        <button
          className="render-btn primary"
          onClick={() => void actions.renderLibrary('master')}
          disabled={state.rendering.running}
          type="button"
        >
          <b>{state.rendering.running && state.rendering.mode === 'master' ? '렌더링 중…' : '마스터링 WAV 저장'}</b>
          <em>프리마스터 체인 · {state.master.targetLufs.toFixed(1)} LUFS 포함</em>
        </button>
        <button
          className="render-btn"
          onClick={() => void actions.renderLibrary('mix')}
          disabled={state.rendering.running}
          type="button"
        >
          <b>{state.rendering.running && state.rendering.mode === 'mix' ? '렌더링 중…' : '믹스다운 (믹싱 전)'}</b>
          <em>가공 없는 원본 합본</em>
        </button>
      </div>
      {state.rendering.running && (
        <div className="render-progress">
          <div style={{ width: `${Math.round(state.rendering.progress * 100)}%` }} />
        </div>
      )}

      <CoverArchiveMini />

      <div className="library-list">
        {state.library.length === 0 && (
          <div className="empty-block">
            <span className="empty-icon">⬇</span>
            <b>저장된 WAV가 없습니다</b>
            <span>위 버튼으로 OfflineAudioContext 믹스다운을 실행하면 여기에 쌓입니다.</span>
          </div>
        )}
        {state.library.map((item) => (
          <div className={`lib-item ${item.mode}`} key={item.id}>
            <div className="lib-top">
              <span className={`mode-badge ${item.mode}`}>{item.mode === 'master' ? 'MASTER' : 'MIX'}</span>
              <span className="engine-badge">{item.engine === 'builtin' ? '내장 DSP' : item.engine === 'euphona' ? 'Euphona' : 'Tonn'}</span>
              <span className="lib-time">{new Date(item.createdAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            {editing === item.id ? (
              <input
                className="lib-name-input"
                value={draft}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => {
                  actions.renameExport(item.id, draft);
                  setEditing(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setEditing(null);
                }}
              />
            ) : (
              <div
                className="lib-name"
                title="더블클릭하여 이름 변경"
                onDoubleClick={() => {
                  setEditing(item.id);
                  setDraft(item.name);
                }}
              >
                {item.name}
              </div>
            )}
            <div className="lib-meta">
              <span>{formatTime(item.duration, false)}</span>
              <span>{formatBytes(item.size)}</span>
              {item.lufs !== null && <span>{item.lufs.toFixed(1)} LUFS</span>}
              {item.peakDb !== null && <span>{item.peakDb.toFixed(1)} dBFS</span>}
            </div>
            <div className="lib-actions">
              <button className={`mini-btn xs ${playing === item.id ? 'on' : ''}`} onClick={() => togglePlay(item)} type="button">
                {playing === item.id ? '❚❚' : '▶'}
              </button>
              <button className="mini-btn xs" onClick={() => download(item)} type="button" title="다운로드">
                ⬇
              </button>
              <button
                className="mini-btn xs"
                onClick={() => {
                  setEditing(item.id);
                  setDraft(item.name);
                }}
                type="button"
                title="이름 변경"
              >
                ✎
              </button>
              <button className="mini-btn xs danger" onClick={() => actions.deleteExport(item.id)} type="button" title="삭제">
                🗑
              </button>
            </div>
          </div>
        ))}
      </div>
      <p className="hint-text foot-note">WAV는 이 브라우저 세션에 보관됩니다. 다운로드로 영구 저장하세요.</p>
    </section>
  );
}
