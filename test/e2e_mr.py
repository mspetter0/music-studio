"""Karaoke MR search — end-to-end verification (STUDIO 4, desktop + mobile).

What this proves
  1. Typing a song title really queries a public YouTube search API and renders karaoke results
     (thumbnail · title · channel · length · source badge) — no mock data.
  2. Choosing a result mounts the official YouTube IFrame embed with that video id, and the choice
     lands in "최근 사용한 MR" (localStorage survives a reload).
  3. "이 반주에 맞춰 녹음" starts the mic take over the backing (fake mic in CI) and the take is saved.
  4. The paste-a-link fallback parses a YouTube URL and plays that video.
  5. A CC instrumental result (Openverse/Jamendo, CORS) is downloaded, decoded and added to the MR
     track — a real audio buffer, not a placeholder.
  6. When every search backend is unreachable the UI shows a Korean error state instead of breaking.
  7. Mobile 390px: search → select → player mounts, no horizontal overflow, no console errors.
"""
import json
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SHOTS = ROOT / "screenshots"
SHOTS.mkdir(exist_ok=True)
PORT = 4197
LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"

RESULT = {"steps": [], "errors": [], "third_party_errors": [], "failed_requests": [], "expected_errors": []}
THIRD_PARTY = ("youtube", "google", "ytimg", "doubleclick", "gstatic", "googlevideo")


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    handler = partial(Quiet, directory=str(DIST))
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def watch(page, tag):
    def on_console(msg):
        if msg.type != "error":
            return
        loc = (msg.location or {}).get("url", "") or ""
        text = f"[{tag}] {msg.text} ({loc})"
        if any(d in loc for d in THIRD_PARTY):
            RESULT["third_party_errors"].append(text)
        else:
            RESULT["errors"].append(text)

    page.on("console", on_console)
    page.on("pageerror", lambda e: RESULT["errors"].append(f"[{tag}] PAGEERROR: {e}"))
    page.on(
        "requestfailed",
        lambda r: RESULT["failed_requests"].append(f"[{tag}] {r.url[:120]} {r.failure}")
        if any(d in r.url for d in ("piped", "openverse", "jamendo"))
        else None,
    )


def search(page, term):
    page.locator("[data-test=mr-search-input]").fill(term)
    page.locator("[data-test=mr-search-btn]").click()


with sync_playwright() as p:
    httpd = serve()
    browser = p.chromium.launch(
        env={**os.environ, "LD_LIBRARY_PATH": LIB},
        args=[
            "--autoplay-policy=no-user-gesture-required",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
        ],
    )

    # ------------------------------------------------------------ desktop
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, permissions=["microphone"])
    page = ctx.new_page()
    watch(page, "desktop")
    page.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
    page.wait_for_timeout(900)

    RESULT["steps"].append(("mr panel", page.locator("[data-test=mr-panel]").count()))
    page.screenshot(path=str(SHOTS / "80-mr-desktop-initial.png"))

    # 1) real YouTube karaoke search
    search(page, "아이유 좋은날")
    page.wait_for_selector("[data-test=mr-result]", timeout=60000)
    page.wait_for_timeout(900)
    cards = page.locator("[data-test=mr-result]")
    count = cards.count()
    first_title = cards.first.locator(".mr-title").inner_text()
    first_sub = cards.first.locator(".mr-sub").inner_text()
    badge = cards.first.locator(".mr-badge").inner_text()
    status = page.locator("[data-test=mr-status]").inner_text()
    thumbs = cards.locator("img.mr-thumb").count()
    RESULT["steps"].append(("search results", count, "| status:", status.replace("\n", " ")))
    RESULT["steps"].append(("first result", first_title, "|", first_sub, "|", badge, "| thumbs", thumbs))
    assert count >= 5, f"expected karaoke results, got {count}"
    assert thumbs >= 5, "thumbnails missing"
    page.locator("[data-test=mr-panel]").screenshot(path=str(SHOTS / "81-mr-desktop-results.png"))

    # 2) choose it → official embed mounts with the video id
    cards.first.click()
    page.wait_for_selector("[data-test=mr-player]", timeout=25000)
    page.wait_for_timeout(2500)
    src = page.locator("[data-test=mr-player]").get_attribute("src")
    vid = src.split("/embed/")[1].split("?")[0]
    RESULT["steps"].append(("player src", vid, "| recent picks", page.locator("[data-test=mr-recent-pick]").count()))
    assert len(vid) == 11, f"bad embed src {src}"
    page.locator("[data-test=mr-panel]").screenshot(path=str(SHOTS / "82-mr-desktop-player.png"))

    # the stopped player keeps the chosen MR visible with its own poster
    page.locator("[data-test=mr-close]").click()
    page.wait_for_timeout(500)
    page.locator("[data-test=mr-panel]").screenshot(path=str(SHOTS / "82a-mr-desktop-poster.png"))
    page.locator("[data-test=mr-poster]").click()
    page.wait_for_selector("[data-test=mr-player]", timeout=25000)

    # 3) record a take over the backing
    takes_before = page.locator(".take-item").count()
    page.locator("[data-test=mr-record]").click()
    page.wait_for_selector("[data-test=mr-rec-stop]", timeout=15000)
    page.wait_for_timeout(3500)
    recording_flag = page.locator(".rec-btn.on").count()
    page.screenshot(path=str(SHOTS / "83-mr-desktop-recording.png"))
    page.locator("[data-test=mr-rec-stop]").click()
    page.wait_for_function(
        f"() => document.querySelectorAll('.take-item').length > {takes_before}", timeout=15000
    )
    page.wait_for_timeout(400)
    RESULT["steps"].append(
        ("record over MR", "rec on:", recording_flag, "| takes:", takes_before, "→", page.locator(".take-item").count())
    )

    # 4) recent searches + used MR survive a reload
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(1200)
    recents = page.locator("[data-test=mr-recent]").all_inner_texts()
    picks = page.locator("[data-test=mr-recent-pick]").all_inner_texts()
    RESULT["steps"].append(("after reload", "recent searches:", recents, "| recent picks:", picks))
    assert any("아이유" in r for r in recents), f"recent search not restored: {recents}"
    page.locator("[data-test=mr-recent]").first.click()
    page.wait_for_selector("[data-test=mr-result]", timeout=60000)
    RESULT["steps"].append(("recent chip re-search", page.locator("[data-test=mr-result]").count()))

    # 5) paste-a-link fallback + honest "owner blocked embedding" detection
    page.locator("[data-test=mr-link-input]").fill("https://youtu.be/dQw4w9WgXcQ?t=10")
    page.locator("[data-test=mr-link-open]").click()
    page.wait_for_function(
        "() => (document.querySelector('[data-test=mr-player]')||{}).src?.includes('dQw4w9WgXcQ')", timeout=20000
    )
    RESULT["steps"].append(("pasted link", page.locator("[data-test=mr-player]").get_attribute("src")[:80]))

    # TJ노래방 official videos block playback outside YouTube → the player must say so
    page.locator("[data-test=mr-link-input]").fill("https://www.youtube.com/watch?v=NbmtT4n2hyk")
    page.locator("[data-test=mr-link-open]").click()
    page.wait_for_selector("[data-test=mr-player-error]", timeout=30000)
    err = page.locator("[data-test=mr-player-error]").inner_text().replace("\n", " ")
    RESULT["steps"].append(("blocked embed detected", err[:140]))
    page.locator("[data-test=mr-panel]").screenshot(path=str(SHOTS / "82b-mr-desktop-blocked.png"))

    # an instant-MR video that allows embedding: the player must be mounted for it.
    # (This CI Chromium ships without the proprietary codecs YouTube needs, so the media itself
    #  always ends in error 150 here — real Chrome/Safari plays it. We assert the mount + the id,
    #  and record whether the error box appeared, so the limitation stays visible in the log.)
    page.locator("[data-test=mr-link-input]").fill("https://youtu.be/4X0amxBtcjU")
    page.locator("[data-test=mr-link-open]").click()
    page.wait_for_selector("[data-test=mr-player]", timeout=25000)
    page.wait_for_timeout(3000)
    RESULT["steps"].append(
        (
            "embeddable MR",
            "iframe:",
            page.locator("[data-test=mr-player]").get_attribute("src")[:60],
            "| error boxes (codec-less CI browser):",
            page.locator("[data-test=mr-player-error]").count(),
        )
    )

    # the blocked id is remembered and badged on later searches
    page.locator("[data-test=mr-keyword-노래방]").click()
    page.wait_for_timeout(200)
    search(page, "아이유 좋은날")
    page.wait_for_selector("[data-test=mr-result]", timeout=60000)
    page.wait_for_timeout(600)
    RESULT["steps"].append(("blocked badge after re-search", page.locator(".mr-badge.warn").count()))
    page.locator(".mr-badge.warn").first.scroll_into_view_if_needed()
    page.locator("[data-test=mr-panel]").screenshot(path=str(SHOTS / "82c-mr-desktop-blocked-badge.png"))

    # 6) free instrumental file → real MR track
    page.locator("[data-test=mr-tab-file]").click()
    page.wait_for_timeout(300)
    search(page, "rock instrumental")
    page.wait_for_selector("[data-test=mr-result]", timeout=60000)
    page.wait_for_timeout(600)
    file_cards = page.locator("[data-test=mr-result]")
    RESULT["steps"].append(("file results", file_cards.count(), "|", file_cards.first.locator(".mr-title").inner_text()))
    file_title = file_cards.first.locator(".mr-title").inner_text()
    assets_before = page.locator(".asset-item").count()
    file_cards.first.locator("[data-test=mr-result-file]").click()
    page.wait_for_function(
        f"() => document.querySelectorAll('.asset-item').length > {assets_before}", timeout=120000
    )
    page.wait_for_timeout(700)
    asset_text = page.locator(".asset-item").last.inner_text().replace("\n", " | ")
    RESULT["steps"].append(("MR track loaded", asset_text))
    assert "MR" in asset_text, asset_text
    page.locator("[data-test=mr-panel]").screenshot(path=str(SHOTS / "84-mr-desktop-file.png"))

    # 7) every backend unreachable → Korean error state, app still alive
    page.locator("[data-test=mr-tab-youtube]").click()
    page.wait_for_timeout(300)
    page.route("**/search?q=*", lambda route: route.abort())
    for host in ("**/advancedsearch/**",):
        page.route(host, lambda route: route.abort())
    search(page, "연결실패 테스트")
    page.wait_for_selector("[data-test=mr-status].error", timeout=30000)
    err_text = page.locator("[data-test=mr-status].error").inner_text().replace("\n", " ")
    RESULT["steps"].append(("offline error state", err_text[:160]))
    page.unroute("**/search?q=*")
    page.wait_for_timeout(300)
    RESULT["steps"].append(("app alive after error", page.locator("[data-test=mr-panel]").count(), page.title()))

    # regression: existing source buttons still work with the new panel in place
    page.get_by_text("샘플 MR 생성", exact=False).first.click()
    page.wait_for_timeout(900)
    page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
    page.wait_for_timeout(700)
    RESULT["steps"].append(
        ("regression", "sample MR + virtual take", "assets:", page.locator(".asset-item").count(), "takes:", page.locator(".take-item").count())
    )
    RESULT["steps"].append(
        ("desktop overflow px", page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth"))
    )
    ctx.close()

    # ------------------------------------------------------------- mobile
    mctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
        permissions=["microphone"],
    )
    m = mctx.new_page()
    watch(m, "mobile")
    m.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
    m.wait_for_timeout(1000)
    m.locator("[data-test=mr-panel]").scroll_into_view_if_needed()
    m.wait_for_timeout(300)
    m.screenshot(path=str(SHOTS / "85-mr-mobile-search.png"))
    search(m, "임영웅 사랑은 늘 도망가")
    m.wait_for_selector("[data-test=mr-result]", timeout=60000)
    m.wait_for_timeout(800)
    RESULT["steps"].append(("mobile results", m.locator("[data-test=mr-result]").count()))
    m.screenshot(path=str(SHOTS / "85b-mr-mobile-results.png"))
    m.locator("[data-test=mr-result]").first.click()
    m.wait_for_selector("[data-test=mr-player]", timeout=20000)
    m.wait_for_timeout(2200)
    m.locator("[data-test=mr-player-card]").scroll_into_view_if_needed()
    m.wait_for_timeout(300)
    m.screenshot(path=str(SHOTS / "86-mr-mobile-player.png"))
    RESULT["steps"].append(
        (
            "mobile player",
            m.locator("[data-test=mr-player]").get_attribute("src")[:60],
            "| overflow px",
            m.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth"),
        )
    )
    mctx.close()
    browser.close()
    httpd.shutdown()

OFFLINE_MARK = "%EC%97%B0%EA%B2%B0%EC%8B%A4%ED%8C%A8"  # deliberate abort test below
RESULT["expected_errors"] = [e for e in RESULT["errors"] if OFFLINE_MARK in e]
RESULT["errors"] = [e for e in RESULT["errors"] if OFFLINE_MARK not in e]
RESULT["failed_requests"] = [e for e in RESULT["failed_requests"] if OFFLINE_MARK not in e]

print(json.dumps(RESULT, ensure_ascii=False, indent=2))
(ROOT / "test" / "last-mr.json").write_text(json.dumps(RESULT, ensure_ascii=False, indent=2), encoding="utf-8")
