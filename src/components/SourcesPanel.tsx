import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { actions, selectTakes, useStudio } from '../store';
import { engine } from '../audio/engine';
import { formatTime } from '../audio/wav';
import { patternLabels, patternShape } from '../audio/synth';
import { Meter, SectionTitle, Seg, Toggle } from './ui';
import { MrPanel } from './MrPanel';
import { VocalRemovePanel } from './VocalRemovePanel';
import type { InstrumentKind } from '../types';

export function SourcesPanel() {
  const state = useStudio();
  const takes = selectTakes(state);
  const mrRef = useRef<HTMLInputElement>(null);
  const voxRef = useRef<HTMLInputElement>(null);
  const [uploadKind, setUploadKind] = useState<'mr' | 'vocal'>('mr');
  const [dragging, setDragging] = useState(false);

  // one hidden input per destination: the destination never depends on state that may still be
  // pending while the native file dialog is open
  const pickFile = (kind: 'mr' | 'vocal') => {
    // paint the destination chip synchronously, then open the picker inside the same user
    // gesture (a delayed click would lose the activation and the dialog would not open)
    flushSync(() => setUploadKind(kind));
    (kind === 'vocal' ? voxRef : mrRef).current?.click();
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files?.length) void actions.uploadFiles(e.dataTransfer.files, uploadKind);
  };

  return (
    <div className="col-body">
      <MrPanel />

      <VocalRemovePanel />

      <section className="panel">
        <SectionTitle
          title="오디오 불러오기"
          en="IMPORT · MR / VOCAL"
          right={
            <button className="mini-btn" onClick={() => pickFile(uploadKind)} type="button" data-test="upload-button">
              업로드
            </button>
          }
        />
        <div className="upload-kind" role="group" aria-label="불러올 트랙 종류">
          <button
            type="button"
            className={`upload-kind-btn ${uploadKind === 'mr' ? 'on' : ''}`}
            data-test="upload-mr"
            onClick={() => pickFile('mr')}
          >
            <b>MR로 불러오기</b>
            <em>반주 · 악기</em>
          </button>
          <button
            type="button"
            className={`upload-kind-btn vocal ${uploadKind === 'vocal' ? 'on' : ''}`}
            data-test="upload-vocal"
            onClick={() => pickFile('vocal')}
          >
            <b>보컬로 불러오기</b>
            <em>기존 보컬 녹음 파일</em>
          </button>
        </div>
        <div
          className={`dropzone ${dragging ? 'drag' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => pickFile(uploadKind)}
          role="button"
          tabIndex={0}
        >
          <div className="drop-icon">⇪</div>
          <div className="drop-main">오디오 파일을 끌어다 놓기</div>
          <div className="drop-sub">
            MP3 · WAV · M4A · AAC · FLAC · {uploadKind === 'vocal' ? '보컬 트랙에 추가' : 'MR 트랙에 추가'}
          </div>
          <input
            ref={mrRef}
            type="file"
            accept="audio/*"
            multiple
            hidden
            data-test="file-input"
            onChange={(e) => {
              if (e.target.files) void actions.uploadFiles(e.target.files, 'mr');
              e.target.value = '';
            }}
          />
          <input
            ref={voxRef}
            type="file"
            accept="audio/*"
            multiple
            hidden
            data-test="file-input-vocal"
            onChange={(e) => {
              if (e.target.files) void actions.uploadFiles(e.target.files, 'vocal');
              e.target.value = '';
            }}
          />
        </div>
        <p className="hint-text">
          이미 녹음해 둔 보컬 WAV·MP3도 <b>보컬로 불러오기</b>로 올리면 2번 편집 · 3번 믹싱·마스터링과
          🎹 튠 에디터에서 그대로 튜닝할 수 있습니다. 잘못 올렸다면 트랙 헤더의 <b>MR/VOX</b> 버튼으로 바꿀 수 있어요.
        </p>
        <div className="row-2">
          <button className="mini-btn solid" onClick={() => void actions.generateSampleMR()} type="button">
            샘플 MR 생성
          </button>
          <button className="mini-btn" onClick={() => actions.addTestAudio()} type="button">
            테스트 오디오
          </button>
        </div>
        <div className="asset-list">
          {state.assets.length === 0 && <div className="empty-note">아직 불러온 파일이 없습니다.</div>}
          {state.assets.map((a) => (
            <div className="asset-item" key={a.id}>
              <button
                className="mini-play"
                title="미리 듣기"
                onClick={() => void engine.previewBuffer(a.bufferId)}
                type="button"
              >
                ▶
              </button>
              <div className="asset-meta">
                <span className="asset-name" title={a.name}>
                  {a.name}
                </span>
                <span className="asset-sub">
                  {a.kind === 'mr' ? 'MR' : a.kind === 'test' ? 'TEST' : 'FILE'} · {formatTime(a.duration, false)} ·{' '}
                  {(a.sampleRate / 1000).toFixed(1)}k
                </span>
              </div>
              <button
                className="mini-btn xs"
                title="재생 헤드 위치에 트랙으로 추가"
                onClick={() => actions.addAssetToTimeline(a.bufferId, a.kind === 'test' ? 'test' : 'mr', a.name)}
                type="button"
              >
                ＋
              </button>
              <button
                className="mini-btn xs vox"
                title="보컬 트랙으로 추가 (튠·믹싱·마스터링)"
                data-test="asset-add-vocal"
                onClick={() => actions.addAssetToTimeline(a.bufferId, 'vocal', a.name)}
                type="button"
              >
                VOX
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <SectionTitle title="마이크 녹음" en="RECORD" />
        <div className="rec-row">
          <button
            className={`rec-btn ${state.isRecording ? 'on' : ''}`}
            onClick={() => void actions.toggleRecord()}
            type="button"
          >
            <span className="rec-dot" />
            {state.isRecording ? '정지' : '녹음'}
          </button>
          <div className="rec-status">
            <span className={`status-chip ${state.isRecording ? 'live' : ''}`}>{state.isRecording ? 'REC' : '대기'}</span>
            <InputMeter active={state.isRecording || state.monitor} />
          </div>
        </div>
        <div className="row-2">
          <label className="check-line">
            <input
              type="checkbox"
              checked={state.monitor}
              onChange={(e) => actions.setMonitor(e.target.checked)}
            />
            모니터링 (헤드폰 권장)
          </label>
        </div>
        <button className="mini-btn wide" onClick={() => actions.recordVirtualTake()} type="button">
          가상 마이크로 테이크 만들기 (음정 드리프트 포함)
        </button>
        <p className="hint-text">
          실제 마이크가 없거나 권한이 막혀도 가상 테이크로 믹싱·보정 전 과정을 시험할 수 있습니다.
        </p>
      </section>

      <section className="panel">
        <SectionTitle
          title="메트로놈"
          en="CLICK"
          right={<Toggle on={state.metronome} onChange={() => actions.toggleMetronome()} small />}
        />
        <div className="slider-row">
          <span className="slider-label">볼륨</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={state.metronomeVolume}
            onChange={(e) => actions.setMetronomeVolume(Number(e.target.value))}
          />
          <span className="slider-value">{Math.round(state.metronomeVolume * 100)}</span>
        </div>
        <div className="hint-text">BPM {state.bpm} · {state.beatsPerBar}/4 박자 · 상단 BPM에서 조절</div>
      </section>

      <section className="panel">
        <SectionTitle title="테이크 순서" en="TAKES" right={<span className="count-chip">{takes.length}</span>} />
        <div className="take-list">
          {takes.length === 0 && <div className="empty-note">녹음한 테이크가 없습니다.</div>}
          {takes.map((t, i) => (
            <div
              className={`take-item ${state.selectedClipId === t.clip.id ? 'sel' : ''}`}
              key={t.clip.id}
              onClick={() => actions.selectClip(t.track.id, t.clip.id)}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('text/take', t.clip.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const from = e.dataTransfer.getData('text/take');
                if (!from || from === t.clip.id) return;
                const fromIdx = takes.findIndex((x) => x.clip.id === from);
                const dir = fromIdx < i ? 1 : -1;
                for (let k = fromIdx; k !== i; k += dir) actions.moveTake(takes[k].clip.id, dir as -1 | 1);
              }}
            >
              <span className="take-layer">L{t.clip.layer + 1}</span>
              <div className="take-meta">
                <span className="take-name">{t.clip.name}</span>
                <span className="take-sub">
                  {formatTime(t.clip.duration, false)} · 시작 {formatTime(t.clip.start)}
                </span>
              </div>
              <div className="take-order">
                <button
                  className="mini-btn xs"
                  disabled={i === 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.moveTake(t.clip.id, -1);
                  }}
                  type="button"
                >
                  ▲
                </button>
                <button
                  className="mini-btn xs"
                  disabled={i === takes.length - 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.moveTake(t.clip.id, 1);
                  }}
                  type="button"
                >
                  ▼
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <VirtualInstrument />
    </div>
  );
}

function InputMeter({ active }: { active: boolean }) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (!active) {
      setLevel(0);
      return;
    }
    let alive = true;
    const id = window.setInterval(() => {
      if (alive) setLevel(engine.getInputLevel());
    }, 90);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [active]);
  return <Meter value={level} height={7} color="#f472b6" />;
}

function VirtualInstrument() {
  const state = useStudio();
  const { pattern } = state;
  const shape = patternShape(pattern.instrument);
  const labels = patternLabels(pattern.instrument, state.master.pitch.key, state.master.pitch.scale);

  return (
    <section className="panel">
      <SectionTitle title="가상 악기" en="VIRTUAL INSTRUMENT" />
      <Seg
        options={[
          { value: 'piano', label: '피아노' },
          { value: 'pad', label: '신스 패드' },
          { value: 'drums', label: '드럼' },
        ]}
        value={pattern.instrument}
        onChange={(v: InstrumentKind) => actions.setPatternInstrument(v)}
      />
      <div className={`pattern ${pattern.instrument}`}>
        {pattern.steps.map((row, r) => (
          <div className="pattern-row" key={r}>
            <span className="pattern-label">{labels[r] ?? `R${r + 1}`}</span>
            <div className="pattern-cells">
              {row.map((on, c) => (
                <button
                  key={c}
                  type="button"
                  className={`cell ${on ? 'on' : ''} ${c % 4 === 0 ? 'beat' : ''}`}
                  onClick={() => actions.togglePatternStep(r, c)}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="pattern-foot">
        <span className="hint-text">{shape.stepLabel}</span>
        <div className="row-2 tight">
          <button className="mini-btn" onClick={() => void actions.previewPattern()} type="button">
            ▶ 미리듣기
          </button>
          <button className="mini-btn solid" onClick={() => actions.addPatternTrack()} type="button">
            트랙에 추가
          </button>
        </div>
      </div>
    </section>
  );
}
