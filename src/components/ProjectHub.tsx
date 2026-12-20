import { useState } from 'react';
import { actions, useStudio } from '../store';
import type { ProjectMeta } from '../types';

const SCALE_KO: Record<string, string> = { major: '장조', minor: '단조', pentatonic: '펜타토닉' };

function fmtWhen(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Project hub: closing a project returns here instead of ending the app, so the next song can be
 * opened straight away. Projects of the current session keep their audio buffers (in memory);
 * after a page reload the list stays but only metadata survives.
 */
export function ProjectHub() {
  const state = useStudio();
  const [newName, setNewName] = useState('');
  const [rename, setRename] = useState(state.currentProjectName);
  const projects = state.projects;
  const clips = state.tracks.reduce((n, t) => n + t.clips.length, 0);
  const current = projects.find((p) => p.id === state.currentProjectId);

  const commitRename = () => {
    if (rename.trim() && rename.trim() !== state.currentProjectName) actions.renameProject(rename.trim());
  };

  return (
    <main className="hub" data-test="project-hub">
      <header className="hub-head">
        <div className="hub-title">
          <span className="hub-ico">🗂</span>
          <div>
            <h1>프로젝트 허브</h1>
            <p>작업을 닫아도 앱을 끄지 않고 프로젝트 목록에서 다음 곡을 바로 엽니다 · 오디오는 이 세션 메모리에 보관</p>
          </div>
        </div>
        <div className="hub-head-actions">
          <button className="mini-btn solid" type="button" data-test="hub-resume" onClick={() => actions.openProject(state.currentProjectId)}>
            ▶ 현재 작업으로 돌아가기
          </button>
        </div>
      </header>

      <section className="hub-current" data-test="hub-current">
        <div className="hub-current-top">
          <span className="hub-badge live">작업 중</span>
          <input
            className="hub-name-input"
            value={rename}
            data-test="hub-rename"
            aria-label="현재 프로젝트 이름"
            onChange={(e) => setRename(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </div>
        <div className="hub-stats">
          <span>
            <i>트랙</i>
            <b>{state.tracks.length}</b>
          </span>
          <span>
            <i>클립</i>
            <b>{clips}</b>
          </span>
          <span>
            <i>BPM</i>
            <b>{state.bpm}</b>
          </span>
          <span>
            <i>키</i>
            <b>
              {state.master.pitch.key} {SCALE_KO[state.master.pitch.scale] ?? state.master.pitch.scale}
            </b>
          </span>
          <span>
            <i>마지막 편집</i>
            <b>{current ? fmtWhen(current.updatedAt) : '—'}</b>
          </span>
        </div>
        <div className="hub-current-actions">
          <button className="mini-btn" type="button" data-test="hub-close" onClick={() => actions.openHub()}>
            작업 닫기 (허브로 보관)
          </button>
          <button
            className="mini-btn"
            type="button"
            onClick={() => {
              setRename(state.currentProjectName);
              commitRename();
            }}
            title="이름 저장"
          >
            이름 저장
          </button>
        </div>
      </section>

      <section className="hub-new" data-test="hub-new-box">
        <div className="hub-new-title">새 작업 시작</div>
        <div className="hub-new-row">
          <input
            className="hub-new-input"
            placeholder="새 프로젝트 이름 (비워 두면 자동)"
            value={newName}
            data-test="hub-new-name"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                actions.newProject(newName || undefined);
                setNewName('');
              }
            }}
          />
          <button
            className="mini-btn solid"
            type="button"
            data-test="hub-new"
            onClick={() => {
              actions.newProject(newName || undefined);
              setNewName('');
            }}
          >
            ＋ 새 프로젝트
          </button>
        </div>
        <p className="hint-text">
          새 프로젝트를 만들면 지금 작업은 허브에 자동 보관되고, 빈 타임라인(샘플 MR·가상 마이크로 바로 시작)이 열립니다.
        </p>
      </section>

      <section className="hub-list" data-test="hub-list">
        <div className="hub-list-title">
          프로젝트 목록 <em>{projects.length}</em>
        </div>
        <div className="hub-cards">
          {projects.map((p: ProjectMeta) => {
            const isCurrent = p.id === state.currentProjectId;
            return (
              <article className={`hub-card ${isCurrent ? 'current' : ''}`} key={p.id} data-test="hub-card">
                <div className="hub-card-top">
                  <span className={`hub-badge ${isCurrent ? 'live' : ''}`}>{isCurrent ? '작업 중' : '보관됨'}</span>
                  <span className="hub-card-when">{fmtWhen(p.updatedAt)}</span>
                </div>
                <div className="hub-card-name">{p.name}</div>
                <div className="hub-card-meta">
                  {p.tracks}트랙 · {p.clips}클립 · {p.bpm}BPM · {p.key} {SCALE_KO[p.scale] ?? p.scale}
                </div>
                <div className="hub-card-actions">
                  <button
                    className="mini-btn xs solid"
                    type="button"
                    data-test={isCurrent ? 'hub-open-current' : 'hub-open-project'}
                    onClick={() => actions.openProject(p.id)}
                  >
                    {isCurrent ? '▶ 계속하기' : '열기'}
                  </button>
                  <button
                    className="mini-btn xs danger"
                    type="button"
                    data-test="hub-delete-project"
                    disabled={projects.length <= 1 && isCurrent}
                    onClick={() => actions.deleteProject(p.id)}
                  >
                    삭제
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </main>
  );
}
