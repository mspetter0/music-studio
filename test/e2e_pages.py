"""Verify the deployed GitHub Pages build of STUDIO 4 (desktop + mobile)."""
import json
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

BROWSER_LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"

URL = "https://mspetter0.github.io/music-studio/"
ROOT = Path("/workspace/projects/music-studio")
SHOTS = ROOT / "screenshots"

SET_RANGE = """(el,v)=>{
  const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  s.call(el, String(v));
  el.dispatchEvent(new Event('input', {bubbles:true}));
  el.dispatchEvent(new Event('change', {bubbles:true}));
}"""

result = {"steps": [], "errors": [], "failed": []}


def watch(page):
    page.on("console", lambda m: result["errors"].append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: result["errors"].append("PAGEERROR: " + str(e)))
    page.on("requestfailed", lambda r: result["failed"].append(f"{r.url} {r.failure}"))
    page.on("response", lambda r: result["failed"].append(f"{r.status} {r.url}") if r.status >= 400 else None)


with sync_playwright() as p:
    browser = p.chromium.launch(
        env={**os.environ, 'LD_LIBRARY_PATH': BROWSER_LIB}, args=[
            "--autoplay-policy=no-user-gesture-required",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
        ]
    )
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    watch(page)
    page.goto(URL, wait_until="networkidle")
    page.wait_for_timeout(1200)
    result["steps"].append(("title", page.title()))
    result["steps"].append(("columns", page.locator(".col").count()))
    page.screenshot(path=str(SHOTS / "70-pages-desktop-initial.png"))

    page.get_by_text("샘플 MR 생성", exact=False).first.click()
    page.wait_for_timeout(800)
    page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
    page.wait_for_timeout(800)

    # genre preset
    page.locator(".genre-chip", has_text="R&B").first.click()
    page.wait_for_timeout(700)
    result["steps"].append(("genre badge", page.locator(".gr-badge").inner_text()))
    result["steps"].append(("master eq", page.locator(".panel.master .fx-group").nth(1).locator(".knob-value").all_inner_texts()))

    # text reference
    page.locator(".ref-input").fill("빈지노 - Aqua Man")
    page.get_by_text("레퍼런스 느낌 적용", exact=False).first.click()
    page.wait_for_selector(".genre-progress", timeout=30000)
    page.wait_for_function("() => !document.querySelector('.genre-progress')", timeout=180000)
    page.wait_for_timeout(500)
    result["steps"].append(("reference badge", page.locator(".gr-badge").inner_text()))
    page.screenshot(path=str(SHOTS / "71-pages-desktop-reference.png"))

    # playback through the deployed AudioWorklet path
    page.locator(".tbtn.play").click()
    page.wait_for_timeout(2500)
    result["steps"].append(("playing", page.locator(".tbtn.play.on").count(), "lufs", page.locator(".mm-lufs").inner_text()))
    page.locator(".tbtn.play").click()
    page.wait_for_timeout(400)

    # manual tab
    page.locator("[data-test=tab-manual]").click()
    page.wait_for_timeout(600)
    result["steps"].append(("manual panel", page.locator(".panel.manual").count()))
    page.locator(".man-chip").nth(1).click()
    page.wait_for_timeout(300)
    page.locator("[data-test=pitch-semis]").evaluate(SET_RANGE, 4)
    page.wait_for_timeout(500)
    page.locator("[data-test=speed]").evaluate(SET_RANGE, 1.08)
    page.wait_for_timeout(600)
    result["steps"].append(("manual status", page.locator(".man-status").inner_text().replace("\n", " | ")))
    page.get_by_text("키 검출", exact=False).first.click()
    page.wait_for_timeout(1300)
    result["steps"].append(("key badges", page.locator(".key-badges").inner_text().replace("\n", " | ")))
    page.screenshot(path=str(SHOTS / "72-pages-desktop-manual.png"))

    # graphic tune editor on the deployed build
    page.locator("[data-test=open-tune-editor]").click()
    page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes.length > 0", timeout=40000)
    page.wait_for_timeout(800)
    dbg = page.evaluate("() => window.__tuneDebug")
    result["steps"].append(("tune blobs", len(dbg["notes"]), page.locator("[data-test=tune-note-count]").inner_text()))
    page.screenshot(path=str(SHOTS / "76-pages-desktop-tune.png"))
    tbox = page.locator("[data-test=tune-grid]").bounding_box()
    tn = dbg["notes"][1]
    tx, ty = tbox["x"] + tn["x"], tbox["y"] + tn["y"]
    page.mouse.move(tx, ty)
    page.mouse.down()
    for k in range(1, 4):
        page.mouse.move(tx, ty - k * dbg["rowH"], steps=1)
    page.mouse.up()
    page.wait_for_timeout(600)
    result["steps"].append(("tune drag", page.evaluate("() => window.__tuneDebug.notes[1]")["semis"], page.locator("[data-test=tune-selected]").inner_text()))
    page.locator("[data-test=tune-autotune]").click()
    page.wait_for_timeout(700)
    result["steps"].append(("tune autotune", page.locator("[data-test=tune-message]").inner_text(), page.locator("[data-test=tune-drift]").inner_text()))
    page.screenshot(path=str(SHOTS / "76b-pages-desktop-tune-autotune.png"))
    page.locator("[data-test=tune-close]").click()
    page.wait_for_timeout(400)

    # WAV render on the deployed build
    page.locator(".mobile-tabs").count()  # no-op for desktop
    page.get_by_text("마스터링 WAV 저장", exact=False).first.click()
    page.wait_for_selector(".lib-item.master", timeout=180000)
    page.wait_for_timeout(600)
    result["steps"].append(("mastered wav", page.locator(".lib-item.master").first.inner_text().replace("\n", " | ")[:140]))
    result["steps"].append(("desktop overflow px", page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")))
    result["steps"].append(("desktop errors", len(result["errors"])))
    ctx.close()

    # ---------------- mobile ----------------
    mctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    m = mctx.new_page()
    watch(m)
    m.goto(URL, wait_until="networkidle")
    m.wait_for_timeout(1200)
    m.screenshot(path=str(SHOTS / "73-pages-mobile-initial.png"))
    result["steps"].append(("mobile tabs", m.locator(".mobile-tabs button").count()))
    m.get_by_text("샘플 MR 생성", exact=False).first.click()
    m.wait_for_timeout(800)
    m.get_by_text("가상 마이크로 테이크", exact=False).first.click()
    m.wait_for_timeout(1000)
    m.locator(".mobile-tabs button").nth(1).click()
    m.wait_for_timeout(900)
    m.locator(".genre-chip", has_text="발라드").first.click()
    m.wait_for_timeout(700)
    result["steps"].append(("mobile genre badge", m.locator(".gr-badge").inner_text()))
    m.screenshot(path=str(SHOTS / "74-pages-mobile-genre.png"))

    m.locator("[data-test=tab-manual]").click()
    m.wait_for_timeout(700)
    m.locator(".man-chip").nth(1).click()
    m.wait_for_timeout(300)
    m.locator("[data-test=pitch-semis]").evaluate(SET_RANGE, -2)
    m.wait_for_timeout(500)
    result["steps"].append(("mobile manual status", m.locator(".man-status").inner_text().replace("\n", " | ")))
    m.screenshot(path=str(SHOTS / "75-pages-mobile-manual.png"))
    m.locator("[data-test=open-tune-editor]").click()
    m.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes.length > 0", timeout=40000)
    m.wait_for_timeout(900)
    m.screenshot(path=str(SHOTS / "77-pages-mobile-tune.png"))
    result["steps"].append(("mobile tune blobs", m.evaluate("() => window.__tuneDebug.notes.length")))
    m.locator("[data-test=tune-close]").click()
    m.wait_for_timeout(300)
    result["steps"].append(("mobile overflow px", m.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")))
    result["steps"].append(("mobile errors", len(result["errors"])))
    mctx.close()
    browser.close()

print(json.dumps(result, ensure_ascii=False, indent=2))
