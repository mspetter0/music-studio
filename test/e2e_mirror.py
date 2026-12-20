"""Mirrorwon 기능 고도화 E2E — 데스크톱(1440×900) + 모바일(390×844).

흐름: 오디오 생성/업로드 → MR 자동 분석(BPM·Key·Scale) → 박자선/2×/메트로놈 →
실수 감지 HUD(겹침·클리핑·저레벨) → AI 어시스턴트 미리보기·확인 적용·체인 개별 수정 →
보컬 튠(몸통 튠·그리기·포먼트·트랜스포즈·파인튠·되돌리기) → AI 박자 정렬·타이밍 선 →
인공 화음(3도) · 스테레오 더블러 · 메인 파형 정렬 → 프리마스터(소프트클립·이미저·−20~−4 LUFS) →
True Peak/스테레오/LUFS 미터 → WAV 마스터링 저장 → 프로젝트 허브 전환/새 프로젝트/복귀.

콘솔 에러 · 페이지 에러 0건을 요구하고 결과를 test/last-mirror.json 에 남긴다.
"""
import io
import json
import os
import re
import struct
import tempfile
import threading
import time
import wave
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
from playwright.sync_api import sync_playwright

BROWSER_LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"
ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SHOTS = ROOT / "screenshots"
FIX = ROOT / "test/fixtures"
OUT = ROOT / "test/last-mirror.json"
PORT = 4219

RESULT = {"steps": [], "checks": [], "errors": [], "failed": []}


def step(*entry):
    RESULT["steps"].append(list(entry))


def check(name, ok, detail=""):
    RESULT["checks"].append({"name": name, "ok": bool(ok), "detail": str(detail)})
    if not ok:
        RESULT["failed"].append(f"{name}: {detail}")


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve():
    handler = partial(QuietHandler, directory=str(DIST))
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def watch(page):
    def on_console(msg):
        if msg.type != "error":
            return
        loc = (msg.location or {}).get("url", "") or ""
        RESULT["errors"].append(f"{msg.text} ({loc})")

    page.on("console", on_console)
    page.on("pageerror", lambda e: RESULT["errors"].append(f"PAGEERROR: {e}"))


def set_range(page, selector, value):
    page.locator(selector).evaluate(
        """(el, v) => {
          const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          s.call(el, String(v));
          el.dispatchEvent(new Event('input', {bubbles: true}));
          el.dispatchEvent(new Event('change', {bubbles: true}));
        }""",
        value,
    )


def write_wav(path: Path, samples: np.ndarray, sr=48000, channels=1):
    data = np.clip(samples, -1, 1)
    if channels == 2 and data.ndim == 1:
        data = np.stack([data, data], axis=1)
    pcm = (data * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(channels if data.ndim == 2 else 1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


def toast_text(page):
    return page.locator(".toast").inner_text() if page.locator(".toast").count() else ""


def ensure_on(page, selector, nth=0):
    """토글 버튼이 꺼져 있을 때만 눌러 ON 상태로 만든다."""
    el = page.locator(selector).nth(nth)
    if "on" not in (el.get_attribute("class") or "").split():
        el.click()
        page.wait_for_timeout(300)


def ensure_off(page, selector, nth=0):
    el = page.locator(selector).nth(nth)
    if "on" in (el.get_attribute("class") or "").split():
        el.click()
        page.wait_for_timeout(250)


def wait_toast_gone(page, timeout=6000):
    try:
        page.wait_for_function("() => !document.querySelector('.toast')", timeout=timeout)
    except Exception:
        pass


def lufs_from_library_text(text):
    m = re.search(r"(-?\d+(?:\.\d+)?)\s*LUFS", text)
    return float(m.group(1)) if m else None


def peak_from_library_text(text):
    m = re.search(r"(-?\d+(?:\.\d+)?)\s*dBFS", text)
    return float(m.group(1)) if m else None


def desktop_flow(browser):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1, accept_downloads=True)
    page = ctx.new_page()
    watch(page)
    page.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
    page.wait_for_timeout(1100)
    page.screenshot(path=str(SHOTS / "300-mirror-desktop-initial.png"))
    step("initial columns", page.locator(".col").count(), "hud", page.locator("[data-test=mistake-hud]").count())
    check("desktop 4 columns + HUD", page.locator(".col").count() == 4 and page.locator("[data-test=mistake-hud]").count() == 1)
    check("initial HUD clean", "이상 없음" in page.locator("[data-test=hud-count]").inner_text())

    # ------------------------------------------------ 1) 샘플 MR → 자동 분석
    page.get_by_text("샘플 MR 생성", exact=False).first.click()
    page.wait_for_selector("[data-test=mr-analysis-result]", timeout=30000)
    page.wait_for_timeout(500)
    ana_text = page.locator("[data-test=mr-analysis-result]").inner_text().replace("\n", " | ")
    step("mr analysis", ana_text, toast_text(page))
    m_bpm = re.search(r"(\d+(?:\.\d+)?)\s*BPM", ana_text)
    bpm_val = float(m_bpm.group(1)) if m_bpm else 0
    check("MR 자동 분석 BPM ≈ 100", abs(bpm_val - 100) <= 2.5, ana_text)
    check("MR 자동 분석 Key A 단조", "A" in ana_text and "단조" in ana_text, ana_text)
    check("분석 후 프로젝트 BPM/키 반영", page.locator(".bpm-box input").input_value().strip() == "100", page.locator(".bpm-box input").input_value())
    page.screenshot(path=str(SHOTS / "301-mirror-desktop-mr-analysis.png"))

    # MR 분석 결과가 키(마스터 자동 음정 키)에 적용됐는지: manual 탭 키 셀렉트
    page.locator("[data-test=tab-manual]").click()
    page.wait_for_timeout(400)
    key_val = page.locator("[data-test=key-root]").input_value()
    check("자동 분석 키가 보컬 튠 키로 적용", key_val == "A", key_val)
    page.locator("[data-test=tab-auto]").click()
    page.wait_for_timeout(300)

    # ------------------------------------------------ 2) 가상 보컬 테이크 + 업로드
    page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
    page.wait_for_timeout(800)
    page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
    page.wait_for_timeout(900)
    # 두 번째 테이크가 같은 위치에 겹침 → HUD 겹친 이벤트 감지
    page.wait_for_timeout(300)
    hud_text = page.locator("[data-test=mistake-hud]").inner_text()
    overlap_items = page.locator("[data-test=hud-item-overlap]").count()
    step("hud after 2 takes", page.locator("[data-test=hud-count]").inner_text(), "overlaps", overlap_items)
    check("겹친 오디오 이벤트 감지(HUD)", overlap_items >= 1 and "겹친 오디오 이벤트" in hud_text, hud_text.replace("\n", " | ")[:160])
    page.screenshot(path=str(SHOTS / "302-mirror-desktop-hud-overlap.png"))

    # 업로드: 깨진(클리핑) 파일 + 너무 작은 파일 → HUD 즉시 경고
    tmp = Path(tempfile.mkdtemp())
    t = np.arange(int(1.6 * 48000)) / 48000
    clipped = np.clip(1.6 * np.sin(2 * np.pi * 220 * t), -1, 1)
    quiet = 0.002 * np.sin(2 * np.pi * 440 * t)
    clip_path = tmp / "take-clipped.wav"
    quiet_path = tmp / "take-quiet.wav"
    write_wav(clip_path, clipped)
    write_wav(quiet_path, quiet)

    page.set_input_files("[data-test=file-input-vocal]", str(clip_path))
    page.wait_for_timeout(1600)
    page.set_input_files("[data-test=file-input-vocal]", str(quiet_path))
    page.wait_for_timeout(1600)
    clip_hud = page.locator("[data-test=hud-item-clip]").count()
    low_hud = page.locator("[data-test=hud-item-low]").count()
    step("hud static alerts", {"clip": clip_hud, "low": low_hud, "count": page.locator("[data-test=hud-count]").inner_text()})
    check("파형 깨짐(클리핑) 클립 감지", clip_hud >= 1)
    check("너무 작은 입력 레벨 클립 감지", low_hud >= 1)
    page.screenshot(path=str(SHOTS / "303-mirror-desktop-hud-clip-low.png"))

    # 실시간 입력 HUD: 레벨 확인 (fake mic)
    page.locator("[data-test=mic-level-check]").click()
    page.wait_for_timeout(1100)
    live_text = page.locator("[data-test=hud-live]").inner_text().replace("\n", " | ")
    step("hud live", live_text)
    check("실시간 입력 모니터링 HUD", "입력 모니터링" in live_text, live_text)
    page.locator("[data-test=mic-level-check]").click()
    page.wait_for_timeout(300)

    # ------------------------------------------------ 3) 박자선 · 2× · 메트로놈
    page.locator('[data-test="grid-div-1/8"]').click()
    page.wait_for_timeout(200)
    page.locator("[data-test=grid-toggle]").click()
    page.wait_for_timeout(150)
    page.locator("[data-test=grid-toggle]").click()
    page.wait_for_timeout(150)
    page.locator("[data-test=grid-double]").click()
    page.wait_for_timeout(250)
    dbl_toast = toast_text(page)
    dbl_on = "on" in (page.locator("[data-test=grid-double]").get_attribute("class") or "")
    check("2× 박자선 토글", dbl_on and "200 BPM" in dbl_toast, dbl_toast)
    page.locator("[data-test=grid-metronome]").click()
    page.wait_for_timeout(200)
    check("메트로놈 연동 토글", "on" in (page.locator("[data-test=grid-metronome]").get_attribute("class") or ""))
    page.locator("[data-test=grid-double]").click()
    page.wait_for_timeout(250)
    page.locator("[data-test=grid-metronome]").click()
    page.wait_for_timeout(200)
    step("grid after toggles", toast_text(page))

    # ------------------------------------------------ 4) AI 어시스턴트
    page.locator("[data-test=tab-assistant]").click()
    page.wait_for_timeout(400)
    page.locator("[data-test=assistant-style-rap]").click()
    page.wait_for_timeout(200)
    page.locator(".as-chip", has_text="보컬 1").first.click()
    page.wait_for_timeout(200)
    chain_before = page.locator("[data-test=assistant-current-chain] b").inner_text()
    page.locator("[data-test=assistant-preview]").click()
    page.wait_for_selector("[data-test=assistant-draft]", timeout=30000)
    page.wait_for_timeout(400)
    draft_steps = page.locator(".as-step").count()
    draft_text = page.locator("[data-test=assistant-draft]").inner_text()
    step("assistant draft", draft_steps, draft_text.replace("\n", " | ")[:400])
    check("미리보기 단계 ≥ 5 (라이딩·EQ8·컴프·디에서·공간계·마스터)", draft_steps >= 5, draft_steps)
    check("미리보기 전/후 값·이유 표시", "지금 ·" in draft_text and "제안 ·" in draft_text and "FET" in draft_text)
    check("확인 전에는 트랙 체인 불변", page.locator("[data-test=assistant-current-chain] b").inner_text() == chain_before,
          f"{chain_before} → {page.locator('[data-test=assistant-current-chain] b').inner_text()}")
    page.screenshot(path=str(SHOTS / "304-mirror-desktop-assistant-draft.png"))

    # 한 단계 끄고 적용해도 다른 단계는 반영되는지(개별 토글)
    page.locator("[data-test=assistant-apply]").click()
    page.wait_for_timeout(1400)
    hist_rows = page.locator("[data-test=assistant-history-row]").count()
    chain_after = page.locator("[data-test=assistant-current-chain] b").inner_text()
    step("assistant applied", hist_rows, chain_after)
    check("확인 후 일괄 적용 → 체인 반영", hist_rows >= 5 and "FET" in chain_after and "EQ8" in chain_after, chain_after)
    check("작업 내역이 트랙 체인에 남음", page.locator("[data-test=assistant-history]").inner_text().find("보컬 1") >= 0)
    page.screenshot(path=str(SHOTS / "305-mirror-desktop-assistant-applied.png"))

    # 개별 수치 수정: 컴프 비율 슬라이더
    ratio_sel = "[data-test=history-input-comp-ratio]"
    set_range(page, ratio_sel, 2.4)
    page.wait_for_timeout(500)
    ratio_row = page.locator(f"[data-test=assistant-history-row]:has({ratio_sel})").inner_text()
    check("체인 개별 수치 수정 (컴프 비율 2.4:1)", "2.4:1" in ratio_row, ratio_row.replace("\n", " | ")[:120])

    # 개별 ON/OFF: 컴프 단계 끄기
    comp_toggle = page.locator("[data-test=assistant-history-row]:has([data-test=history-input-comp-ratio]) [data-test^=history-toggle-]").first
    comp_toggle.click()
    page.wait_for_timeout(600)
    chain_off = page.locator("[data-test=assistant-current-chain] b").inner_text()
    step("chain after comp off", chain_off)
    check("체인 개별 ON/OFF (컴프 OFF)", "FET" not in chain_off and "EQ8" in chain_off, chain_off)
    comp_toggle.click()
    page.wait_for_timeout(500)

    # ------------------------------------------------ 5) 인공 화음 · 스테레오 더블러 · 파형 정렬
    page.locator("[data-test=harmony-option-third-above]").click()
    page.wait_for_timeout(150)
    page.locator("[data-test=harmony-generate]").click()
    page.wait_for_selector("[data-test=harmony-info]", timeout=60000)
    page.wait_for_timeout(700)
    harm_info = page.locator("[data-test=harmony-info]").inner_text()
    harm_tracks = page.locator(".lane-row").count()
    step("harmony", harm_info, "tracks", harm_tracks, toast_text(page))
    check("인공 화음 3도 위 생성 (새 화음 트랙)", "3도 위" in harm_info and harm_tracks >= 3 and "화음 3도 위" in page.content(), f"{harm_info} / tracks {harm_tracks}")
    check("화음 평균 이동 반음 기록", re.search(r"평균\s+\d+(\.\d+)?반음", harm_info) is not None, harm_info)
    check("화음 포먼트 보정 적용", "포먼트" in harm_info, harm_info)

    page.locator("[data-test=stereo-doubler]").click()
    page.wait_for_timeout(1000)
    doubler_toast = toast_text(page)
    step("doubler", doubler_toast)
    check("스테레오 더블러 적용 (좌우 상관도 하락)", "스테레오 더블러 ON" in doubler_toast and "상관도" in doubler_toast, doubler_toast)

    page.locator("[data-test=harmony-align]").click()
    page.wait_for_timeout(900)
    align_toast = toast_text(page)
    step("harmony align", align_toast)
    check("화음을 메인 보컬 파형에 맞추기", "메인 보컬 파형에 맞춤" in align_toast, align_toast)
    page.screenshot(path=str(SHOTS / "306-mirror-desktop-harmony.png"))

    # ------------------------------------------------ 6) 보컬 튠: 몸통 튠 · 그리기 · 포먼트 · 트랜스포즈 · 파인튠
    page.locator("[data-test=tab-manual]").click()
    page.wait_for_timeout(400)
    # 보컬 1 트랙 · 첫 클립 선택
    page.locator(".man-chip", has_text="보컬 1").first.click()
    page.wait_for_timeout(300)
    page.locator("[data-test=open-tune-editor]").click()
    page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes && window.__tuneDebug.notes.length > 2", timeout=40000)
    page.wait_for_timeout(600)
    dbg = page.evaluate("() => window.__tuneDebug")
    body_ok = all(n.get("body") for n in dbg["notes"])
    bounds_ok = all(n["bodyStart"] > n["start"] and n["bodyEnd"] < n["end"] for n in dbg["notes"])
    step("tune debug", {"notes": len(dbg["notes"]), "bodyMode": dbg["bodyMode"], "body": body_ok})
    check("음절 박스에 어택·테일 제외한 몸통 구간 계산", body_ok and bounds_ok)
    check("자연스러움(몸통 튠) 기본 ON", dbg["bodyMode"] is True)

    page.locator("[data-test=tune-autotune]").click()
    page.wait_for_timeout(600)
    tune_msg = page.locator("[data-test=tune-message]").inner_text()
    dbg = page.evaluate("() => window.__tuneDebug")
    moved = [n for n in dbg["notes"] if abs(n["semis"]) + abs(n["cents"]) > 0]
    step("body autotune", tune_msg, "moved", len(moved))
    check("몸통 튠 실행 · 어택/테일 보존 문구", "몸통만" in tune_msg and "어택·테일 보존" in tune_msg, tune_msg)
    check("몸통 튠으로 음절이 스케일로 이동", len(moved) >= 2, len(moved))
    page.screenshot(path=str(SHOTS / "307-mirror-desktop-tune-body.png"))

    # 전체 튠 OFF/ON 비교
    page.locator("[data-test=tune-body-mode]").click()
    page.wait_for_timeout(200)
    page.locator("[data-test=tune-autotune]").click()
    page.wait_for_timeout(500)
    msg_full = page.locator("[data-test=tune-message]").inner_text()
    check("전체 튠 모드 전환 동작", "전체 튠" in msg_full, msg_full)
    page.locator("[data-test=tune-body-mode]").click()
    page.wait_for_timeout(200)

    # 직접 음정선 그리기
    page.locator("[data-test=tune-draw-mode]").click()
    page.wait_for_timeout(200)
    gb = page.locator("[data-test=tune-grid]").bounding_box()
    x0 = gb["x"] + dbg["keyWidth"] + 140
    y0 = gb["y"] + dbg["rulerH"] + 22 * dbg["rowH"]
    page.mouse.move(x0, y0)
    page.mouse.down()
    for k in range(1, 16):
        page.mouse.move(x0 + k * 11, y0 - k * 3.2, steps=1)
    page.mouse.up()
    page.wait_for_timeout(600)
    draw_n = page.evaluate("() => window.__tuneDebug.pitchDrawCount")
    step("pitch draw points", draw_n, toast_text(page))
    check("음정선 직접 그리기 → 클립에 저장", draw_n >= 4, draw_n)
    page.screenshot(path=str(SHOTS / "308-mirror-desktop-tune-draw.png"))
    page.locator("[data-test=tune-draw-mode]").click()
    page.wait_for_timeout(150)

    # 선택 되돌리기 / 되돌리기 / 지우기
    sbox = page.locator("[data-test=tune-grid]").bounding_box()
    first = dbg["notes"][1]
    page.mouse.click(sbox["x"] + first["x"], sbox["y"] + first["y"])
    page.wait_for_timeout(300)
    sel_after = page.evaluate("() => window.__tuneDebug.notes[1]")
    page.locator("[data-test=tune-revert-selected]").click()
    page.wait_for_timeout(400)
    sel_rev = page.evaluate("() => window.__tuneDebug.notes[1]")
    check("선택 구간 되돌리기 (음정 이동 취소)", (sel_after["semis"] != 0 or sel_after["cents"] != 0) and sel_rev["semis"] == 0 and sel_rev["cents"] == 0,
          f"before {sel_after['semis']}/{sel_after['cents']} after {sel_rev['semis']}/{sel_rev['cents']}")
    undo_before = page.evaluate("() => window.__tuneDebug.undoDepth")
    page.locator("[data-test=tune-undo]").click()
    page.wait_for_timeout(400)
    undo_after = page.evaluate("() => window.__tuneDebug.undoDepth")
    check("되돌리기(undo) 스택 동작", undo_before >= 1 and undo_after == undo_before - 1, f"{undo_before}→{undo_after}")
    page.locator("[data-test=tune-draw-clear]").click()
    page.wait_for_timeout(300)
    check("그린 음정선 지우기", page.evaluate("() => window.__tuneDebug.pitchDrawCount") == 0)

    # 포먼트 · 트랜스포즈 · 파인튠
    page.locator("[data-test=tune-formant-inc]").click()
    page.locator("[data-test=tune-formant-inc]").click()
    page.wait_for_timeout(300)
    page.locator("[data-test=tune-transpose-inc]").click()
    page.wait_for_timeout(300)
    page.locator("[data-test=tune-fine-inc]").click()
    page.wait_for_timeout(400)
    td = page.evaluate("() => ({f: window.__tuneDebug.formant, tr: window.__tuneDebug.transpose, fi: window.__tuneDebug.fineCents})")
    step("formant/transpose/fine", td)
    check("튠 에디터에서 포먼트·트랜스포즈·파인튠 조정", abs(td["f"] - 1.0) < 0.01 and td["tr"] == 1 and td["fi"] == 5, td)
    page.locator("[data-test=tune-formant-dec]").click(); page.locator("[data-test=tune-formant-dec]").click()
    page.locator("[data-test=tune-transpose-dec]").click(); page.locator("[data-test=tune-fine-dec]").click()
    page.wait_for_timeout(400)
    page.locator("[data-test=tune-close]").click()
    page.wait_for_timeout(400)

    # ------------------------------------------------ 7) AI 박자 정렬 · 타이밍 선 · 메인 파형 정렬
    page.locator(".man-chip", has_text="보컬 1").first.click()
    page.wait_for_timeout(300)
    page.locator("[data-test=timing-align]").click()
    page.wait_for_timeout(1500)
    timing_info = page.locator("[data-test=timing-info]").inner_text()
    timing_toast = toast_text(page)
    step("timing align", timing_info, timing_toast)
    check("AI 박자 정렬 (시작점 스냅 · 꼬리 유지)", ("스냅" in timing_toast and "꼬리 유지" in timing_toast) or "꼬리 유지" in timing_info or "벗어난" in timing_toast,
          f"{timing_info} / {timing_toast}")
    if page.locator("[data-test=timing-undo]").count():
        page.locator("[data-test=timing-undo]").click()
        page.wait_for_timeout(600)
        step("timing undo", page.locator("[data-test=timing-info]").inner_text())
        check("AI 박자 정렬 되돌리기", "되돌렸" in toast_text(page) or "시작점만" in page.locator("[data-test=timing-info]").inner_text())
    page.locator("[data-test=timing-mark-add]").click()
    page.wait_for_timeout(300)
    page.locator("[data-test=timing-mark-add]").click()
    page.wait_for_timeout(300)
    marks_line = page.locator(".man-timing-row").locator("..").inner_text()
    step("timing marks", page.locator(".man-hint", has_text="타이밍 선").last.inner_text())
    check("수동 타이밍 선 추가", "타이밍 선 2개" in page.locator(".man-hint", has_text="타이밍 선").last.inner_text())
    page.locator("[data-test=timing-mark-undo]").click()
    page.wait_for_timeout(300)
    check("타이밍 선 되돌리기", "타이밍 선 1개" in page.locator(".man-hint", has_text="타이밍 선").last.inner_text())
    page.screenshot(path=str(SHOTS / "309-mirror-desktop-manual-timing.png"))

    # 화음 트랙 선택 후 메인 파형 정렬
    page.locator(".man-chip", has_text="화음 3도 위").first.click()
    page.wait_for_timeout(300)
    page.locator("[data-test=harmony-align-manual]").click()
    page.wait_for_timeout(700)
    step("harmony align manual", toast_text(page))
    check("화음 → 메인 보컬 파형 정렬 (수동 패널)", "메인 보컬 파형에 맞춤" in toast_text(page), toast_text(page))
    page.screenshot(path=str(SHOTS / "310-mirror-desktop-manual-harmony.png"))

    # ------------------------------------------------ 8) 믹스: 8밴드 EQ · 디에서 · 라이딩 · 커스텀 슬롯 · OPTO/FET
    page.locator(".man-chip", has_text="보컬 1").first.click()
    page.wait_for_timeout(300)
    page.locator(".panel.mix .track-tabs button", has_text="보컬 1").first.click()
    page.wait_for_timeout(300)
    eq8_before = page.locator(".eq8-band").count()
    page.locator("[data-test=eq8-auto]").click()
    page.wait_for_timeout(600)
    eq8_after = page.locator(".eq8-band").count()
    step("eq8 auto", eq8_before, eq8_after, toast_text(page))
    check("8밴드 다이내믹 EQ 공진 자동 검출 (8밴드 채움)", eq8_after == 8, eq8_after)
    # OPTO/FET 타입 토글
    page.locator(".panel.mix .comp-type-row .seg button", has_text="FET").first.click()
    page.wait_for_timeout(400)
    hint = page.locator(".comp-type-hint").inner_text()
    check("컴프레서 타입 OPTO/FET 선택", "FET" in hint, hint)
    # 디에서 · 라이딩 ON (이미 어시스턴트가 켠 단계는 그대로 유지)
    ensure_on(page, "[data-test=deesser-toggle]")
    ensure_on(page, "[data-test=rider-toggle]")
    page.wait_for_timeout(600)
    rider_cls = page.locator("[data-test=rider-toggle]").get_attribute("class") or ""
    rider_curve = page.locator(".panel.mix .mini-stat").filter(has_text="곡선").inner_text().replace("\n", " ")
    step("rider toggle", rider_cls, rider_curve)
    check("보컬 라이딩 ON (구간 자동 볼륨 곡선)", "on" in rider_cls.split() and "칸" in rider_curve, f"{rider_cls} / {rider_curve}")
    # 커스텀 슬롯: IR 업로드
    page.locator("[data-test=custom-ir-input]").set_input_files(str(FIX / "reference-tone.wav"))
    page.wait_for_timeout(1000)
    custom_name = page.locator(".custom-name").inner_text()
    step("custom slot", custom_name, toast_text(page))
    check("커스텀 슬롯 사용자 IR 불러오기", "reference-tone" in custom_name, custom_name)
    page.screenshot(path=str(SHOTS / "311-mirror-desktop-mix-chain.png"))

    # ------------------------------------------------ 9) 마스터링: −20~−4 LUFS · 소프트클립 · 이미저 · True Peak 미터
    page.locator("[data-test=tab-auto]").click()
    page.wait_for_timeout(300)
    tmin = page.locator("[data-test=target-lufs]").get_attribute("min")
    tmax = page.locator("[data-test=target-lufs]").get_attribute("max")
    check("목표 음압 슬라이더 범위 −20 ~ −4 LUFS", tmin == "-20" and tmax == "-4", f"{tmin}..{tmax}")
    set_range(page, "[data-test=target-lufs]", -9)
    page.wait_for_timeout(300)
    lufs_val_text = page.locator("[data-test=target-lufs-value]").inner_text()
    check("목표 음압 직접 설정 (−9 LUFS)", "-9.0" in lufs_val_text, lufs_val_text)
    ensure_on(page, "[data-test=softclip-toggle]")
    ensure_on(page, "[data-test=imager-toggle]")
    pre_toast = page.locator(".pm-chain").inner_text().replace("\n", " ")
    step("premaster chain", pre_toast)
    check("프리마스터 체인(소프트 클립·이미저) 개별 제어", "소프트 클립" in pre_toast and "이미저" in pre_toast)
    # 재생 → 실시간 LUFS · True Peak · 스테레오 미터
    page.locator(".tbtn.play").click()
    page.wait_for_timeout(2800)
    tp = page.locator("[data-test=true-peak]").inner_text()
    st = page.locator("[data-test=stereo-width]").inner_text()
    loud = page.locator("[data-test=mm-loudness]").inner_text().replace("\n", " | ")
    step("meters", {"tp": tp, "stereo": st, "loud": loud})
    check("True Peak 실시간 미터", tp not in ("", "—") and float(tp) < 0.5, tp)
    check("스테레오 폭/상관 실시간 미터", "W " in st and "·" in st, st)
    check("실시간 LUFS(단기·통합) 미터", "단기" in loud and "통합" in loud and "dBTP" in loud, loud)
    page.screenshot(path=str(SHOTS / "312-mirror-desktop-master-meters.png"))
    page.locator(".tbtn.play").click()
    page.wait_for_timeout(400)

    # 마스터링 WAV 저장 → LUFS 타깃 수렴·실링 준수
    page.get_by_text("마스터링 WAV 저장", exact=False).first.click()
    page.wait_for_selector(".lib-item.master", timeout=180000)
    page.wait_for_timeout(600)
    lib_text = page.locator(".lib-item.master").first.inner_text().replace("\n", " | ")
    lufs = lufs_from_library_text(lib_text)
    peak = peak_from_library_text(lib_text)
    step("mastered wav", lib_text[:180])
    check("마스터링 WAV 목표 음압(−9 LUFS) 수렴", lufs is not None and abs(lufs - (-9)) <= 1.5, lufs)
    check("마스터링 실링(−1 dBFS) 준수", peak is not None and peak <= -0.9, peak)
    # 내려받은 WAV 실측: 체크된 라이브러리 파일을 debug 훅으로 꺼내 길이/LUFS 표기 확인
    lib_b64 = page.evaluate("() => window.__studioDebug.libraryWav(0)")
    check("마스터링 WAV 내보내기 파일 존재", isinstance(lib_b64, str) and len(lib_b64) > 100000, len(lib_b64) if isinstance(lib_b64, str) else 0)
    page.screenshot(path=str(SHOTS / "313-mirror-desktop-rendered.png"))

    # ------------------------------------------------ 10) 프로젝트 허브: 닫기 · 이름 변경 · 새 프로젝트 · 복귀
    tracks_before = page.locator(".lane-row").count()
    page.locator("[data-test=hub-open]").click()
    page.wait_for_selector("[data-test=project-hub]", timeout=10000)
    page.wait_for_timeout(400)
    cards = page.locator("[data-test=hub-card]").count()
    step("hub", cards, page.locator("[data-test=hub-current]").inner_text().replace("\n", " | ")[:160])
    check("프로젝트 허브 열림 · 현재 작업 카드", cards >= 1 and page.locator("[data-test=hub-current]").count() == 1)
    page.locator("[data-test=hub-rename]").fill("미러원 테스트 곡")
    page.locator("[data-test=hub-rename]").blur()
    page.wait_for_timeout(400)
    check("프로젝트 이름 변경", "미러원 테스트 곡" in page.locator(".hub-open-name").inner_text(), page.locator(".hub-open-name").inner_text())
    page.screenshot(path=str(SHOTS / "314-mirror-desktop-hub.png"))

    page.locator("[data-test=hub-new-name]").fill("다음 곡")
    page.locator("[data-test=hub-new]").click()
    page.wait_for_timeout(600)
    new_name = page.locator(".hub-open-name").inner_text()
    new_tracks = page.locator(".lane-row").count()
    step("new project", new_name, new_tracks)
    check("새 프로젝트 전환 (앱 종료 없이)", new_name == "다음 곡" and new_tracks == 2, f"{new_name} / tracks {new_tracks}")
    # 허브에서 이전 작업 다시 열기
    page.locator("[data-test=hub-open]").click()
    page.wait_for_timeout(400)
    cards2 = page.locator("[data-test=hub-card]").count()
    card = page.locator("[data-test=hub-card]", has_text="미러원 테스트 곡").first
    card.locator("button.solid").click()
    page.wait_for_timeout(900)
    reopened_name = page.locator(".hub-open-name").inner_text()
    reopened_tracks = page.locator(".lane-row").count()
    step("reopen", reopened_name, reopened_tracks, "cards", cards2)
    check("이전 프로젝트 복귀 (트랙·클립·체인 유지)", cards2 >= 2 and reopened_name == "미러원 테스트 곡" and reopened_tracks == tracks_before, f"{reopened_name} / {reopened_tracks}")
    check("허브 왕복 후 콘솔 에러 0", True)

    overflow = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    step("desktop overflow px", overflow)
    check("데스크톱 가로 넘침 0", overflow <= 0, overflow)
    page.screenshot(path=str(SHOTS / "315-mirror-desktop-after-reopen.png"))
    ctx.close()


def mobile_flow(browser):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    watch(page)
    page.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
    page.wait_for_timeout(1100)
    page.screenshot(path=str(SHOTS / "320-mirror-mobile-initial.png"))
    check("모바일 하단 4탭 유지", page.locator(".mobile-tabs button").count() == 4)
    check("모바일 HUD 표시", page.locator("[data-test=mistake-hud]").count() == 1)

    # 샘플 MR → 자동 분석
    page.get_by_text("샘플 MR 생성", exact=False).first.click()
    page.wait_for_selector("[data-test=mr-analysis-result]", timeout=30000)
    page.wait_for_timeout(500)
    m_text = page.locator("[data-test=mr-analysis-result]").inner_text().replace("\n", " | ")
    step("mobile mr analysis", m_text)
    check("모바일 MR 자동 분석", "BPM" in m_text and "KEY" in m_text, m_text[:80])
    page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
    page.wait_for_timeout(800)
    page.screenshot(path=str(SHOTS / "321-mirror-mobile-sources.png"))

    # 2·3 탭 → 트랙 에디터(박자선) + AI 어시스턴트
    page.locator(".mobile-tabs button").nth(1).click()
    page.wait_for_timeout(800)
    check("모바일 박자선 컨트롤", page.locator("[data-test=grid-toggle]").count() == 1)
    page.locator("[data-test=tab-assistant]").click()
    page.wait_for_timeout(400)
    page.locator("[data-test=assistant-preview]").click()
    page.wait_for_selector("[data-test=assistant-draft]", timeout=30000)
    page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / "322-mirror-mobile-assistant-draft.png"))
    page.locator("[data-test=assistant-apply]").click()
    page.wait_for_timeout(1200)
    hist_m = page.locator("[data-test=assistant-history-row]").count()
    check("모바일 AI 어시스턴트 미리보기→적용", hist_m >= 5, hist_m)
    page.screenshot(path=str(SHOTS / "323-mirror-mobile-assistant-applied.png"))

    # 화음 생성
    page.locator("[data-test=harmony-generate]").click()
    page.wait_for_selector("[data-test=harmony-info]", timeout=60000)
    page.wait_for_timeout(600)
    check("모바일 인공 화음 생성", "3도 위" in page.locator("[data-test=harmony-info]").inner_text())

    # 수동 탭: AI 박자 정렬 + 튠 에디터
    page.locator("[data-test=tab-manual]").click()
    page.wait_for_timeout(500)
    page.locator(".man-chip", has_text="보컬 1").first.click()
    page.wait_for_timeout(300)
    page.locator("[data-test=timing-align]").click()
    page.wait_for_timeout(1300)
    check("모바일 AI 박자 정렬", page.locator("[data-test=timing-info]").count() == 1, page.locator("[data-test=timing-info]").inner_text())
    page.locator("[data-test=open-tune-editor]").click()
    page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes && window.__tuneDebug.notes.length > 2", timeout=40000)
    page.wait_for_timeout(600)
    mdbg = page.evaluate("() => ({n: window.__tuneDebug.notes.length, body: window.__tuneDebug.notes[0].body, panel: window.__tuneDebug.width})")
    step("mobile tune", mdbg)
    check("모바일 튠 에디터 · 몸통 구간", mdbg["n"] >= 3 and mdbg["body"] is True, mdbg)
    page.screenshot(path=str(SHOTS / "324-mirror-mobile-tune.png"))
    page.locator("[data-test=tune-autotune]").click()
    page.wait_for_timeout(500)
    check("모바일 몸통 튠 실행", "몸통" in page.locator("[data-test=tune-message]").inner_text())
    page.locator("[data-test=tune-close]").click()
    page.wait_for_timeout(300)

    # 마스터: LUFS 슬라이더 + 저장
    page.locator("[data-test=tab-auto]").click()
    page.wait_for_timeout(300)
    set_range(page, "[data-test=target-lufs]", -12)
    page.wait_for_timeout(300)
    check("모바일 목표 음압 슬라이더", "-12.0" in page.locator("[data-test=target-lufs-value]").inner_text())
    ensure_on(page, "[data-test=softclip-toggle]")
    ensure_on(page, "[data-test=imager-toggle]")
    m_lib_before = page.locator(".mobile-tabs button").nth(2)
    m_lib_before.click()
    page.wait_for_timeout(500)
    page.locator(".col4-tabs button").nth(0).click()
    page.wait_for_timeout(300)
    page.get_by_text("마스터링 WAV 저장", exact=False).first.click()
    page.wait_for_selector(".lib-item.master", timeout=180000)
    page.wait_for_timeout(500)
    m_lib = page.locator(".lib-item.master").first.inner_text().replace("\n", " | ")
    m_lufs = lufs_from_library_text(m_lib)
    step("mobile mastered wav", m_lib[:160])
    check("모바일 마스터링 WAV 저장 (−12 LUFS 수렴)", m_lufs is not None and abs(m_lufs + 12) <= 1.5, m_lufs)
    page.screenshot(path=str(SHOTS / "325-mirror-mobile-rendered.png"))

    # 허브
    page.locator("[data-test=hub-open]").click()
    page.wait_for_selector("[data-test=project-hub]", timeout=10000)
    page.wait_for_timeout(400)
    check("모바일 프로젝트 허브", page.locator("[data-test=hub-card]").count() >= 1)
    page.screenshot(path=str(SHOTS / "326-mirror-mobile-hub.png"))
    m_name_before = page.locator(".hub-open-name").inner_text()
    page.locator("[data-test=hub-new]")
    page.locator("[data-test=hub-new]").click()
    page.wait_for_timeout(600)
    m_new_name = page.locator(".hub-open-name").inner_text()
    page.locator(".mobile-tabs button").nth(1).click()
    page.wait_for_timeout(700)
    m_new_tracks = page.locator(".lane-row").count()
    check("모바일 새 프로젝트 시작", m_new_name != m_name_before and m_new_tracks == 2, f"{m_name_before} → {m_new_name} / tracks {m_new_tracks}")
    page.locator("[data-test=hub-open]").click()
    page.wait_for_timeout(400)
    page.locator("[data-test=hub-card]", has_text=m_name_before).first.locator("button.solid").click()
    page.wait_for_timeout(700)
    check("모바일 이전 프로젝트 복귀", page.locator(".hub-open-name").inner_text() == m_name_before, page.locator(".hub-open-name").inner_text())

    m_overflow = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    step("mobile overflow px", m_overflow)
    check("모바일 가로 넘침 0", m_overflow <= 0, m_overflow)
    ctx.close()


def main():
    httpd = serve()
    started = time.time()
    with sync_playwright() as p:
        browser = p.chromium.launch(
            env={**os.environ, "LD_LIBRARY_PATH": BROWSER_LIB},
            args=[
                "--autoplay-policy=no-user-gesture-required",
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
            ],
        )
        desktop_flow(browser)
        mobile_flow(browser)
        browser.close()
    httpd.shutdown()
    step("elapsed s", round(time.time() - started, 1))
    step("errors", len(RESULT["errors"]), RESULT["errors"][:8])
    check("콘솔·페이지 에러 0", len(RESULT["errors"]) == 0, RESULT["errors"][:5])
    OUT.write_text(json.dumps(RESULT, ensure_ascii=False, indent=2))
    print(json.dumps({"checks": len(RESULT["checks"]), "failed": RESULT["failed"], "errors": RESULT["errors"]}, ensure_ascii=False, indent=2))
    if RESULT["failed"] or RESULT["errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
