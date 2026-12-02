"""Manual pitch / beat / key tab verification for STUDIO 4 (desktop + mobile).

Proves the manual values really reach playback and the WAV render:
  - +12 semitones on a soloed vocal doubles the exported fundamental (FFT)
  - 1.15x time-stretch shortens the exported clip (silent tail where audio used to be)
and checks UI wiring: target clip selection, cents, section offsets, nudge,
grid snap / quantize, key detection + one-click MR↔vocal matching, reset.
"""
import json
import os
import threading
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
FIX = ROOT / "test" / "fixtures"
SHOTS.mkdir(exist_ok=True)
FIX.mkdir(exist_ok=True)
PORT = 4192

SET_RANGE = """(el,v)=>{
  const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  s.call(el, String(v));
  el.dispatchEvent(new Event('input', {bubbles:true}));
  el.dispatchEvent(new Event('change', {bubbles:true}));
}"""


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def read_wav(path):
    with wave.open(str(path)) as f:
        n, ch, sr = f.getnframes(), f.getnchannels(), f.getframerate()
        data = np.frombuffer(f.readframes(n), dtype="<i2").astype(np.float32) / 32768.0
    return data.reshape(-1, ch).mean(axis=1), sr


def f0(sig, sr, seconds=0.8):
    seg = sig[: int(sr * seconds)]
    seg = seg[np.abs(seg) > 1e-4]
    if seg.size < 4096:
        return 0.0
    spec = np.abs(np.fft.rfft(seg * np.hanning(seg.size)))
    freqs = np.fft.rfftfreq(seg.size, 1 / sr)
    band = (freqs > 60) & (freqs < 1500)
    return float(freqs[band][np.argmax(spec[band])])


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Quiet, directory=str(DIST)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    result = {"steps": [], "errors": [], "logs": []}
    errors, logs = result["errors"], result["logs"]

    with sync_playwright() as p:
        browser = p.chromium.launch(
            env={**os.environ, 'LD_LIBRARY_PATH': BROWSER_LIB}, args=[
                "--autoplay-policy=no-user-gesture-required",
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
            ]
        )
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
        page = ctx.new_page()
        page.on("console", lambda m: (errors if m.type == "error" else logs).append(m.text))
        page.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))
        page.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        page.wait_for_timeout(900)

        page.get_by_text("샘플 MR 생성", exact=False).first.click()
        page.wait_for_timeout(700)
        page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        page.wait_for_timeout(700)

        # tabs
        result["steps"].append(("tabs", page.locator(".mix-tabs button").count()))
        result["steps"].append(("auto tab selected", page.locator("[data-test=tab-auto]").get_attribute("aria-selected")))
        page.screenshot(path=str(SHOTS / "50-desktop-auto-tab.png"))

        page.locator("[data-test=tab-manual]").click()
        page.wait_for_timeout(600)
        result["steps"].append(("manual selected", page.locator("[data-test=tab-manual]").get_attribute("aria-selected")))
        result["steps"].append(("manual panel", page.locator(".panel.manual").count(), "genre panel", page.locator(".panel.genre").count()))
        result["steps"].append(("mix+master still there", page.locator(".panel.mix").count(), page.locator(".panel.master").count()))
        page.screenshot(path=str(SHOTS / "51-desktop-manual-tab.png"))

        # target clip
        page.locator(".man-chip").nth(1).click()
        page.wait_for_timeout(400)
        result["steps"].append(("target clip", page.locator(".man-clip.on").inner_text()))
        result["steps"].append(("target chips", page.locator(".man-chip").count(), "clips", page.locator(".man-clip").count()))

        # pitch
        page.locator("[data-test=pitch-semis]").evaluate(SET_RANGE, 5)
        page.wait_for_timeout(500)
        page.locator("[data-test=pitch-cents]").evaluate(SET_RANGE, -20)
        page.wait_for_timeout(500)
        result["steps"].append(("pitch note", page.locator(".panel.manual .fx-group").nth(0).locator(".fx-note").inner_text()))
        result["steps"].append(("pitch status", page.locator(".man-status").inner_text().replace("\n", " | ")))

        # section offset at the playhead
        page.locator(".panel.manual").get_by_text("+ 현재 위치", exact=False).click()
        page.wait_for_timeout(500)
        page.locator(".seg-row input[type=range]").first.evaluate(SET_RANGE, -60)
        page.wait_for_timeout(500)
        result["steps"].append(("segments", page.locator(".seg-row").count(), page.locator(".seg-value, .seg-val").first.inner_text()))
        page.screenshot(path=str(SHOTS / "52-desktop-manual-pitch.png"))

        # timing
        page.locator("[data-test=nudge]").evaluate(SET_RANGE, 120)
        page.wait_for_timeout(500)
        result["steps"].append(("nudge status", page.locator(".man-status").inner_text().replace("\n", " | ")))
        page.locator("[data-test=speed]").evaluate(SET_RANGE, 1.15)
        page.wait_for_timeout(600)
        result["steps"].append(("speed status", page.locator(".man-status").inner_text().replace("\n", " | ")))
        result["steps"].append(("clip badge drawn", page.locator(".lane-canvas").count()))

        page.locator(".grid-row .seg button", has_text="1/8").first.click()
        page.wait_for_timeout(300)
        page.get_by_text("클립 스냅", exact=False).first.click()
        page.wait_for_timeout(600)
        page.get_by_text("트랙 퀀타이즈", exact=False).first.click()
        page.wait_for_timeout(600)
        result["steps"].append(("after snap start", page.locator(".panel.manual .fx-group").nth(2).locator(".fx-note").inner_text()))
        page.screenshot(path=str(SHOTS / "53-desktop-manual-timing.png"))

        # key
        page.get_by_text("키 검출", exact=False).first.click()
        page.wait_for_timeout(1200)
        result["steps"].append(("key badges", page.locator(".key-badges").inner_text().replace("\n", " | ")))
        page.get_by_text("MR 키에 보컬 맞추기", exact=False).first.click()
        page.wait_for_timeout(1000)
        key_note = page.locator(".key-info span").inner_text()
        result["steps"].append(("key match note", key_note))
        result["steps"].append(("pitch after match", page.locator(".man-status").inner_text().replace("\n", " | ")))
        page.screenshot(path=str(SHOTS / "54-desktop-manual-key.png"))

        # playback with manual settings applied
        page.locator(".tbtn.play").click()
        page.wait_for_timeout(2600)
        result["steps"].append(("playing", page.locator(".tbtn.play.on").count(), "lufs", page.locator(".mm-lufs").inner_text()))
        page.locator(".tbtn.play").click()
        page.wait_for_timeout(400)

        # ------- audio proof: solo the vocal, then render twice -------
        page.locator(".lane-row").nth(1).locator('.ms-btn[title="솔로"]').click()
        page.wait_for_timeout(300)

        def render(name):
            before = page.locator(".lib-item.master").count()
            page.get_by_text("마스터링 WAV 저장", exact=False).first.click()
            page.wait_for_function(
                f"document.querySelectorAll('.lib-item.master').length > {before}", timeout=180000
            )
            page.wait_for_timeout(500)
            with page.expect_download(timeout=60000) as dl:
                page.locator(".lib-item.master").first.locator('.lib-actions button[title="다운로드"]').click()
            path = FIX / name
            dl.value.save_as(str(path))
            return path

        page.locator(".panel.manual").get_by_text("초기화", exact=False).first.click()
        page.wait_for_timeout(600)
        base_path = render("manual-base.wav")
        base, sr = read_wav(base_path)
        base_f0 = f0(base, sr)
        result["steps"].append(("base wav", round(len(base) / sr, 2), "rms", round(float(np.sqrt(np.mean(base**2))), 4), "f0", round(base_f0, 1)))

        page.locator("[data-test=pitch-semis]").evaluate(SET_RANGE, 12)
        page.wait_for_timeout(600)
        up_path = render("manual-up12.wav")
        up, _ = read_wav(up_path)
        up_f0 = f0(up, sr)
        result["steps"].append(("+12st wav f0", round(up_f0, 1), "ratio", round(up_f0 / base_f0, 3) if base_f0 else None))
        result["steps"].append(("octave shift applied", bool(base_f0) and 1.85 <= up_f0 / base_f0 <= 2.15))

        page.locator("[data-test=pitch-semis]").evaluate(SET_RANGE, 0)
        page.wait_for_timeout(500)
        page.locator("[data-test=speed]").evaluate(SET_RANGE, 1.15)
        page.wait_for_timeout(600)
        fast_path = render("manual-fast.wav")
        fast, _ = read_wav(fast_path)
        win = slice(int(9.7 * sr), int(10.9 * sr))

        def rms(sig, sl):
            part = sig[sl]
            return float(np.sqrt(np.mean(part**2))) if part.size else 0.0

        result["steps"].append(("tail rms base vs 1.15x", round(rms(base, win), 5), round(rms(fast, win), 5)))
        result["steps"].append(("time-stretch shortened audio", rms(fast, win) < rms(base, win) * 0.35))
        fast_f0 = f0(fast, sr)
        result["steps"].append(("pitch kept at 1.15x", round(fast_f0, 1), "base", round(base_f0, 1), "ratio", round(fast_f0 / base_f0, 3) if base_f0 else None))
        result["steps"].append(("time-stretch keeps pitch", bool(base_f0) and 0.95 <= fast_f0 / base_f0 <= 1.06))
        page.screenshot(path=str(SHOTS / "55-desktop-manual-render.png"))
        page.locator(".lane-row").nth(1).locator('.ms-btn[title="솔로"]').click()
        page.wait_for_timeout(300)

        # reset returns to neutral
        page.locator(".panel.manual").get_by_text("초기화", exact=False).first.click()
        page.wait_for_timeout(600)
        result["steps"].append(("after reset", page.locator(".man-status").inner_text().replace("\n", " | ")))

        # manual values survive switching tabs
        page.locator("[data-test=pitch-semis]").evaluate(SET_RANGE, -7)
        page.wait_for_timeout(400)
        page.locator("[data-test=tab-auto]").click()
        page.wait_for_timeout(400)
        page.locator("[data-test=tab-manual]").click()
        page.wait_for_timeout(400)
        result["steps"].append(("value kept across tabs", page.locator(".man-status").inner_text().replace("\n", " | ")))
        page.locator(".panel.manual").get_by_text("초기화", exact=False).first.click()
        page.wait_for_timeout(400)

        result["steps"].append(("desktop overflow px", page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")))
        page.screenshot(path=str(SHOTS / "56-desktop-manual-final.png"))
        ctx.close()

        # ------------------------------- mobile -------------------------------
        mctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        m = mctx.new_page()
        m.on("console", lambda msg: (errors if msg.type == "error" else logs).append(msg.text))
        m.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))
        m.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        m.wait_for_timeout(1000)
        m.get_by_text("샘플 MR 생성", exact=False).first.click()
        m.wait_for_timeout(700)
        m.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        m.wait_for_timeout(700)
        m.locator(".mobile-tabs button").nth(1).click()
        m.wait_for_timeout(800)
        m.locator("[data-test=tab-manual]").click()
        m.wait_for_timeout(700)
        m.screenshot(path=str(SHOTS / "57-mobile-manual-top.png"))
        result["steps"].append(("mobile manual panel", m.locator(".panel.manual").count(), "chips", m.locator(".man-chip").count()))
        tabs_box = m.locator(".mix-tabs").bounding_box()
        result["steps"].append(("mobile tabs box", [round(tabs_box["x"]), round(tabs_box["width"])] if tabs_box else None))

        m.locator(".man-chip").nth(1).click()
        m.wait_for_timeout(400)
        m.locator("[data-test=pitch-semis]").evaluate(SET_RANGE, 3)
        m.wait_for_timeout(400)
        m.locator("[data-test=speed]").evaluate(SET_RANGE, 0.92)
        m.wait_for_timeout(500)
        result["steps"].append(("mobile status", m.locator(".man-status").inner_text().replace("\n", " | ")))
        m.locator(".panel.manual").screenshot(path=str(SHOTS / "58-mobile-manual-panel.png"))

        m.get_by_text("키 검출", exact=False).first.click()
        m.wait_for_timeout(1200)
        result["steps"].append(("mobile key badges", m.locator(".key-badges").inner_text().replace("\n", " | ")))
        m.screenshot(path=str(SHOTS / "59-mobile-manual-key.png"))

        # render on mobile with manual settings active
        m.locator(".mobile-tabs button").nth(2).click()
        m.wait_for_timeout(700)
        m.locator(".col4-tabs button").nth(0).click()
        m.wait_for_timeout(400)
        m.get_by_text("마스터링 WAV 저장", exact=False).first.click()
        m.wait_for_function("document.querySelectorAll('.lib-item.master').length >= 1", timeout=180000)
        m.wait_for_timeout(500)
        result["steps"].append(("mobile mastered wav", m.locator(".lib-item.master").first.inner_text().replace("\n", " | ")[:150]))

        max_right = m.evaluate("() => Math.max(...Array.from(document.querySelectorAll('.mobile-page *')).map(e => e.getBoundingClientRect().right))")
        result["steps"].append(("mobile overflow px", m.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")))
        result["steps"].append(("mobile max right", round(max_right)))
        m.screenshot(path=str(SHOTS / "60-mobile-final.png"))
        mctx.close()
        browser.close()

    httpd.shutdown()
    result["logs"] = logs[-10:]
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
