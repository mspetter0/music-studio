"""Genre preset + reference matching verification for STUDIO 4.

Covers desktop (1440x900) and mobile (390x844):
  - genre chip click applies EQ / comp / limiter / target LUFS / pitch strength
  - reference song-title text matching (auto mix + master, result notes)
  - generated sample-reference matching (real FFT/LUFS/crest analysis)
  - uploaded reference audio file matching (MP3/WAV decode path)
  - regression: BEFORE/AFTER, AI auto fix, mastered WAV save, lyrics tab,
    cover studio, AI API modal, console errors 0, no horizontal overflow
"""
import json
import os
import math
import random
import struct
import threading
import wave
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

BROWSER_LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SHOTS = ROOT / "screenshots"
FIXTURES = ROOT / "test" / "fixtures"
SHOTS.mkdir(exist_ok=True)
FIXTURES.mkdir(exist_ok=True)
REF_WAV = FIXTURES / "reference-tone.wav"

PORT = 4191


def make_reference_wav(path: Path, seconds: float = 8.0, sr: int = 44100):
    """A small stereo reference clip: chord bed, bass, hats and a little air."""
    if path.exists():
        return
    n = int(seconds * sr)
    rnd = random.Random(7)
    left = [0.0] * n
    right = [0.0] * n
    beats = int(seconds / 0.5)
    for b in range(beats):
        t0 = b * 0.5
        root = 110.0 * (2 ** ((0, 3, 5, 3)[b % 4] / 12))  # A minor-ish
        for k, semi in enumerate((0, 7, 12, 15)):
            f = root * (2 ** (semi / 12))
            amp = 0.16 if k else 0.2
            start = int(t0 * sr)
            for i in range(int(0.48 * sr)):
                idx = start + i
                if idx >= n:
                    break
                t = i / sr
                env = min(1.0, t / 0.01) * max(0.0, min(1.0, (0.48 - t) / 0.18))
                v = math.sin(2 * math.pi * f * t) * amp * env
                left[idx] += v * (0.85 if k % 2 else 1.0)
                right[idx] += v * (1.0 if k % 2 else 0.85)
        # bass
        start = int(t0 * sr)
        for i in range(int(0.42 * sr)):
            idx = start + i
            if idx >= n:
                break
            t = i / sr
            v = math.sin(2 * math.pi * (root / 2) * t) * 0.3 * math.exp(-t * 7)
            left[idx] += v
            right[idx] += v
        # hats / air
        prev = 0.0
        for i in range(int(0.08 * sr)):
            idx = start + i
            if idx >= n:
                break
            t = i / sr
            w = rnd.random() * 2 - 1
            hp = w - prev * 0.92
            prev = w
            v = hp * 0.12 * math.exp(-t * 55)
            left[idx] += v * 0.9
            right[idx] += v
    with wave.open(str(path), "w") as f:
        f.setnchannels(2)
        f.setsampwidth(2)
        f.setframerate(sr)
        frames = bytearray()
        for i in range(n):
            frames += struct.pack("<hh", int(max(-1, min(1, left[i])) * 32000), int(max(-1, min(1, right[i])) * 32000))
        f.writeframes(bytes(frames))


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve():
    handler = partial(QuietHandler, directory=str(DIST))
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def attach(page, errors, logs):
    page.on("console", lambda m: (errors if m.type == "error" else logs).append(m.text))
    page.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))


def master_eq(page):
    """Text values of the three master EQ knobs (LOW / MID / HIGH)."""
    vals = page.locator(".panel.master .fx-group").nth(1).locator(".knob-value").all_inner_texts()
    return vals


def overflow_px(page):
    return page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")


def main():
    make_reference_wav(REF_WAV)
    httpd = serve()
    result = {"steps": [], "errors": [], "logs": []}
    errors = result["errors"]
    logs = result["logs"]

    with sync_playwright() as p:
        browser = p.chromium.launch(
            env={**os.environ, 'LD_LIBRARY_PATH': BROWSER_LIB}, args=[
                "--autoplay-policy=no-user-gesture-required",
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
            ]
        )
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
        page = ctx.new_page()
        attach(page, errors, logs)
        page.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        page.wait_for_timeout(900)
        page.screenshot(path=str(SHOTS / "30-genre-initial.png"))

        # ---------------- material for the mix ----------------
        page.get_by_text("샘플 MR 생성", exact=False).first.click()
        page.wait_for_timeout(700)
        page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        page.wait_for_timeout(600)
        page.get_by_text("테스트 오디오", exact=False).first.click()
        page.wait_for_timeout(600)
        result["steps"].append(("clips", page.locator(".lane-canvas").count()))

        chips = page.locator(".genre-chip")
        result["steps"].append(("genre chips", chips.count()))
        result["steps"].append(("chips top of col3", page.locator(".col-3 .col-body > .panel.genre").count()))

        # ---------------- 1) genre preset click ----------------
        page.locator(".genre-chip", has_text="발라드").first.click()
        page.wait_for_timeout(700)
        result["steps"].append(("발라드 active", page.locator(".genre-chip.on .gc-name").inner_text()))
        result["steps"].append(("master EQ after 발라드", master_eq(page)))
        result["steps"].append(("badge", page.locator(".gr-badge").inner_text()))
        result["steps"].append(("limiter label", page.locator(".panel.master .fx-group", has_text="리미터").locator(".fx-head span").first.inner_text()))
        page.locator(".panel.genre").screenshot(path=str(SHOTS / "31-genre-ballad.png"))

        page.locator(".genre-chip", has_text="랩").first.click()
        page.wait_for_timeout(700)
        result["steps"].append(("힙합 master EQ", master_eq(page)))
        result["steps"].append(("힙합 target label", page.locator(".panel.master .fx-group", has_text="리미터").locator(".fx-head span").first.inner_text()))
        page.locator(".col-3").screenshot(path=str(SHOTS / "32-desktop-genre-hiphop.png"))

        # ---------------- 2) text reference ----------------
        page.locator(".genre-chip", has_text="발라드").first.click()
        page.wait_for_timeout(500)
        page.locator(".ref-input").fill("폴킴 - 너를 만나")
        page.get_by_text("레퍼런스 느낌 적용", exact=False).first.click()
        page.wait_for_selector(".genre-progress", timeout=30000)
        page.wait_for_selector(".gr-badge", timeout=180000)
        page.wait_for_function("() => !document.querySelector('.genre-progress')", timeout=180000)
        page.wait_for_timeout(400)
        text_badge = page.locator(".gr-badge").inner_text()
        text_notes = page.locator(".gr-notes").inner_text()
        result["steps"].append(("text badge", text_badge))
        result["steps"].append(("text notes", text_notes.replace("\n", " | ")[:420]))
        result["steps"].append(("text meta", page.locator(".gr-meta").inner_text().replace("\n", " | ")))
        result["steps"].append(("text EQ knobs", master_eq(page)))
        page.locator(".panel.genre").screenshot(path=str(SHOTS / "33-genre-text-match.png"))

        # ---------------- 3) sample reference ----------------
        page.get_by_text("샘플 레퍼런스 생성", exact=False).first.click()
        page.wait_for_selector(".genre-progress", timeout=30000)
        page.wait_for_function("() => !document.querySelector('.genre-progress')", timeout=180000)
        page.wait_for_timeout(500)
        result["steps"].append(("sample badge", page.locator(".gr-badge").inner_text()))
        result["steps"].append(("sample ref stats", page.locator(".ref-stats").inner_text().replace("\n", " | ")))
        result["steps"].append(("sample EQ knobs", master_eq(page)))
        page.locator(".panel.genre").screenshot(path=str(SHOTS / "34-genre-sample-match.png"))

        # ---------------- 4) uploaded audio file ----------------
        page.locator("[data-testid=reference-file]").set_input_files(str(REF_WAV))
        page.wait_for_selector(".genre-progress", timeout=30000)
        page.wait_for_function("() => !document.querySelector('.genre-progress')", timeout=180000)
        page.wait_for_timeout(500)
        result["steps"].append(("file badge", page.locator(".gr-badge").inner_text()))
        result["steps"].append(("file ref label", page.locator(".ref-stats > span").nth(1).inner_text()))
        result["steps"].append(("file meta", page.locator(".gr-meta").inner_text().replace("\n", " | ")))
        page.locator(".panel.genre").screenshot(path=str(SHOTS / "35-genre-file-match.png"))
        page.screenshot(path=str(SHOTS / "36-desktop-genre-panel.png"))

        # sample preview button exists after generation
        result["steps"].append(("sample preview btn", page.locator(".ref-block .row-2 button", has_text="▶").count()))

        # ---------------- 5) regression: existing column-3 features ----------------
        page.locator(".ab-toggle button").nth(0).click()
        page.wait_for_timeout(400)
        result["steps"].append(("ab before", page.locator(".ab-note.before").count()))
        page.locator(".ab-toggle button").nth(1).click()
        page.wait_for_timeout(300)

        page.get_by_text("AI 자동 수정", exact=False).first.click()
        page.wait_for_selector(".ai-result", timeout=180000)
        page.wait_for_timeout(500)
        result["steps"].append(("ai result", page.locator(".ai-result .ai-metrics").inner_text().replace("\n", " | ")))
        page.screenshot(path=str(SHOTS / "37-desktop-ai-after-genre.png"))

        page.get_by_text("마스터링 WAV 저장", exact=False).first.click()
        page.wait_for_selector(".lib-item.master", timeout=180000)
        page.wait_for_timeout(400)
        result["steps"].append(("mastered wav", page.locator(".lib-item.master").first.inner_text().replace("\n", " | ")[:160]))

        page.locator(".tbtn.play").click()
        page.wait_for_timeout(2200)
        result["steps"].append(("playing", page.locator(".tbtn.play.on").count(), "lufs", page.locator(".mm-lufs").inner_text()))
        page.screenshot(path=str(SHOTS / "38-desktop-playing.png"))
        page.locator(".tbtn.play").click()
        page.wait_for_timeout(300)

        # ---------------- 6) regression: lyrics, cover, api modal ----------------
        page.locator(".col4-tabs button").nth(1).click()
        page.wait_for_timeout(500)
        result["steps"].append(("lyrics tab", page.locator(".lyrics-editor textarea").count()))
        page.locator(".col4-tabs button").nth(0).click()
        page.wait_for_timeout(300)

        page.get_by_text("앨범 커버 추천 스튜디오", exact=False).first.click()
        page.wait_for_timeout(1400)
        page.get_by_text("시안 4종 생성", exact=False).first.click()
        page.wait_for_timeout(1200)
        result["steps"].append(("cover candidates", page.locator(".candidate").count()))
        page.screenshot(path=str(SHOTS / "39-cover-studio.png"))
        page.locator(".view-tabs button").nth(0).click()
        page.wait_for_timeout(800)

        page.get_by_text("AI API 설정", exact=False).first.click()
        page.wait_for_timeout(600)
        result["steps"].append(("api modes", page.locator(".mode-card").count()))
        page.locator(".modal .icon-btn").click()
        page.wait_for_timeout(300)

        result["steps"].append(("desktop overflow px", overflow_px(page)))
        boxes = page.locator(".col").evaluate_all(
            "els => els.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)] })"
        )
        result["steps"].append(("column boxes", boxes))
        page.screenshot(path=str(SHOTS / "40-desktop-final.png"))
        ctx.close()

        # ---------------- mobile ----------------
        mctx = browser.new_context(
            viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True
        )
        mpage = mctx.new_page()
        attach(mpage, errors, logs)
        mpage.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        mpage.wait_for_timeout(1000)
        mpage.get_by_text("샘플 MR 생성", exact=False).first.click()
        mpage.wait_for_timeout(700)
        mpage.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        mpage.wait_for_timeout(600)
        mpage.locator(".mobile-tabs button").nth(1).click()
        mpage.wait_for_timeout(900)
        mpage.screenshot(path=str(SHOTS / "41-mobile-mix-top.png"))

        result["steps"].append(("mobile genre panel", mpage.locator(".panel.genre").count()))
        result["steps"].append(("mobile chips", mpage.locator(".genre-chip").count()))
        chip_box = mpage.locator(".genre-chips").bounding_box()
        result["steps"].append(("chips box", [round(chip_box["x"]), round(chip_box["width"])] if chip_box else None))

        mpage.locator(".genre-chip", has_text="재즈").first.click()
        mpage.wait_for_timeout(600)
        result["steps"].append(("mobile active", mpage.locator(".genre-chip.on .gc-name").inner_text()))
        result["steps"].append(("mobile badge", mpage.locator(".gr-badge").inner_text()))
        mpage.locator(".panel.genre").screenshot(path=str(SHOTS / "42-mobile-genre-jazz.png"))

        mpage.locator(".ref-input").fill("빌 에반스 재즈")
        mpage.get_by_text("레퍼런스 느낌 적용", exact=False).first.click()
        mpage.wait_for_selector(".genre-progress", timeout=30000)
        mpage.wait_for_function("() => !document.querySelector('.genre-progress')", timeout=180000)
        mpage.wait_for_timeout(400)
        result["steps"].append(("mobile text badge", mpage.locator(".gr-badge").inner_text()))
        mpage.locator(".panel.genre").screenshot(path=str(SHOTS / "43-mobile-genre-text.png"))

        mpage.get_by_text("샘플 레퍼런스 생성", exact=False).first.click()
        mpage.wait_for_selector(".genre-progress", timeout=30000)
        mpage.wait_for_function("() => !document.querySelector('.genre-progress')", timeout=180000)
        mpage.wait_for_timeout(400)
        result["steps"].append(("mobile sample badge", mpage.locator(".gr-badge").inner_text()))
        mpage.screenshot(path=str(SHOTS / "44-mobile-genre-sample.png"))

        # mobile still has mixing / mastering panels below
        result["steps"].append(("mobile mix panel", mpage.locator(".panel.mix").count(), mpage.locator(".panel.master").count()))
        result["steps"].append(("mobile overflow px", overflow_px(mpage)))
        max_right = mpage.evaluate(
            "() => Math.max(...Array.from(document.querySelectorAll('.mobile-page .panel, .mobile-page .mix-tabs, .mobile-head')).map(e => e.getBoundingClientRect().right))"
        )
        result["steps"].append(("mobile max right", round(max_right)))

        mpage.locator(".mobile-tabs button").nth(2).click()
        mpage.wait_for_timeout(700)
        mpage.locator(".col4-tabs button").nth(0).click()
        mpage.wait_for_timeout(400)
        mpage.get_by_text("마스터링 WAV 저장", exact=False).first.click()
        mpage.wait_for_function("document.querySelectorAll('.lib-item').length >= 1", timeout=180000)
        mpage.wait_for_timeout(400)
        result["steps"].append(("mobile lib items", mpage.locator(".lib-item").count()))
        mpage.screenshot(path=str(SHOTS / "45-mobile-files.png"))
        mctx.close()
        browser.close()

    httpd.shutdown()
    result["logs"] = logs[-15:]
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
