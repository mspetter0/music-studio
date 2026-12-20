import { useEffect, useState } from 'react';
import { actions, useStudio } from '../store';
import { API_MODE_LABEL, maskKey, type ApiMode, type ApiSettings } from '../audio/externalApi';
import { Modal } from './ui';

const MODE_INFO: Record<ApiMode, { title: string; desc: string; badge: string }> = {
  builtin: {
    title: '무료 내장 DSP 엔진',
    desc: '브라우저 안에서 음정 보정 · EQ · 컴프 · 리버브 · 리미터를 직접 처리합니다. 키가 필요 없고 오디오가 외부로 나가지 않습니다.',
    badge: '기본',
  },
  euphona: {
    title: 'Euphona API',
    desc: '잡음 제거 · 보컬 튜닝 · 마스터링을 비동기 job으로 처리합니다. eu_test_ / eu_live_ 키를 사용합니다.',
    badge: '유료 · 키 필요',
  },
  roex: {
    title: 'RoEx Tonn API',
    desc: '보컬+MR 자동 믹싱과 마스터링을 처리합니다. 공개 오디오 URL을 입력해야 하며 X-API-Key를 사용합니다.',
    badge: '유료 · 키 필요',
  },
};

export function ApiModal() {
  const state = useStudio();
  const [draft, setDraft] = useState<ApiSettings>(state.api);
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    if (state.apiOpen) {
      setDraft(state.api);
      setShowKey(false);
    }
  }, [state.apiOpen, state.api]);

  const set = (patch: Partial<ApiSettings>) => setDraft((d) => ({ ...d, ...patch }));
  const save = () => {
    actions.saveApi(draft);
    actions.setApiOpen(false);
    actions.toast(`${API_MODE_LABEL[draft.mode]} 설정을 저장했습니다.`, 'ok');
  };

  return (
    <Modal
      open={state.apiOpen}
      onClose={() => actions.setApiOpen(false)}
      title="AI API 연결 설정"
      subtitle="실제 AI 오디오 엔진의 키를 넣어 두면 마스터링을 외부 엔진으로 실행할 수 있습니다. 키는 이 브라우저(localStorage)에만 저장됩니다."
      width={620}
    >
      <div className="mode-cards">
        {(Object.keys(MODE_INFO) as ApiMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            className={`mode-card ${draft.mode === mode ? 'on' : ''}`}
            onClick={() => set({ mode })}
          >
            <div className="mode-card-top">
              <span className="radio-dot" />
              <b>{MODE_INFO[mode].title}</b>
              <span className={`mode-badge2 ${mode}`}>{MODE_INFO[mode].badge}</span>
            </div>
            <p>{MODE_INFO[mode].desc}</p>
          </button>
        ))}
      </div>

      <div className="api-form">
        <div className="api-field">
          <label>
            Euphona API 키
            <span className="field-hint">Authorization: Bearer · euphonaai.com/developers</span>
          </label>
          <div className="key-row">
            <input
              type={showKey ? 'text' : 'password'}
              value={draft.euphonaKey}
              placeholder="eu_test_… 또는 eu_live_…"
              onChange={(e) => set({ euphonaKey: e.target.value.trim() })}
              autoComplete="off"
              spellCheck={false}
            />
            <button className="mini-btn xs" type="button" onClick={() => setShowKey((v) => !v)}>
              {showKey ? '숨김' : '보기'}
            </button>
          </div>
          {draft.euphonaKey && <span className="masked">{maskKey(draft.euphonaKey)}</span>}
        </div>
        <div className="api-field">
          <label>
            Euphona Base URL
            <span className="field-hint">기본값 https://api.euphonaai.com/v1</span>
          </label>
          <input
            value={draft.euphonaBase}
            onChange={(e) => set({ euphonaBase: e.target.value.trim() })}
            spellCheck={false}
          />
        </div>
        <div className="api-field">
          <label>
            RoEx Tonn API 키
            <span className="field-hint">X-API-Key · tonn-portal.roexaudio.com</span>
          </label>
          <div className="key-row">
            <input
              type={showKey ? 'text' : 'password'}
              value={draft.roexKey}
              placeholder="Tonn 대시보드에서 발급받은 키"
              onChange={(e) => set({ roexKey: e.target.value.trim() })}
              autoComplete="off"
              spellCheck={false}
            />
            <button className="mini-btn xs" type="button" onClick={() => setShowKey((v) => !v)}>
              {showKey ? '숨김' : '보기'}
            </button>
          </div>
          {draft.roexKey && <span className="masked">{maskKey(draft.roexKey)}</span>}
        </div>
        <div className="api-field">
          <label>
            Tonn Base URL
            <span className="field-hint">기본값 https://tonn.roexaudio.com</span>
          </label>
          <input value={draft.roexBase} onChange={(e) => set({ roexBase: e.target.value.trim() })} spellCheck={false} />
        </div>
        <div className="api-field">
          <label>
            Tonn용 공개 오디오 URL
            <span className="field-hint">Tonn은 업로드 대신 공개 URL을 요구합니다</span>
          </label>
          <input
            value={draft.roexTrackUrl}
            placeholder="https://…/mix.wav"
            onChange={(e) => set({ roexTrackUrl: e.target.value.trim() })}
            spellCheck={false}
          />
        </div>
        <div className="api-field">
          <label>
            Tonn 장르 프리셋
            <span className="field-hint">musicalStyle</span>
          </label>
          <select value={draft.roexStyle} onChange={(e) => set({ roexStyle: e.target.value })}>
            {['K_POP', 'POP', 'ROCK_INDIE', 'ACOUSTIC', 'HIPHOP_GRIME', 'ELECTRONIC', 'LO_FI', 'JAZZ', 'CINEMATIC'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="api-guide">
        <b>연결 안내</b>
        <ul>
          <li>Euphona: POST /files → 서명 업로드 → POST /masters → GET /jobs/&#123;id&#125; 폴링 → 결과 WAV 다운로드.</li>
          <li>RoEx Tonn: POST /masteringpreview → POST /retrievefinalmaster (유료 크레딧 차감). 개발용 키는 시뮬레이션 결과만 돌려줍니다.</li>
          <li>브라우저에서 직접 호출하므로 공급자가 CORS를 허용하지 않으면 서버 프록시가 필요합니다. 실패하면 내장 엔진으로 계속 작업할 수 있습니다.</li>
          <li>키가 비어 있으면 자동으로 무료 내장 DSP 엔진으로 동작합니다.</li>
        </ul>
      </div>

      <div className="modal-actions">
        <button className="mini-btn" onClick={() => void actions.testApi()} type="button">
          연결 테스트
        </button>
        <div className="grow" />
        <button className="mini-btn" onClick={() => actions.setApiOpen(false)} type="button">
          취소
        </button>
        <button className="mini-btn solid" onClick={save} type="button">
          저장
        </button>
      </div>
    </Modal>
  );
}

export function HelpModal() {
  const state = useStudio();
  return (
    <Modal
      open={state.helpOpen}
      onClose={() => actions.setHelpOpen(false)}
      title="STUDIO 4 사용법"
      subtitle="왼쪽 1번부터 오른쪽 4번까지 순서대로 따라가면 한 곡이 완성됩니다."
      width={560}
    >
      <ol className="help-steps">
        <li>
          <b>1 · 소스와 녹음</b> — MR은 <em>MR로 불러오기</em>, 이미 녹음해 둔 보컬 파일은 <em>보컬로 불러오기</em>로
          올립니다(샘플 MR 생성·가상 마이크·가상 악기도 가능). MR/VOX는 트랙 헤더 버튼으로 언제든 바꿀 수 있습니다.
          <br />
          <b>외부 마이크</b> — 마이크를 고르고 <em>레벨 확인</em>으로 입력을 보면서 <em>입력 게인</em>을 맞춥니다.
          피크 미터에 <em>CLIP</em>이 켜지면 입력이 너무 큰 것이니 게인을 낮추거나 <em>자동 게인</em>을 누르세요.
          <em>스튜디오 마이크 모드</em>는 통화용 잡음 처리를 꺼서 외부 마이크 소리를 원음 그대로 담습니다.
          <br />
          <b>MR 검색</b> — 곡 제목을 넣으면 노래방·MR 반주를 찾아 줍니다. 유튜브 결과는 공식 플레이어로 재생되고{' '}
          <em>이 반주에 맞춰 녹음</em>으로 목소리만 테이크에 담깁니다(반주는 믹스에 포함되지 않음). <em>무료 반주 파일</em> 탭의
          CC 음원은 내려받아 <em>MR 트랙</em>에 바로 들어가 분석·튠·믹싱까지 쓸 수 있습니다.
          <br />
          <b>원곡 → 반주(MR)</b> — 이미 가진 원곡 음원(MP3·WAV…)을 올리고 강도를 골라 <em>반주(MR) 분리 실행</em>을
          누르면, 브라우저 안에서 가운데 보컬을 지운 반주가 만들어져 MR 트랙에 들어갑니다. 원곡과 분리된 MR을 번갈아
          들어보고 <em>MR WAV 다운로드</em>로 받을 수 있습니다(좌우 차분 방식이라 넓게 퍼진 코러스·리버브는 일부 남습니다).
        </li>
        <li>
          <b>2 · 트랙과 파형</b> — 파형을 끌어 이동하고, 양 끝을 끌어 자릅니다(Trim). 재생 헤드를 두고{' '}
          <em>나누기</em>로 구간을 분할하세요. 클립을 고르면 <em>🎹 멜로다인 튠 에디터</em>를 바로 열 수 있습니다.
        </li>
        <li>
          <b>3 · 믹싱과 마스터링</b> — 보컬/MR 밸런스, 노이즈 게이트, 3밴드 EQ, 컴프레서, 리버브를 조정한 뒤{' '}
          <em>AI 자동 수정</em>으로 음정·톤·라우드니스를 한 번에 맞춥니다. BEFORE/AFTER로 비교하세요.
          <br />
          <b>🎹 멜로다인 튠 에디터</b> — <em>수동 음정</em> 탭에서 열고, 피아노 롤의 음절 블록을 위/아래로 끌어 음정을,
          더블클릭해 정음 스냅, 양 끝을 끌어 음절 길이를 맞춥니다. 바꾼 음정은 재생과 WAV 저장에 그대로 반영됩니다.
        </li>
        <li>
          <b>4 · 가사와 저장</b> — 가사를 적어 두고 녹음 중에 따라가며 보고, 마지막으로{' '}
          <em>마스터링 WAV 저장</em>을 누르면 파일 보관함에 쌓입니다.
        </li>
      </ol>
      <div className="help-tips">
        <span>Space 재생/정지 · R 녹음 · Delete 선택 클립 삭제</span>
        <span>모든 처리는 브라우저 안에서 실행되며 서버로 오디오를 보내지 않습니다(외부 AI 엔진 선택 시 제외).</span>
      </div>
    </Modal>
  );
}
