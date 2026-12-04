# TOEIC Speaking 실전 모의고사

실제 토익스피킹 시험과 같은 순서·타이머·음성으로 연습하는 웹앱입니다.
GitHub Pages에서 바로 실행됩니다: **https://mspetter0.github.io/toeic-speaking/**

## 구성

- **실전 모의고사 3세트 × 11문항 (33문항)**
  - Part 1 지문 읽기 Q1–2 (준비 45초 / 답변 45초)
  - Part 2 사진 묘사 Q3–4 (준비 45초 / 답변 30초)
  - Part 3 듣고 답하기 Q5–7 (준비 3초 / 답변 15·15·30초)
  - Part 4 표 보고 답하기 Q8–10 (표 읽기 45초 + 문항별 준비 3초 / 답변 15·15·30초)
  - Part 5 의견 제시 Q11 (준비 45초 / 답변 60초)
- **파트별 집중 연습** — 문항 단위 연습 + Part 5 보너스 주제 5개(가사분담 포함)
- **TTS 질문 낭독** (Web Speech API, en-US) + 답변 시작 비프음(Web Audio API)
- **마이크 녹음** (MediaRecorder) — 문항별 저장, 결과 화면에서 내 답변 다시 듣기
- **결과 복습** — 내 녹음 · 모범답안 · 핵심 표현 · 전략 팁, 모범답안 음성 듣기

## 저작권

이 사이트의 지문·표·사진·문항·모범답안은 2025–2026년 출제 경향을 참고해 **새로 창작**한 것입니다.
ETS·YBM의 실제 기출 문항을 복제하지 않았습니다. 사진은 모두 생성 이미지입니다.

TOEIC is a registered trademark of ETS. 이 사이트는 ETS·YBM과 무관한 비공식 연습 도구입니다.

## 로컬 실행

```bash
python3 -m http.server 8000
# http://localhost:8000
```

마이크는 HTTPS 또는 localhost에서만 동작합니다.
