"""Karaoke MR search on the deployed GitHub Pages build (desktop + mobile).

Proves the new feature works from the real origin (https://mspetter0.github.io), where CORS,
the AudioWorklet base path and the Pages routing are all the production ones:
  1. a real YouTube karaoke search renders results,
  2. selecting one mounts the official embed for that video id,
  3. the CC instrumental download/decode works from the deployed origin (MR track),
  4. mobile 390px search → select → player, no overflow, console errors 0.
"""
import json
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

BROWSER_LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"
URL = "https://mspetter0.github.io/music-studio/"
ROOT = Path("/workspace/projects/music-studio")
SHOTS = ROOT / "screenshots"

RESULT = {"url": URL, "steps": [], "errors": [], "third_party_errors": []}
THIRD_PARTY = ("youtube", "google", "ytimg", "doubleclick", "gstatic", "googlevideo")


def watch(page, tag):
    def on_console(msg):
        if msg.type != "error":
            return
        loc = (msg.location or {}).get("url", "") or ""
        text = f"[{tag}] {msg.text} ({loc})"
        (RESULT["third_party_errors"] if any(d in loc for d in THIRD_PARTY) else RESULT["errors"]).append(text)

    page.on("console", on_console)
    page.on("pageerror", lambda e: RESULT["errors"].append(f"[{tag}] PAGEERROR: {e}"))


def search(page, term):
    page.locator("[data-test=mr-search-input]").fill(term)
    page.locator("[data-test=mr-search-btn]").click()


with sync_playwright() as p:
    browser = p.chromium.launch(
        env={**os.environ, "LD_LIBRARY_PATH": BROWSER_LIB},
        args=["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
    )

    # ------------------------------------------------------------ desktop
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, permissions=["microphone"])
    page = ctx.new_page()
    watch(page, "live-desktop")
    page.goto(URL, wait_until="networkidle")
    page.wait_for_timeout(1200)
    RESULT["steps"].append(("bundle", page.evaluate("() => [...document.scripts].map(s => s.src).find(s => s.includes('index-'))")))

    search(page, "아이유 좋은날")
    page.wait_for_selector("[data-test=mr-result]", timeout=60000)
    page.wait_for_timeout(900)
    cards = page.locator("[data-test=mr-result]")
    RESULT["steps"].append(("live results", cards.count(), "|", cards.first.locator(".mr-title").inner_text(), "|", page.locator("[data-test=mr-status]").inner_text().replace("\n", " ")))
    page.screenshot(path=str(SHOTS / "95-mr-live-desktop.png"))

    cards.first.click()
    page.wait_for_selector("[data-test=mr-player]", timeout=25000)
    page.wait_for_timeout(3000)
    src = page.locator("[data-test=mr-player]").get_attribute("src")
    RESULT["steps"].append(
        (
            "live player",
            src[:70],
            "| error box:",
            page.locator("[data-test=mr-player-error]").inner_text().replace("\n", " ")[:80]
            if page.locator("[data-test=mr-player-error]").count()
            else "none",
        )
    )
    page.screenshot(path=str(SHOTS / "95b-mr-live-desktop-player.png"))

    # CC instrumental downloaded and decoded on the deployed origin.
    # (Individual Jamendo objects can be broken at the CDN edge for one origin — that is what the
    #  in-app "다른 결과를 골라 주세요" path is for — so the test takes the first result that loads.)
    page.locator("[data-test=mr-tab-file]").click()
    page.wait_for_timeout(300)
    search(page, "rock instrumental")
    page.wait_for_selector("[data-test=mr-result]", timeout=60000)
    page.wait_for_timeout(600)
    before = page.locator(".asset-item").count()
    loaded = None
    for idx in range(3):
        card = page.locator("[data-test=mr-result]").nth(idx)
        title = card.locator(".mr-title").inner_text()
        card.locator("[data-test=mr-result-file]").click()
        try:
            page.wait_for_function(f"() => document.querySelectorAll('.asset-item').length > {before}", timeout=45000)
            loaded = title
            break
        except Exception:
            RESULT["steps"].append(("file load failed for", title, "(CDN edge CORS)"))
            page.wait_for_timeout(500)
    assert loaded, "no CC instrumental could be loaded on the deployed origin"
    page.wait_for_timeout(500)
    RESULT["steps"].append(("live MR track", loaded, "|", page.locator(".asset-item").last.inner_text().replace("\n", " | ")))
    page.screenshot(path=str(SHOTS / "95c-mr-live-desktop-file.png"))
    RESULT["steps"].append(("desktop overflow px", page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")))
    ctx.close()

    # ------------------------------------------------------------- mobile
    mctx = browser.new_context(
        viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=["microphone"]
    )
    m = mctx.new_page()
    watch(m, "live-mobile")
    m.goto(URL, wait_until="networkidle")
    m.wait_for_timeout(1200)
    search(m, "임영웅 사랑은 늘 도망가")
    m.wait_for_selector("[data-test=mr-result]", timeout=60000)
    m.wait_for_timeout(900)
    RESULT["steps"].append(("live mobile results", m.locator("[data-test=mr-result]").count()))
    m.screenshot(path=str(SHOTS / "96-mr-live-mobile.png"))
    m.locator("[data-test=mr-result]").first.click()
    m.wait_for_selector("[data-test=mr-player]", timeout=25000)
    m.wait_for_timeout(2500)
    m.locator("[data-test=mr-player-card]").scroll_into_view_if_needed()
    m.wait_for_timeout(300)
    m.screenshot(path=str(SHOTS / "96b-mr-live-mobile-player.png"))
    RESULT["steps"].append(
        (
            "live mobile player",
            m.locator("[data-test=mr-player]").get_attribute("src")[:60],
            "| overflow px",
            m.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth"),
        )
    )
    mctx.close()
    browser.close()

print(json.dumps(RESULT, ensure_ascii=False, indent=2))
(ROOT / "test" / "last-mr-pages.json").write_text(json.dumps(RESULT, ensure_ascii=False, indent=2), encoding="utf-8")
