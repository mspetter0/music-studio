"""배포된 GitHub Pages 빌드에서 외부 마이크 녹음 수정이 실제로 동작하는지 검증.

- https://mspetter0.github.io/music-studio/ 실접속
- 새 UI(마이크 선택 · 스튜디오 마이크 모드 · 입력 게인 · 피크 미터/CLIP · 레벨 확인) 동작 확인
- 알려진 핫 입력(1.9 피크)으로 녹음해 테이크가 −0.5dBFS 리미터 안에 들어오고 클리핑 샘플이 0인지 확인
- 모니터 기본 OFF, 콘솔 오류 0, 모바일 390px 오버플로 0
- 스크린샷: 데스크톱 1장 + 모바일 1장
"""
import base64
import io
import json
import os
from pathlib import Path

import numpy as np
import soundfile as sf
from playwright.sync_api import sync_playwright

BROWSER_LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"
URL = "https://mspetter0.github.io/music-studio/"
ROOT = Path("/workspace/projects/music-studio")
SHOTS = ROOT / "screenshots"
FIX = ROOT / "test" / "fixtures" / "extmic-hot-48k-stereo.wav"
RESULT = {"steps": [], "checks": [], "errors": [], "third_party_errors": []}
THIRD_PARTY = ("youtube", "google", "ytimg", "doubleclick", "gstatic", "googlevideo")


def check(name, ok, detail=""):
    RESULT["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    return ok


def measure(data: bytes) -> dict:
    x, sr = sf.read(io.BytesIO(data), always_2d=True)
    m = x.mean(axis=1)
    m = m - m.mean()
    return {
        "sampleRate": int(sr),
        "duration": round(len(m) / sr, 3),
        "peak": round(float(np.abs(m).max()), 4),
        "rms": round(float(np.sqrt((m**2).mean())), 4),
        "clipped": int((np.abs(m) >= 0.999).sum()),
    }


with sync_playwright() as p:
    browser = p.chromium.launch(
        env={**os.environ, "LD_LIBRARY_PATH": BROWSER_LIB},
        args=[
            "--autoplay-policy=no-user-gesture-required",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            f"--use-file-for-fake-audio-capture={FIX}",
        ],
    )
    ctx = browser.new_context(viewport={"width": 1440, "height": 950}, permissions=["microphone"])
    page = ctx.new_page()

    def watch(m):
        if m.type != "error":
            return
        loc = (m.location or {}).get("url", "") or ""
        (RESULT["third_party_errors"] if any(d in loc for d in THIRD_PARTY) else RESULT["errors"]).append(
            f"{m.text} ({loc})"
        )

    page.on("console", watch)
    page.on("pageerror", lambda e: RESULT["errors"].append(f"PAGEERROR: {e}"))

    page.goto(URL + "?debug=1", wait_until="networkidle")
    page.wait_for_timeout(1200)
    check("page loaded", page.locator("[data-test=rec-toggle]").count() == 1, URL)
    page.screenshot(path=str(SHOTS / "120-pages-mic-initial.png"))

    page.locator("[data-test=mic-device-refresh]").click()
    page.wait_for_timeout(600)
    options = page.locator("[data-test=mic-device] option").all_inner_texts()
    check("mic device picker on the live site", len(options) >= 2, str(options))

    page.locator("[data-test=mic-level-check]").click()
    page.wait_for_timeout(1200)
    info = page.locator("[data-test=mic-info]").inner_text()
    mic = page.evaluate("() => window.__studioDebug.mic()")
    check("studio mic mode applied", "EC OFF" in info and "NS OFF" in info and "AGC OFF" in info, info)
    check("level check opens the mic", mic["open"] is True, str(mic))
    check("monitor off by default", mic["monitor"] == 0, f"monitor={mic['monitor']}")
    check("limiter wired", mic["limiter"] is True, str(mic))
    RESULT["steps"].append(("mic info", info, mic.get("sampleRate")))

    page.locator("[data-test=rec-toggle]").click()
    page.wait_for_timeout(1800)
    badge = page.locator("[data-test=clip-badge]").inner_text()
    db = page.locator("[data-test=input-peak-db]").inner_text()
    page.wait_for_timeout(700)
    page.locator("[data-test=rec-toggle]").click()
    page.wait_for_timeout(1500)
    take = measure(base64.b64decode(page.evaluate("() => window.__studioDebug.lastTakeWav()")))
    RESULT["steps"].append(("hot take", take, badge, db))
    check("CLIP warning on hot input", badge.strip() == "CLIP", f"badge={badge} db={db}")
    check("take limited under -0.5dBFS", take["peak"] <= 0.945, str(take))
    check("take has no clipped samples", take["clipped"] == 0, str(take))
    check("take is not silent", take["rms"] > 0.05, str(take))
    page.screenshot(path=str(SHOTS / "121-pages-mic-recording.png"))

    mobile = browser.new_context(viewport={"width": 390, "height": 844}, permissions=["microphone"])
    mp = mobile.new_page()
    mp.on("console", watch)
    mp.on("pageerror", lambda e: RESULT["errors"].append(f"PAGEERROR(mobile): {e}"))
    mp.goto(URL, wait_until="networkidle")
    mp.wait_for_timeout(1000)
    overflow = mp.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    mp.locator("[data-test=mic-level-check]").click()
    mp.wait_for_timeout(900)
    mp.screenshot(path=str(SHOTS / "122-pages-mic-mobile.png"))
    check("mobile no horizontal overflow", overflow <= 0, f"{overflow}px")
    mobile.close()
    browser.close()

check("console errors 0", len(RESULT["errors"]) == 0, str(RESULT["errors"][:3]))
(ROOT / "test/last-mic-pages.json").write_text(json.dumps(RESULT, ensure_ascii=False, indent=1))
print(json.dumps(RESULT, ensure_ascii=False, indent=1))
print("FAILED:", [c for c in RESULT["checks"] if not c["ok"]] or "none")
raise SystemExit(0 if all(c["ok"] for c in RESULT["checks"]) else 1)
