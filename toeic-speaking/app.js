/* =====================================================================
   TOEIC Speaking Mock Test — app
   ===================================================================== */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const pad = (n) => String(n).padStart(2, '0');
  const mmss = (sec) => pad(Math.floor(Math.max(0, sec) / 60)) + ':' + pad(Math.ceil(Math.max(0, sec) % 60));
  const KEY_SETTINGS = 'toeicSpeak.settings.v1';
  const DBG = (name, extra) => { if (window.__TOEIC_DEBUG) (window.__dbg = window.__dbg || []).push(name + (extra ? ' ' + JSON.stringify(extra) : '')); };
  const dbgPhase = () => session ? session.phase : 'none';

  const state = {
    settings: { sound: true, hideQuestions: true },
    tts: { ok: false, voice: null, ready: false },
    mic: { stream: null, status: 'idle', error: null },
    audioCtx: null,
    analyser: null,
    micSource: null,
    waveRaf: 0,
    level: 0,
    practicePart: 1
  };

  let session = null;
  let betweenTimer = null;

  /* ---------------- settings ---------------- */
  try {
    const saved = JSON.parse(localStorage.getItem(KEY_SETTINGS) || '{}');
    Object.assign(state.settings, saved);
  } catch (e) { /* ignore */ }
  function saveSettings() {
    try { localStorage.setItem(KEY_SETTINGS, JSON.stringify(state.settings)); } catch (e) { /* ignore */ }
  }

  /* ---------------- screens ---------------- */
  function showScreen(id) {
    $$('.screen').forEach((el) => el.classList.toggle('is-active', el.id === id));
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  /* ---------------- toast ---------------- */
  let toastTimer = null;
  function toast(msg, ms = 2600) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  /* =====================================================================
     TTS
     ===================================================================== */
  const synth = window.speechSynthesis || null;

  function pickVoice() {
    if (!synth) return;
    const voices = synth.getVoices() || [];
    const en = voices.filter((v) => /^en/i.test(v.lang || ''));
    if (!en.length) return;
    const prefer = [/samantha/i, /aria/i, /jenny/i, /google us english/i, /zira/i, /karen/i, /moira/i, /alex/i, /natural/i];
    let chosen = null;
    for (const re of prefer) { chosen = en.find((v) => re.test(v.name || '')); if (chosen) break; }
    if (!chosen) chosen = en.find((v) => /en[-_]US/i.test(v.lang)) || en[0];
    state.tts.voice = chosen;
    state.tts.ok = true;
  }
  function initTTS() {
    if (!synth) { state.tts.ok = false; return; }
    pickVoice();
    synth.addEventListener?.('voiceschanged', pickVoice);
    setTimeout(pickVoice, 700);
    setTimeout(pickVoice, 1600);
  }
  const ttsOk = () => !!(synth && state.settings.sound && state.tts.ok);

  function stopSpeech() {
    try { synth && synth.cancel(); } catch (e) { /* ignore */ }
  }

  function speak(text, opts = {}) {
    if (!text) { opts.onend && setTimeout(opts.onend, 0); return; }
    if (!synth || !state.settings.sound) { opts.onend && setTimeout(opts.onend, 0); return; }
    if (!state.tts.ok) { opts.onend && setTimeout(opts.onend, 0); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = opts.rate || 0.96;
    u.pitch = 1;
    if (state.tts.voice) u.voice = state.tts.voice;
    let finished = false;
    const done = () => { if (finished) return; finished = true; clearTimeout(guard); opts.onend && opts.onend(); };
    u.onend = done;
    u.onerror = done;
    const budget = opts.timeoutMs || Math.max(2200, text.length * 95);
    const guard = setTimeout(done, budget);
    try { synth.speak(u); } catch (e) { done(); }
  }

  function speakSequence(lines, onend) {
    if (!lines.length) { onend && onend(); return; }
    const [head, ...rest] = lines;
    speak(head, { onend: () => setTimeout(() => speakSequence(rest, onend), 650) });
  }

  /* =====================================================================
     AUDIO: beep + waveform
     ===================================================================== */
  function audioCtx() {
    if (!state.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      state.audioCtx = new Ctx();
    }
    if (state.audioCtx.state === 'suspended') state.audioCtx.resume().catch(() => {});
    return state.audioCtx;
  }

  function beep() {
    const ctx = audioCtx();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1000, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.28, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    } catch (e) { /* ignore */ }
  }

  function tick() {
    const ctx = audioCtx();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(720, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.1, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.1);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.11);
    } catch (e) { /* ignore */ }
  }

  function attachAnalyser() {
    if (state.analyser || !state.mic.stream) return;
    const ctx = audioCtx();
    if (!ctx) return;
    try {
      state.micSource = ctx.createMediaStreamSource(state.mic.stream);
      state.analyser = ctx.createAnalyser();
      state.analyser.fftSize = 1024;
      state.analyser.smoothingTimeConstant = 0.75;
      state.micSource.connect(state.analyser);
    } catch (e) { /* ignore */ }
  }

  function drawWave() {
    const canvas = $('#wave');
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 48;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2d.clearRect(0, 0, w, h);

    const bars = Math.max(24, Math.min(64, Math.floor(w / 5)));
    const gap = 2;
    const bw = (w - gap * (bars - 1)) / bars;
    let data = null;
    if (state.analyser) {
      data = new Uint8Array(state.analyser.frequencyBinCount);
      state.analyser.getByteFrequencyData(data);
    }
    const live = session && session.phase === 'answer';
    const phaseColor = live ? '225,29,72' : '148,163,184';
    for (let i = 0; i < bars; i++) {
      let v = 0;
      if (data && live) {
        const idx = Math.floor((i / bars) * (data.length * 0.55));
        v = data[idx] / 255;
        v = Math.pow(v, 1.15);
      }
      state.level = state.level * 0.82 + v * 0.18;
      const base = live ? 0.08 : 0.05;
      const amp = Math.max(base, state.level * 0.95 + (live ? 0.05 : 0));
      const bh = Math.max(2, amp * (h - 4));
      const x = i * (bw + gap);
      const y = (h - bh) / 2;
      ctx2d.fillStyle = `rgba(${phaseColor},${live ? 0.85 : 0.5})`;
      const r = Math.min(bw / 2, 2);
      roundRect(ctx2d, x, y, bw, bh, r);
      ctx2d.fill();
    }
    state.waveRaf = requestAnimationFrame(drawWave);
  }
  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }
  function startWave() {
    attachAnalyser();
    cancelAnimationFrame(state.waveRaf);
    state.waveRaf = requestAnimationFrame(drawWave);
  }
  function stopWave() {
    /* keep a gentle idle animation running while the exam screen is open */
  }

  /* =====================================================================
     MIC + RECORDER
     ===================================================================== */
  function micSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  async function ensureMic() {
    if (!micSupported()) {
      state.mic.status = 'unsupported';
      return false;
    }
    if (state.mic.stream) { state.mic.status = 'ok'; return true; }
    state.mic.status = 'asking';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      state.mic.stream = stream;
      state.mic.status = 'ok';
      attachAnalyser();
      return true;
    } catch (err) {
      state.mic.status = 'denied';
      state.mic.error = err && err.name;
      return false;
    }
  }

  function pickMime() {
    const cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    return cands.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch (e) { return false; } }) || '';
  }

  function startRec(q) {
    if (!state.mic.stream || !window.MediaRecorder) return;
    try {
      const mime = pickMime();
      const rec = new MediaRecorder(state.mic.stream, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          if (!blob.size) return;
          const key = recordingKey(q);
          if (session && session.recordings[key] && session.recordings[key].url) {
            URL.revokeObjectURL(session.recordings[key].url);
          }
          if (session) session.recordings[key] = { url: URL.createObjectURL(blob), size: blob.size };
        } catch (e) { /* ignore */ }
      };
      rec.start();
      session.rec = rec;
      setMicLive(true);
    } catch (e) {
      setMicLive(false);
    }
  }

  function stopRec() {
    const rec = session && session.rec;
    if (rec && rec.state !== 'inactive') {
      try { rec.stop(); } catch (e) { /* ignore */ }
    }
    if (session) session.rec = null;
    setMicLive(false);
  }

  function releaseMic() {
    try {
      if (state.mic.stream) state.mic.stream.getTracks().forEach((t) => t.stop());
    } catch (e) { /* ignore */ }
    state.mic.stream = null;
    state.analyser = null;
    state.micSource = null;
    state.mic.status = 'idle';
  }

  function recordingKey(q) {
    return (q.setId || 'x') + ':' + q.n;
  }

  function setMicLive(on) {
    const badge = $('#micBadge');
    if (!badge) return;
    badge.classList.toggle('live', !!on);
    badge.textContent = on ? 'REC' : (state.mic.status === 'ok' ? 'MIC' : 'MIC OFF');
  }

  /* =====================================================================
     HOME RENDER
     ===================================================================== */
  function renderHome() {
    const grid = $('#setGrid');
    grid.innerHTML = EXAM_SETS.map((set, i) => `
      <article class="set-card">
        <div class="set-top">
          <span class="set-label">${set.label}</span>
          <span class="set-meta">11문항 · 약 20분</span>
        </div>
        <h3>${set.title}</h3>
        <p class="blurb">${set.blurb}</p>
        <div class="tags">${set.tags.map((t) => `<span>${t}</span>`).join('')}</div>
        <button class="btn primary" data-set="${i}">모의고사 시작</button>
      </article>`).join('');

    const colors = { 1: '#2563eb', 2: '#0d9488', 3: '#b45309', 4: '#7c3aed', 5: '#be123c' };
    const desc = {
      1: '45초 준비 · 45초 낭독',
      2: '45초 준비 · 30초 묘사',
      3: '3초 준비 · 15/15/30초',
      4: '표 45초 · 15/15/30초',
      5: '45초 준비 · 60초 답변'
    };
    $('#partGrid').innerHTML = [1, 2, 3, 4, 5].map((p) => {
      const count = EXAM_SETS.reduce((n, s) => n + s.questions.filter((q) => q.part === p).length, 0);
      const extra = p === 5 ? EXTRA_OPINIONS.length : 0;
      return `
      <button class="part-card" data-part="${p}">
        <span class="part-no">PART ${p}</span>
        <strong>${PART_INFO[p].ko}</strong>
        <em>${desc[p]}</em>
        <span class="count">${count + extra}문항${extra ? ' (보너스 ' + extra + ')' : ''}</span>
        <span class="part-bar"><i style="width:${Math.min(100, (count + extra) / 11 * 100)}%;background:${colors[p]}"></i></span>
      </button>`;
    }).join('');
  }

  /* =====================================================================
     PRACTICE LIST
     ===================================================================== */
  function renderPractice(part) {
    state.practicePart = part;
    const tabs = $('#partTabs');
    tabs.innerHTML = [1, 2, 3, 4, 5].map((p) => {
      const count = EXAM_SETS.reduce((n, s) => n + s.questions.filter((q) => q.part === p).length, 0) + (p === 5 ? EXTRA_OPINIONS.length : 0);
      return `<button class="tab ${p === part ? 'is-on' : ''}" data-tab="${p}" role="tab" aria-selected="${p === part}"><span class="tab-full">Part ${p} ${PART_INFO[p].ko}</span><span class="tab-short">P${p}</span><b>${count}</b></button>`;
    }).join('');

    const rows = [];
    EXAM_SETS.forEach((set) => {
      set.questions.filter((q) => q.part === part).forEach((q) => {
        rows.push({ q, set, extra: false });
      });
    });
    if (part === 5) EXTRA_OPINIONS.forEach((q) => rows.push({ q, set: { id: 'extra', label: '보너스' }, extra: true }));

    $('#practiceList').innerHTML =
      `<p class="practice-intro">문항을 하나 고르면 실제와 같은 타이머로 바로 시작합니다. ${part === 4 ? 'Part 4는 표 읽기 45초부터 시작합니다.' : ''}</p>` +
      rows.map(({ q, set }) => `
        <article class="p-item">
          <span class="p-badge">Q${q.n || ''}</span>
          <div class="p-body">
            <strong>${q.label}</strong>
            <p>${(q.questionText || q.prompt || q.passage || '').slice(0, 92)}…</p>
            <div class="p-meta">
              <span class="tag-mini">${set.label}</span>
              <span class="tag-mini">준비 ${q.prep}초</span>
              <span class="tag-mini">답변 ${q.answer}초</span>
            </div>
          </div>
          <button class="btn ghost sm" data-practice-set="${set.id}" data-practice-q="${q.n || q.id}">연습</button>
        </article>`).join('');
  }

  function findQuestion(setId, qid) {
    if (setId === 'extra') return EXTRA_OPINIONS.find((q) => q.id === qid || String(q.n) === String(qid));
    const set = EXAM_SETS.find((s) => s.id === setId);
    if (!set) return null;
    return set.questions.find((q) => String(q.n) === String(qid)) || null;
  }

  /* =====================================================================
     OVERLAY
     ===================================================================== */
  function openOverlay(html, opts = {}) {
    const ov = $('#overlay');
    const card = $('#overlayCard');
    card.className = 'overlay-card' + (opts.wide ? ' wide' : '');
    card.innerHTML = html;
    ov.hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeOverlay() {
    $('#overlay').hidden = true;
    document.body.style.overflow = '';
  }

  function micLineHTML() {
    if (state.mic.status === 'ok') return '<div class="ov-mic ok"><span class="dot"></span> 마이크 준비됨 · 답변이 문항별로 녹음됩니다</div>';
    if (state.mic.status === 'denied') return '<div class="ov-mic err"><span class="dot"></span> 마이크 권한이 거부되었습니다 · 타이머 모드로 진행됩니다</div>';
    if (state.mic.status === 'unsupported') return '<div class="ov-mic err"><span class="dot"></span> 이 브라우저는 녹음을 지원하지 않습니다 · 타이머 모드로 진행됩니다</div>';
    return '<div class="ov-mic"><span class="dot"></span> 시작을 누르면 마이크 권한을 요청합니다</div>';
  }

  function setIntroHTML(set) {
    return `
      <span class="ov-kicker">${set.label} · 실전 모의고사</span>
      <h3>${set.title}</h3>
      <p class="ov-sub">${set.blurb}</p>
      <ul class="ov-list">
        <li><span class="k">문항</span><span class="v">Q1 – Q11 · 약 20분</span></li>
        <li><span class="k">구성</span><span class="v">낭독 2 · 사진 2 · 듣고 답하기 3 · 표 3 · 의견 1</span></li>
        <li><span class="k">진행</span><span class="v">준비 → 비프음 → 자동 답변 시작</span></li>
      </ul>
      <div class="ov-note">Part 3·4의 질문은 화면에 나오지 않고 음성으로만 재생됩니다. 소리를 켜고 이어폰을 착용하세요. 답변은 문항별로 녹음되어 결과에서 다시 들을 수 있습니다.</div>
      <label class="ov-toggle"><input type="checkbox" id="optHide" ${state.settings.hideQuestions ? 'checked' : ''}> Part 3·4 질문을 화면에 표시하지 않음 (실전 동일)</label>
      ${micLineHTML()}
      <div class="ov-actions">
        <button class="btn ghost" id="ovCancel">취소</button>
        <button class="btn primary" id="ovStart">시작하기</button>
      </div>`;
  }

  function openSetIntro(set) {
    openOverlay(setIntroHTML(set));
    $('#ovCancel').addEventListener('click', () => closeOverlay());
    $('#optHide').addEventListener('change', (e) => { state.settings.hideQuestions = e.target.checked; saveSettings(); });
    $('#ovStart').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '마이크 확인 중…';
      await ensureMic();
      closeOverlay();
      primerSpeech();
      const items = set.questions.map((q) => ({ ...q, setId: set.id, setLabel: set.label }));
      startSession({ mode: 'exam', set, items });
    });
  }

  function primerSpeech() {
    // unlocks speech synthesis on iOS right after the user gesture
    if (!synth || !state.settings.sound) return;
    try {
      const u = new SpeechSynthesisUtterance('This is the TOEIC Speaking mock test.');
      u.lang = 'en-US';
      u.volume = 1;
      if (state.tts.voice) u.voice = state.tts.voice;
      synth.speak(u);
    } catch (e) { /* ignore */ }
  }

  function confirmExit() {
    openOverlay(`
      <span class="ov-kicker">시험 중단</span>
      <h3>지금 나가시겠어요?</h3>
      <p class="ov-sub">진행 중인 시험과 녹음은 저장되지 않습니다.</p>
      <div class="ov-actions">
        <button class="btn ghost" id="exitNo">계속하기</button>
        <button class="btn primary" id="exitYes">나가기</button>
      </div>`);
    $('#exitNo').addEventListener('click', closeOverlay);
    $('#exitYes').addEventListener('click', () => {
      closeOverlay();
      endSession();
      showScreen('screen-home');
    });
  }

  /* =====================================================================
     SESSION
     ===================================================================== */
  function startSession({ mode, set, items }) {
    if (session) endSession();
    session = {
      mode, set, items,
      idx: 0,
      phase: 'idle',
      gen: 0,
      deadline: 0,
      total: 0,
      raf: 0,
      recordings: {},
      answers: {},
      tableRead: {},
      startedAt: performance.now(),
      rec: null,
      autoNext: null
    };
    showScreen('screen-exam');
    startWave();
    $('#btnSkip').disabled = false;
    enterQuestion();
  }

  function endSession() {
    if (!session) return;
    cancelAnimationFrame(session.raf);
    clearTimeout(session.autoNext);
    stopSpeech();
    stopRec();
    cancelAnimationFrame(state.waveRaf);
    state.waveRaf = 0;
    releaseMic();
    session = null;
    closeOverlay();
  }

  function current() {
    return session ? session.items[session.idx] : null;
  }

  function updateChrome(q) {
    if (!session) return;
    $('#qNow').textContent = q.n;
    const chip = $('#partChip');
    chip.textContent = `Part ${q.part} · ${PART_INFO[q.part].ko}`;
    const total = session.items.length;
    const pct = total > 1 ? (session.idx / (total - 1)) * 100 : 100;
    $('#examBar').style.width = Math.min(100, pct) + '%';
  }

  function timerScale() {
    const f = Number(window.__toeicTimerScale);
    return Number.isFinite(f) && f > 0 ? f : 1;
  }

  function startCountdown(phase, seconds, onDone) {
    const s = session;
    if (!s) return;
    s.gen++;
    const gen = s.gen;
    s.phase = phase;
    s.total = seconds;
    const real = Math.max(0.4, seconds * timerScale());
    s.deadline = performance.now() + real * 1000;
    s.onDone = onDone;
    setPanelPhase(phase, q_phaseLabel(phase), q_phaseSub(phase));
    setSkipFor(phase);
    cancelAnimationFrame(s.raf);
    const loop = () => {
      if (!session || session.gen !== gen) return;
      const leftMs = session.deadline - performance.now();
      const left = Math.max(0, leftMs / 1000);
      paintTimer(left, session.total, phase);
      if (leftMs <= 0) {
        session.raf = 0;
        if (onDone) onDone();
        return;
      }
      session.raf = requestAnimationFrame(loop);
    };
    session.raf = requestAnimationFrame(loop);
    paintTimer(real, s.total, phase);
  }

  function q_phaseLabel(phase) {
    return {
      prep: '준비 시간', answer: '답변 시간', table: '표 읽기', listen: '질문 듣기', starting: '답변 시작', between: '다음 문항'
    }[phase] || '준비 시간';
  }
  function q_phaseSub(phase) {
    return { prep: 'PREPARE', answer: 'SPEAK', table: 'READ', listen: 'LISTEN', starting: 'READY', between: 'NEXT' }[phase] || '';
  }

  function setPanelPhase(phase) {
    if (session) session.phase = phase;
    const panel = $('#examPanel');
    panel.dataset.phase = phase;
    $('#phaseLabel').textContent = q_phaseLabel(phase);
    $('#timeSub').textContent = q_phaseSub(phase);
  }

  function setSkipFor(phase) {
    const btn = $('#btnSkip');
    if (phase === 'prep') { btn.textContent = '준비 건너뛰기'; btn.disabled = false; }
    else if (phase === 'table') { btn.textContent = '표 다 읽었어요'; btn.disabled = false; }
    else if (phase === 'listen') { btn.textContent = '질문 건너뛰기'; btn.disabled = false; }
    else if (phase === 'answer') { btn.textContent = '답변 끝내기'; btn.disabled = false; }
    else if (phase === 'starting') { btn.textContent = '잠시만요…'; btn.disabled = true; }
    else { btn.textContent = '다음 문항'; btn.disabled = true; }
  }

  function paintTimer(leftSec, totalSec, phase) {
    const frac = totalSec > 0 ? Math.max(0, Math.min(1, leftSec / totalSec)) : 0;
    const C = 2 * Math.PI * 52;
    const ring = $('#ringFg');
    if (ring) {
      ring.style.strokeDasharray = C.toFixed(1);
      ring.style.strokeDashoffset = (C * (1 - frac)).toFixed(1);
    }
    const t = $('#timeLeft');
    if (t) t.textContent = mmss(leftSec);
    // tick cues in the last 3 seconds of answer
    if (phase === 'answer' && state.settings.sound) {
      const whole = Math.ceil(leftSec);
      if (whole <= 3 && whole > 0 && session && session._lastTick !== whole) {
        session._lastTick = whole;
        tick();
      }
    }
  }

  /* ---------------- question stage ---------------- */
  function renderStage(q) {
    const stage = $('#examStage');
    const head = `
      <div class="q-head">
        <span class="q-num">QUESTION ${q.n}</span>
        <span class="q-type">Part ${q.part} · ${PART_INFO[q.part].ko}</span>
      </div>`;

    if (q.part === 1) {
      stage.innerHTML = `<div class="exam-stage-inner">${head}
        <h2 class="q-task">Read the text aloud.</h2>
        <div class="card-surface passage"><div class="passage-tag">Read aloud · ${q.label}</div><p>${q.passage}</p></div>
      </div>`;
    } else if (q.part === 2) {
      stage.innerHTML = `<div class="exam-stage-inner">${head}
        <h2 class="q-task">Describe the picture in as much detail as you can.</h2>
        <div class="card-surface photo-card"><img src="${q.image}" alt="${q.imageAlt || ''}" decoding="async"><span class="photo-cap">${q.label}</span></div>
      </div>`;
    } else if (q.part === 3) {
      stage.innerHTML = `<div class="exam-stage-inner">${head}
        <h2 class="q-task">Listen to the question and answer it.</h2>
        ${audioCardHTML(q)}
      </div>`;
    } else if (q.part === 4) {
      stage.innerHTML = `<div class="exam-stage-inner">${head}
        <h2 class="q-task">Answer the questions using the information in the table.</h2>
        ${audioCardHTML(q, { compact: true, hidden: true })}
        ${tableHTML(window.TABLES[q.tableId])}
      </div>`;
    } else {
      stage.innerHTML = `<div class="exam-stage-inner">${head}
        <h2 class="q-task">Give your opinion on the topic.</h2>
        <div class="card-surface opinion-card">
          <span class="opinion-kicker">EXPRESS AN OPINION · 60 SEC</span>
          <p class="opinion-q">${q.prompt}</p>
          ${(q.options && q.options.length) ? `<div class="opinion-options">${q.options.map((o) => `<span>${o}</span>`).join('')}</div>` : ''}
        </div>
      </div>`;
    }
    stage.scrollTop = 0;
    const replay = $('#btnReplay');
    if (replay) replay.addEventListener('click', () => replayQuestion(q));
  }

  function audioCardHTML(q, opts) {
    opts = opts || {};
    const revealVisible = !state.settings.hideQuestions || !state.tts.ok;
    return `
      <div class="card-surface audio-card${opts.compact ? ' compact' : ''}" id="audioCard"${opts.hidden ? ' hidden' : ''}>
        <div class="speaker-anim"><div class="core">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zm12.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z"/></svg>
        </div></div>
        <div class="audio-copy">
          <h3 class="audio-title" id="audioTitle">질문을 듣는 중<span class="listen-dots"><i></i><i></i><i></i></span></h3>
          <p class="audio-sub" id="audioSub">이 질문은 화면에 표시되지 않습니다. 실제 시험처럼 음성으로만 재생됩니다.</p>
        </div>
        <div class="audio-actions">
          <button class="btn ghost sm" id="btnReplay" type="button">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.14v13.72L19 12z"/></svg> 질문 다시 듣기
          </button>
        </div>
        <div class="question-reveal" id="qReveal" ${revealVisible ? '' : 'hidden'}>
          <div class="qr-label">QUESTION SCRIPT</div>
          <p>${q.questionText || q.speak || ''}</p>
        </div>
        ${(q.options && q.options.length) ? `<div class="question-reveal" ${revealVisible ? '' : 'hidden'} id="qOptions"><div class="qr-label">CHOICES</div><p>${q.options.join(' · ')}</p></div>` : ''}
      </div>`;
  }

  function tableHTML(t) {
    if (!t) return '';
    const head = `<tr>${t.head.map((h) => `<th>${h}</th>`).join('')}</tr>`;
    const rows = t.rows.map((r) => `<tr>${r.map((c) => `<td>${cellHTML(c)}</td>`).join('')}</tr>`).join('');
    return `
      <div class="card-surface table-card">
        <div class="table-head"><h3>${t.title}</h3><span>${t.subtitle}</span></div>
        <div style="overflow-x:auto"><table class="cbt-table"><thead>${head}</thead><tbody>${rows}</tbody></table></div>
        ${t.footnote ? `<div class="table-foot">${t.footnote}</div>` : ''}
      </div>`;
  }
  function cellHTML(c) {
    if (c === null || c === undefined || c === '') return '—';
    if (typeof c === 'object') {
      if (c.tone) return `<span class="badge ${c.tone}">${c.text}</span>`;
      return c.strike ? `<span class="strike">${c.text}</span>` : c.text;
    }
    return String(c);
  }

  function setAudioState(kind, q) {
    const title = $('#audioTitle');
    const sub = $('#audioSub');
    const card = $('#audioCard');
    if (!title || !sub || !card) return;
    if (kind === 'listen') {
      card.classList.add('is-speaking');
      title.innerHTML = '질문을 듣는 중<span class="listen-dots"><i></i><i></i><i></i></span>';
      sub.textContent = '이 질문은 화면에 표시되지 않습니다. 실제 시험처럼 음성으로만 재생됩니다.';
    } else if (kind === 'prep') {
      card.classList.remove('is-speaking');
      title.textContent = '답변을 준비하세요';
      sub.textContent = q.part === 4 ? '표를 보면서 답변을 정리하세요. 질문은 다시 들을 수 있습니다.' : '질문을 떠올리며 답변을 정리하세요.';
    } else if (kind === 'answer') {
      card.classList.remove('is-speaking');
      title.textContent = '답변 중';
      sub.textContent = '실전처럼 또렷하고 자연스럽게 말해 보세요.';
    }
    const reveal = $('#qReveal');
    if (reveal && kind !== 'listen') {
      if (!state.settings.hideQuestions || !state.tts.ok) reveal.hidden = false;
    }
  }

  function replayQuestion(q) {
    if (!synth) return;
    stopSpeech();
    speakSequence([q.speak || q.questionText || q.prompt], null);
    const card = $('#audioCard');
    if (card) {
      card.classList.add('is-speaking');
      setTimeout(() => card.classList.remove('is-speaking'), 2500);
    }
  }

  /* ---------------- flow ---------------- */
  function enterQuestion() {
    DBG('enterQuestion', { idx: session && session.idx });
    const s = session;
    if (!s) return;
    const q = current();
    if (!q) return finishExam();

    updateChrome(q);
    renderStage(q);
    s.phase = 'idle';
    s._lastTick = 0;
    s.answerStart = 0;
    setMicLive(false);

    // table reading first for Part 4
    if (q.part === 4 && !s.tableRead[q.tableId]) {
      s.tableRead[q.tableId] = true;
      return runTable(q);
    }
    if (q.part === 3 || q.part === 4) return runListen(q);
    return runPrep(q);
  }

  function runTable(q) {
    DBG('runTable', { n: q.n });
    setPanelPhase('table');
    $('#panelHint').textContent = '표를 먼저 읽습니다. 표의 시간·이름·메모(취소선, 변경)를 확인하세요.';
    startCountdown('table', 45, () => runListen(q));
  }

  function runListen(q) {
    const s = session;
    if (!s) return;
    DBG('runListen', { n: q.n, phase: s.phase });
    s.gen++;
    const gen = s.gen;
    const card = $('#audioCard');
    if (card) card.hidden = false;
    setPanelPhase('listen');
    setSkipFor('listen');
    $('#panelHint').textContent = '질문을 듣고 핵심 단어를 메모하세요.';
    setAudioState('listen', q);

    let started = false;
    const advance = () => {
      if (started) return;
      started = true;
      if (!session || session.gen !== gen) return;
      runPrep(q);
    };

    if (ttsOk()) {
      const lines = q.repeat && q.repeat > 1
        ? [`Question ${q.n}. ${q.speak}`, `Question ${q.n} again. ${q.speak}`]
        : [`Question ${q.n}. ${q.speak}`];
      speakSequence(lines, advance);
      // safety: never wait forever on speech
      setTimeout(advance, q.repeat && q.repeat > 1 ? 24000 : 13000);
    } else {
      // no speech available: show the script so the question is not lost
      const reveal = $('#qReveal');
      if (reveal) reveal.hidden = false;
      setAudioState('prep', q);
      setTimeout(advance, 500);
    }
  }

  function runPrep(q) {
    const s = session;
    if (!s) return;
    DBG('runPrep', { n: q.n, phase: s.phase });
    s.gen++;
    const gen = s.gen;
    setPanelPhase('prep');
    $('#panelHint').textContent = hintFor(q);
    if (q.part === 3 || q.part === 4) setAudioState('prep', q);

    if (q.part === 1 || q.part === 2) {
      const line = q.part === 1 ? `Question ${q.n}. Read the text aloud.` : `Question ${q.n}. Describe the picture.`;
      speak(line);
    }
    if (q.part === 5) {
      speak(q.prompt);
    }
    startCountdown('prep', q.prep, () => {
      if (!session) return;
      beginAnswer();
    });
  }

  function hintFor(q) {
    return {
      1: '소리 내어 한 번 읽어 보고, 숫자·고유명사에 표시하세요.',
      2: '장소 → 인물 → 사물 → 배경 → 추측 순서로 6칸 메모.',
      3: '첫 문장을 바로 답으로. 이유 2개를 준비하세요.',
      4: '질문의 두 가지를 모두 답하세요. 표의 메모(변경·취소)를 확인.',
      5: '의견 → 이유 2개 + 예시 → 결론 순서로 60초.'
    }[q.part];
  }

  function beginAnswer() {
    DBG('beginAnswer', { phase: dbgPhase() });
    const s = session;
    const q = current();
    if (!s || !q) return;
    if (s.phase === 'answer') return;
    setPanelPhase('starting');
    setSkipFor('starting');
    $('#panelHint').textContent = '곧 답변이 시작됩니다.';
    setAudioState('answer', q);

    const gen = s.gen;
    let fired = false;
    const go = () => {
      if (fired) return;
      fired = true;
      if (!session || session.gen !== gen) return;
      beep();
      s.answerStart = performance.now();
      startRec(q);
      $('#panelHint').textContent = q.answer >= 30 ? '답변이 녹음되고 있습니다. 시간 안에 이유와 예시까지 말해 보세요.' : '답변이 녹음되고 있습니다. 짧고 또렷하게 핵심부터 말하세요.';
      startCountdown('answer', q.answer, () => finishAnswer(true));
    };
    if (ttsOk()) {
      speak('Begin speaking now.', { onend: go, timeoutMs: 1700 });
      setTimeout(go, 1600);
    } else {
      setTimeout(go, 120);
    }
  }

  function finishAnswer(natural) {
    const s = session;
    if (!s) return;
    const q = current();
    s.gen++;
    cancelAnimationFrame(s.raf);
    const dur = s.answerStart ? Math.min(q.answer, (performance.now() - s.answerStart) / 1000) : q.answer;
    if (q) s.answers[recordingKey(q)] = { seconds: Math.round(dur) };
    stopRec();
    stopSpeech();
    setPanelPhase('between');
    $('#phaseLabel').textContent = '답변 완료';
    $('#timeSub').textContent = 'DONE';

    if (s.mode === 'practice') {
      setTimeout(() => {
        if (!session) return;
        finishExam();
      }, 450);
      return;
    }

    const isLast = s.idx >= s.items.length - 1;
    showBetweenOverlay(q, isLast);
  }

  function showBetweenOverlay(q, isLast) {
    const s = session;
    clearTimeout(s.autoNext);
    const nextQ = isLast ? null : s.items[s.idx + 1];
    openOverlay(`
      <span class="ov-kicker">Q${q.n} 완료 · ${s.answers[recordingKey(q)] ? s.answers[recordingKey(q)].seconds + '초 답변' : ''}</span>
      <h3>${isLast ? '마지막 문항까지 완료했습니다' : '다음 문항으로 넘어갑니다'}</h3>
      <p class="ov-sub">${isLast ? '결과 화면에서 내 녹음과 모범답안을 비교해 보세요.' : `잠시 후 <b>Q${nextQ.n} · Part ${nextQ.part}</b>가 자동으로 시작됩니다.`}</p>
      <div class="ov-actions">
        <button class="btn ghost" id="btnScript">질문 스크립트 보기</button>
        <button class="btn primary" id="btnNext">${isLast ? '결과 보기' : '바로 다음 문항'}</button>
      </div>
      <div class="script-box" id="scriptBox" hidden><b>${q.label}</b><br>${(q.questionText || q.prompt || '지문을 소리 내어 읽는 문항입니다.')}</div>`);

    $('#btnScript').addEventListener('click', () => {
      const box = $('#scriptBox');
      box.hidden = !box.hidden;
      $('#btnScript').textContent = box.hidden ? '질문 스크립트 보기' : '스크립트 숨기기';
    });
    const next = () => {
      if (!session) return;
      clearTimeout(session.autoNext);
      closeOverlay();
      if (isLast) return finishExam();
      session.idx++;
      enterQuestion();
    };
    $('#btnNext').addEventListener('click', next);
    s.autoNext = setTimeout(next, isLast ? 6000 : 2400);
  }

  function finishExam() {
    const s = session;
    if (!s) return;
    const snapshot = {
      mode: s.mode,
      set: s.set,
      items: s.items,
      recordings: s.recordings,
      answers: Object.assign({}, s.answers),
      elapsed: Math.round((performance.now() - s.startedAt) / 1000)
    };
    clearTimeout(s.autoNext);
    stopSpeech();
    stopRec();
    cancelAnimationFrame(state.waveRaf);
    state.waveRaf = 0;
    releaseMic();
    session = null;
    closeOverlay();
    renderResults(snapshot);
    showScreen('screen-results');
  }

  /* =====================================================================
     RESULTS
     ===================================================================== */
  function renderResults(snap) {
    const multi = snap.mode === 'exam';
    $('#resultTitle').textContent = multi ? '모의고사 결과' : '연습 결과';
    $('#resultPill').textContent = multi ? snap.set.label : (snap.items[0] ? 'Q' + snap.items[0].n : '');

    const recorded = snap.items.filter((q) => snap.recordings[recordingKey(q)]).length;
    const answered = snap.items.filter((q) => snap.answers[recordingKey(q)]).length;
    const totalSec = Object.values(snap.answers).reduce((a, b) => a + (b.seconds || 0), 0);

    $('#resultHero').innerHTML = `
      <div class="result-summary">
        <div>
          <h3>${multi ? snap.set.label + ' · ' + snap.set.title : snap.items[0].label}</h3>
          <p>${multi ? '내 목소리로 남긴 답변과 모범답안을 문항별로 비교해 보세요. 반복해서 들으면 표현이 자연스럽게 익습니다.' : '녹음을 다시 듣고 모범답안의 구조와 표현을 확인하세요.'}</p>
        </div>
        <div class="result-stats">
          <div><b>${snap.items.length}</b><span>문항</span></div>
          <div><b>${recorded}</b><span>녹음</span></div>
          <div><b>${mmss(snap.elapsed)}</b><span>소요 시간</span></div>
          <div><b>${mmss(totalSec)}</b><span>실제 발화</span></div>
        </div>
      </div>`;

    const groups = {};
    snap.items.forEach((q) => { (groups[q.part] = groups[q.part] || []).push(q); });

    const body = Object.keys(groups).sort().map((part) => {
      const qs = groups[part];
      return `
        <section class="part-group">
          <div class="part-group-head">
            <strong>Part ${part} · ${PART_INFO[part].ko}</strong>
            <span>${qs.length}문항 · ${PART_INFO[part].instruction}</span>
          </div>
          ${qs.map((q) => resultCard(q, snap)).join('')}
        </section>`;
    }).join('');

    $('#resultList').innerHTML = body + `
      <div class="result-actions">
        <button class="btn primary" id="retryBtn">${multi ? '같은 세트 다시 풀기' : '이 문항 다시 연습'}</button>
        <button class="btn ghost" id="homeBtn">홈으로</button>
      </div>`;

    $('#retryBtn').addEventListener('click', () => {
      if (multi) {
        startSession({ mode: 'exam', set: snap.set, items: snap.items });
      } else {
        const q = snap.items[0];
        const set = EXAM_SETS.find((s) => s.id === q.setId) || { id: 'extra', label: '보너스' };
        startSession({ mode: 'practice', set, items: [q] });
      }
    });
    $('#homeBtn').addEventListener('click', () => showScreen('screen-home'));

    $$('.r-play-model').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.modelFor;
        const q = snap.items.find((x) => recordingKey(x) === id);
        if (!q) return;
        stopSpeech();
        const text = q.part === 1 ? q.passage : q.model;
        speak(text, { rate: 0.98 });
        toast('모범답안을 읽어 드립니다.');
      });
    });
  }

  function resultCard(q, snap) {
    const key = recordingKey(q);
    const rec = snap.recordings[key];
    const ans = snap.answers[key];
    const questionLine = q.questionText || q.prompt || (q.part === 1 ? 'Read the text aloud.' : '');
    return `
      <article class="r-card" data-part="${q.part}">
        <div class="r-head">
          <span class="r-num">Q${q.n}</span>
          <span class="r-label">${q.label}</span>
          <span class="r-set">${q.setLabel || ''}</span>
        </div>
        ${q.image ? `<div class="r-media"><img src="${q.image}" alt="" loading="lazy"><div class="r-question" style="flex:1"><b>QUESTION</b>${questionLine}</div></div>` : `<div class="r-question"><b>QUESTION</b>${questionLine}</div>`}
        <div class="r-rec">
          ${rec ? `<audio controls preload="metadata" src="${rec.url}"></audio><span class="muted-msg">내 답변${ans ? ' · ' + ans.seconds + '초' : ''}</span>` : `<span class="muted-msg">녹음 없음 — 마이크 권한이 없어 타이머로 진행된 문항입니다.</span>`}
        </div>
        ${q.part === 4 && q.tableId ? `<details><summary style="font-size:12.5px;color:#64748b;cursor:pointer">표 다시 보기</summary>${tableHTML(window.TABLES[q.tableId])}</details>` : ''}
        <div class="r-block">
          <h4>${q.part === 1 ? '낭독 지문' : '모범 답안'}</h4>
          <div class="r-model">${q.part === 1 ? q.passage : q.model}</div>
        </div>
        <div class="r-block">
          <h4>핵심 표현 · 포인트</h4>
          <ul class="r-keys">${(q.keys || []).map((k) => `<li>${k}</li>`).join('')}</ul>
        </div>
        <div class="r-tip"><b>전략</b> · ${q.tip || ''}</div>
        ${synth ? `<div><button class="btn ghost sm r-play-model" data-model-for="${key}">🔊 모범답안 듣기</button></div>` : ''}
      </article>`;
  }

  /* =====================================================================
     EVENTS
     ===================================================================== */
  function boot() {
    initTTS();
    renderHome();

    $('#heroStart').addEventListener('click', () => {
      const el = $('#sets');
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const first = document.querySelector('[data-set="0"]');
      if (first) setTimeout(() => first.focus({ preventScroll: true }), 500);
    });

    document.addEventListener('click', (e) => {
      const scrollBtn = e.target.closest('[data-scroll]');
      if (scrollBtn) {
        const target = document.querySelector(scrollBtn.dataset.scroll);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      const setBtn = e.target.closest('[data-set]');
      if (setBtn) {
        const set = EXAM_SETS[Number(setBtn.dataset.set)];
        if (set) openSetIntro(set);
      }
      const partBtn = e.target.closest('[data-part]');
      if (partBtn) {
        renderPractice(Number(partBtn.dataset.part));
        showScreen('screen-practice');
      }
      const tab = e.target.closest('[data-tab]');
      if (tab) renderPractice(Number(tab.dataset.tab));

      const homeBtn = e.target.closest('[data-home]');
      if (homeBtn) {
        if (session) endSession();
        showScreen('screen-home');
      }

      const prBtn = e.target.closest('[data-practice-set]');
      if (prBtn) {
        const q = findQuestion(prBtn.dataset.practiceSet, prBtn.dataset.practiceQ);
        if (!q) return;
        const setId = prBtn.dataset.practiceSet;
        const set = setId === 'extra' ? { id: 'extra', label: '보너스', title: '보너스 주제' } : EXAM_SETS.find((s) => s.id === setId);
        const item = Object.assign({}, q, { setId: set.id, setLabel: set.label });
        ensureMic().then(() => {
          primerSpeech();
          startSession({ mode: 'practice', set, items: [item] });
        });
      }
    });

    document.querySelector('.site-nav').addEventListener('click', (e) => {
      const b = e.target.closest('[data-scroll]');
      if (!b) return;
      e.preventDefault();
      const t = document.querySelector(b.dataset.scroll);
      if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    $('#btnExit').addEventListener('click', () => { if (session) confirmExit(); });

    $('#btnSound').addEventListener('click', () => {
      state.settings.sound = !state.settings.sound;
      saveSettings();
      $('#btnSound').classList.toggle('muted', !state.settings.sound);
      if (!state.settings.sound) { stopSpeech(); toast('음성 안내를 껐습니다.'); }
      else { toast('음성 안내를 켰습니다.'); pickVoice(); }
      if (!state.tts.ok && state.settings.sound) toast('이 브라우저에서는 음성 합성을 사용할 수 없어 질문이 화면에 표시됩니다.', 3800);
    });
    $('#btnSound').classList.toggle('muted', !state.settings.sound);

    $('#btnSkip').addEventListener('click', () => {
      if (!session) return;
      const ph = session.phase;
      DBG('skipClick', { ph });
      if (ph === 'prep') { cancelAnimationFrame(session.raf); session.gen++; beginAnswer(); }
      else if (ph === 'table') { cancelAnimationFrame(session.raf); session.gen++; runListen(current()); }
      else if (ph === 'listen') { stopSpeech(); session.gen++; runPrep(current()); }
      else if (ph === 'answer') { finishAnswer(false); }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && session && $('#overlay').hidden) confirmExit();
    });

    window.addEventListener('beforeunload', (e) => {
      if (session) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // small hook for automated verification of timings
  window.__toeic = {
    get session() { return session; },
    setTimerScale(v) { window.__toeicTimerScale = v; }
  };
})();
