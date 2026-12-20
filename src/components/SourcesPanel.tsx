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
        <MrAnalysisCard />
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

      <section className="panel mic-panel" data-test="mic-panel">
        <SectionTitle
          title="마이크 녹음"
          en="RECORD"
          right={
            <span className="count-chip">
              {state.micInfo ? `${(state.micInfo.sampleRate / 1000).toFixed(1)}k` : 'MIC'}
            </span>
          }
        />
        <div className="mic-device-row">
          <select
            className="mic-select"
            data-test="mic-device"
            value={state.micDeviceId}
            onChange={(e) => void actions.setMicDevice(e.target.value)}
            title="녹음할 마이크 (외부 마이크·오디오 인터페이스)"
          >
            <option value="">시스템 기본 마이크</option>
            {state.micDevices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </select>
          <button
            className="mini-btn xs"
            type="button"
            data-test="mic-device-refresh"
            title="마이크 목록 새로고침"
            onClick={() => void actions.refreshMicDevices()}
          >
            ↻
          </button>
        </div>

        <div className="mic-mode-row">
          <Toggle
            on={state.studioMic}
            onChange={(v: boolean) => void actions.setStudioMic(v)}
            small
            testId="mic-mode-toggle"
          />
          <div className="mic-mode-text">
            <b>스튜디오 마이크 모드</b>
            <em>원음 그대로 — 에코 제거 · 노이즈 감쇄 · 자동 볼륨 모두 끔</em>
          </div>
        </div>

        <div className="slider-row">
          <span className="slider-label">입력 게인</span>
          <input
            type="range"
            min={0.2}
            max={2}
            step={0.05}
            value={state.inputGain}
            data-test="input-gain"
            onChange={(e) => actions.setInputGain(Number(e.target.value))}
          />
          <span className="slider-value">{state.inputGain.toFixed(2)}×</span>
        </div>

        <div className="mic-meter-row">
          <InputMeter active={state.isRecording || state.meterOn || state.monitor} />
        </div>
        <div className="row-2">
          <button
            className={`mini-btn ${state.meterOn ? 'on' : ''}`}
            type="button"
            data-test="mic-level-check"
            onClick={() => void actions.openMicForLevel(!state.meterOn)}
          >
            {state.meterOn ? '레벨 확인 끄기' : '레벨 확인'}
          </button>
          <button
            className="mini-btn"
            type="button"
            data-test="mic-auto-gain"
            title="지금 들어오는 소리에 맞춰 게인을 −6dBFS 근처로 맞춥니다"
            onClick={() => void actions.autoInputGain()}
          >
            자동 게인
          </button>
        </div>

        <div className="rec-row">
          <button
            className={`rec-btn ${state.isRecording ? 'on' : ''}`}
            data-test="rec-toggle"
            onClick={() => void actions.toggleRecord()}
            type="button"
          >
            <span className="rec-dot" />
            {state.isRecording ? '정지' : '녹음'}
          </button>
          <div className="rec-status">
            <span className={`status-chip ${state.isRecording ? 'live' : ''}`}>{state.isRecording ? 'REC' : '대기'}</span>
          </div>
        </div>
        <div className="row-2">
          <label className="check-line">
            <input
              type="checkbox"
              checked={state.monitor}
              data-test="monitor-toggle"
              onChange={(e) => actions.setMonitor(e.target.checked)}
            />
            모니터링 (헤드폰 권장)
          </label>
        </div>
        {state.monitor && (
          <p className="hint-text warn-line">
            스피커로 모니터링하면 소리가 마이크로 다시 들어가 하울링이 생깁니다. 헤드폰을 쓰세요.
          </p>
        )}
        <p className="hint-text mic-info-line" data-test="mic-info">
          {state.micInfo
            ? `${state.micInfo.label || '마이크'} · EC ${onOff(state.micInfo.echoCancellation)} · NS ${onOff(
                state.micInfo.noiseSuppression,
              )} · AGC ${onOff(state.micInfo.autoGainControl)} · ${(state.micInfo.sampleRate / 1000).toFixed(1)}kHz · ${
                state.micInfo.channels
              }ch`
            : '마이크를 열면 브라우저가 실제로 적용한 설정을 보여 줍니다.'}
        </p>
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

/** 입력 피크 미터 + CLIP 표시. 리미터 앞단을 재므로 "얼마나 뜨거운지"가 그대로 보인다. */
function MrAnalysisCard() {
  const state = useStudio();
  const a = state.mrAnalysis;
  const scaleKo = a.scale === 'minor' ? '단조' : a.scale === 'major' ? '장조' : '';
  return (
    <div className={`mr-analysis ${a.status}`} data-test="mr-analysis">
      <div className="ma-head">
        <span>
          MR 자동 분석 <em>BPM · KEY · SCALE</em>
        </span>
        <button
          className="mini-btn xs"
          type="button"
          data-test="mr-analysis-run"
          title="MR을 다시 분석해 템포·키·스케일을 찾습니다 (업로드하면 자동 실행)"
          disabled={a.status === 'analyzing'}
          onClick={() => void actions.runMrAnalysis()}
        >
          {a.status === 'analyzing' ? '분석 중…' : '다시 분석'}
        </button>
      </div>
      {a.status === 'done' && (
        <div className="ma-result" data-test="mr-analysis-result">
          <div className="ma-cell">
            <i>TEMPO</i>
            <b>{a.bpm?.toFixed(1)} BPM</b>
            <span>신뢰 {Math.round(a.bpmConfidence * 100)}%</span>
          </div>
          <div className="ma-cell">
            <i>KEY</i>
            <b>
              {a.key} {scaleKo}
            </b>
            <span>신뢰 {Math.round(a.keyConfidence * 100)}%</span>
          </div>
          <div className="ma-cell">
            <i>적용</i>
            <b>{state.grid.double ? `${state.bpm * 2}BPM · 2×` : `${state.bpm}BPM`}</b>
            <span>박자선·메트로놈 연동</span>
          </div>
          <div className="ma-src" title={a.name}>
            {a.name}
          </div>
        </div>
      )}
      {a.status === 'analyzing' && (
        <div className="ma-busy">
          <span className="gp-dot" /> 템포(온셋 자기상관) · 키/스케일(크로마 프로필) 분석 중…
        </div>
      )}
      {a.status === 'idle' && <p className="hint-text">MR을 업로드하면 템포(BPM)·키·스케일을 자동으로 분석해 박자선과 보컬 튠 키에 바로 적용합니다.</p>}
      {a.status === 'error' && <p className="hint-text warn-line">MR 분석에 실패했습니다. 다른 MR로 다시 시도해 보세요.</p>}
    </div>
  );
}

function InputMeter({ active }: { active: boolean }) {
  const [db, setDb] = useState(-120);
  const [peakDb, setPeakDb] = useState(-120);
  const [clip, setClip] = useState(false);
  useEffect(() => {
    if (!active) {
      setDb(-120);
      setPeakDb(-120);
      setClip(false);
      return;
    }
    let alive = true;
    const id = window.setInterval(() => {
      if (!alive) return;
      const read = engine.getInputPeak();
      setDb(read.db);
      setPeakDb((prev) => Math.max(read.peak > 0 ? 20 * Math.log10(read.peak) : -120, prev - 1.2));
      setClip(read.clipped); // 리미터 앞단이 ±1.0을 넘었는지(엔진이 래치, 누르면 해제)
    }, 80);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [active]);
  const norm = (v: number) => Math.max(0, Math.min(1, (v + 60) / 60));
  return (
    <div className="mic-meter-wrap">
      <Meter value={norm(db)} peak={norm(peakDb)} height={9} color="#f472b6" warnAt={0.78} />
      <div className="mic-meter-foot">
        <span className={`mic-db ${db > -3 ? 'hot' : ''}`} data-test="input-peak-db">
          {db <= -119 ? '—' : `${db.toFixed(1)} dB`}
        </span>
        <button
          type="button"
          className={`clip-badge ${clip ? 'on' : ''}`}
          data-test="clip-badge"
          title={clip ? '입력이 0dBFS를 넘었습니다 — 게인을 낮추세요 (누르면 초기화)' : '클리핑 없음'}
          onClick={() => {
            engine.resetInputClip();
            setClip(false);
            setPeakDb(-120);
          }}
        >
          {clip ? 'CLIP' : 'OK'}
        </button>
      </div>
      {clip && (
        <p className="hint-text warn-line">
          입력이 0dBFS를 넘었습니다 — 게인을 낮추거나 [자동 게인]을 누르면 테이크가 깨지지 않습니다.
        </p>
      )}
    </div>
  );
}

function onOff(v: boolean | null): string {
  if (v === null) return '?';
  return v ? 'ON' : 'OFF';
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
