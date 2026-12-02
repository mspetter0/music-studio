"""End-to-end verification for STUDIO 4 (desktop 1440x900 + mobile 390x844)."""
import json
import os
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

BROWSER_LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SHOTS = ROOT / "screenshots"
SHOTS.mkdir(exist_ok=True)

PORT = 4188


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):  # silence
        pass


def serve():
    handler = partial(QuietHandler, directory=str(DIST))
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def attach(page, errors, logs):
    page.on("console", lambda m: (errors if m.type == "error" else logs).append(m.text))
    page.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))


def main():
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
        page.screenshot(path=str(SHOTS / "01-desktop-initial.png"))
        result["steps"].append(("initial", page.locator(".col").count(), page.locator(".topbar").count()))

        # 1) sample MR
        page.get_by_text("샘플 MR 생성", exact=False).first.click()
        page.wait_for_timeout(600)
        result["steps"].append(("sample MR clips", page.locator(".lane-canvas").count()))

        # 2) virtual mic take
        page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        page.wait_for_timeout(500)

        # 3) test audio
        page.get_by_text("테스트 오디오", exact=False).first.click()
        page.wait_for_timeout(500)

        # 4) virtual instrument track
        page.get_by_text("트랙에 추가", exact=False).first.click()
        page.wait_for_timeout(600)
        page.screenshot(path=str(SHOTS / "02-desktop-tracks.png"))
        result["steps"].append(
            ("tracks", page.locator(".lane-row").count(), "clips", page.locator(".lib-item").count())
        )

        # 5) select a clip and split at playhead
        page.locator(".lane-canvas").nth(1).click(position={"x": 120, "y": 40})
        page.wait_for_timeout(200)
        page.get_by_text("나누기", exact=False).first.click()
        page.wait_for_timeout(400)
        page.wait_for_timeout(400)
        result["steps"].append(("takes after split", page.locator(".take-item").count()))

        # 6) AI auto fix
        page.get_by_text("AI 자동 수정", exact=False).first.click()
        page.wait_for_selector(".ai-result", timeout=120000)
        page.wait_for_timeout(600)
        ai_text = page.locator(".ai-result").inner_text()
        result["steps"].append(("ai result", ai_text.replace("\n", " | ")[:240]))
        page.screenshot(path=str(SHOTS / "03-desktop-ai-result.png"))

        # 7) transport / meters
        page.locator(".tbtn.play").click()
        page.wait_for_timeout(2500)
        page.screenshot(path=str(SHOTS / "04-desktop-playing.png"))
        playing = page.locator(".tbtn.play.on").count()
        level = page.locator(".master-meters .meter-fill").first.evaluate("el => el.style.width")
        lufs = page.locator(".mm-lufs").inner_text()
        result["steps"].append(("playing", playing, "peak bar", level, "lufs", lufs))
        page.locator(".tbtn.play").click()
        page.wait_for_timeout(400)

        # 7b) A/B bypass toggle
        page.locator(".ab-toggle button").nth(0).click()
        page.wait_for_timeout(500)
        result["steps"].append(("ab before", page.locator(".ab-note.before").count()))
        page.screenshot(path=str(SHOTS / "04b-desktop-before.png"))
        page.locator(".ab-toggle button").nth(1).click()
        page.wait_for_timeout(400)

        # 8) render mastered WAV into library
        page.get_by_text("마스터링 WAV 저장", exact=False).first.click()
        page.wait_for_selector(".lib-item.master", timeout=120000)
        page.wait_for_timeout(500)
        lib_text = page.locator(".lib-item").first.inner_text()
        result["steps"].append(("library", lib_text.replace("\n", " | ")[:200]))
        page.screenshot(path=str(SHOTS / "05-desktop-library.png"))

        # 9) mixdown (before mixing)
        page.get_by_text("믹스다운 (믹싱 전)", exact=False).first.click()
        page.wait_for_function("document.querySelectorAll('.lib-item').length >= 2", timeout=120000)
        page.wait_for_timeout(400)
        result["steps"].append(("library count", page.locator(".lib-item").count()))

        # 10) lyrics tab
        page.locator(".col4-tabs button").nth(1).click()
        page.wait_for_timeout(500)
        page.screenshot(path=str(SHOTS / "06-desktop-lyrics-tab.png"))
        page.locator(".lyrics-editor textarea").fill("[Verse]\n새벽 공기가 조금씩 밝아올 때\n[Chorus]\n조금 늦어도 괜찮아")
        page.wait_for_timeout(500)
        page.get_by_text("보기", exact=True).first.click()
        page.wait_for_timeout(400)
        page.screenshot(path=str(SHOTS / "07-desktop-lyrics-view.png"))

        # 11) cover studio
        page.get_by_text("앨범 커버 추천 스튜디오", exact=False).first.click()
        page.wait_for_timeout(1500)
        page.screenshot(path=str(SHOTS / "08-cover-studio.png"))
        page.get_by_text("시안 4종 생성", exact=False).first.click()
        page.wait_for_timeout(1200)
        page.locator(".candidate").nth(2).click()
        page.wait_for_timeout(600)
        page.screenshot(path=str(SHOTS / "09-cover-selected.png"))
        result["steps"].append(("candidates", page.locator(".candidate").count()))

        # tweak title position via slider
        slider = page.locator(".refine-range input[type=range]").nth(1)
        slider.evaluate("el => { el.value = 6; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); }")
        page.wait_for_timeout(800)
        page.screenshot(path=str(SHOTS / "10-cover-tweaked.png"))

        # download PNG
        with page.expect_download(timeout=60000) as dl_info:
            page.get_by_text("PNG 다운로드", exact=False).first.click()
        download = dl_info.value
        png_path = SHOTS / "cover-export.png"
        download.save_as(str(png_path))
        result["steps"].append(("download", download.suggested_filename, png_path.stat().st_size))

        from PIL import Image

        img = Image.open(png_path)
        result["steps"].append(("cover size", img.size))
        page.wait_for_timeout(800)
        page.screenshot(path=str(SHOTS / "11-cover-saved.png"))
        result["steps"].append(("covers saved", page.locator(".cover-item").count()))
        result["steps"].append(("linked wav rows", page.locator(".linked-row").count()))

        # 11b) lyrics persistence after reload
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(900)
        page.locator(".col4-tabs button").nth(1).click()
        page.wait_for_timeout(400)
        page.locator(".lyrics-tools .seg button").nth(0).click()
        page.wait_for_timeout(300)
        persisted = page.locator(".lyrics-editor textarea").input_value()
        result["steps"].append(("lyrics persisted", "조금 늦어도" in persisted))
        page.screenshot(path=str(SHOTS / "12-desktop-lyrics-persist.png"))

        # 11c) desktop 4-column geometry
        boxes = page.locator(".col").evaluate_all("els => els.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)] })")
        result["steps"].append(("column boxes", boxes))


        # 13) modals
        page.get_by_text("AI API 설정", exact=False).first.click()
        page.wait_for_timeout(600)
        page.screenshot(path=str(SHOTS / "13-api-modal.png"))
        result["steps"].append(("api modes", page.locator(".mode-card").count()))
        page.locator(".modal .icon-btn").click()
        page.wait_for_timeout(300)
        page.locator(".icon-btn.ghost").click()
        page.wait_for_timeout(500)
        page.screenshot(path=str(SHOTS / "14-help-modal.png"))
        page.locator(".modal .icon-btn").click()
        page.wait_for_timeout(300)

        ctx.close()

        # ---------------- mobile ----------------
        mctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            is_mobile=True,
            has_touch=True,
        )
        mpage = mctx.new_page()
        attach(mpage, errors, logs)
        mpage.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        mpage.wait_for_timeout(1000)
        mpage.screenshot(path=str(SHOTS / "20-mobile-sources.png"))
        result["steps"].append(("mobile tabs", mpage.locator(".mobile-tabs button").count()))

        mpage.get_by_text("샘플 MR 생성", exact=False).first.click()
        mpage.wait_for_timeout(700)
        mpage.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        mpage.wait_for_timeout(500)
        mpage.screenshot(path=str(SHOTS / "21-mobile-sources-filled.png"))

        mpage.locator(".mobile-tabs button").nth(1).click()
        mpage.wait_for_timeout(900)
        mpage.screenshot(path=str(SHOTS / "22-mobile-mix.png"))

        # AI on mobile
        mpage.get_by_text("AI 자동 수정", exact=False).first.click()
        mpage.wait_for_selector(".ai-result", timeout=120000)
        mpage.wait_for_timeout(500)
        mpage.screenshot(path=str(SHOTS / "23-mobile-ai.png"))

        mpage.locator(".mobile-tabs button").nth(2).click()
        mpage.wait_for_timeout(700)
        mpage.screenshot(path=str(SHOTS / "24-mobile-lyrics.png"))
        mpage.locator(".col4-tabs button").nth(0).click()
        mpage.wait_for_timeout(500)
        mpage.get_by_text("마스터링 WAV 저장", exact=False).first.click()
        mpage.wait_for_function("document.querySelectorAll('.lib-item').length >= 1", timeout=120000)
        mpage.wait_for_timeout(500)
        mpage.screenshot(path=str(SHOTS / "25-mobile-files.png"))
        result["steps"].append(("mobile lib items", mpage.locator(".lib-item").count()))

        mpage.locator(".mobile-tabs button").nth(3).click()
        mpage.wait_for_timeout(1500)
        mpage.screenshot(path=str(SHOTS / "26-mobile-cover.png"))
        mpage.get_by_text("시안 4종 생성", exact=False).first.click()
        mpage.wait_for_timeout(1200)
        mpage.screenshot(path=str(SHOTS / "27-mobile-cover-generated.png"))

        # horizontal overflow check
        overflow = mpage.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        result["steps"].append(("mobile overflow px", overflow))

        mctx.close()
        browser.close()

    httpd.shutdown()
    result["logs"] = logs[-20:]
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
