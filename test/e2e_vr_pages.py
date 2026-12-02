"""배포된 GitHub Pages 빌드에서 원곡 → 반주(MR) 분리가 실제로 동작하는지 검증.

- https://mspetter0.github.io/music-studio/ 에 접속해 원곡 WAV를 올리고 분리 실행
- 결과 MR WAV를 내려받아 FFT로 440Hz(보컬) 감소 · 220Hz(반주) 유지를 수치로 확인
- MR 트랙 적재, 모바일 390px, 콘솔 오류 0
- 데스크톱 1장 + 모바일 1장 스크린샷 저장
"""
import json
import os
import re
from pathlib import Path

import numpy as np
import wave
from playwright.sync_api import sync_playwright

BROWSER_LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"
URL = "https://mspetter0.github.io/music-studio/"
ROOT = Path("/workspace/projects/music-studio")
SHOTS = ROOT / "screenshots"
FIX = ROOT / "test" / "fixtures"
FS = 44100
SECONDS = 4.0


def read_wav(path: Path):
    with wave.open(str(path)) as f:
        n, ch, sr = f.getnframes(), f.getnchannels(), f.getframerate()
        raw = np.frombuffer(f.readframes(n), dtype="<i2").astype(np.float64) / 32768.0
    return raw.reshape(-1, ch), sr


def tone_amp(sig: np.ndarray, sr: int, freq: float, seconds: float = 2.5) -> float:
    seg = sig[: int(sr * seconds)]
    seg = seg - seg.mean()
    spec = np.abs(np.fft.rfft(seg * np.hanning(seg.size))) * 2 / seg.size
    freqs = np.fft.rfftfreq(seg.size, 1 / sr)
    band = (freqs > freq - 8) & (freqs < freq + 8)
    return float(spec[band].max())


def split_channels(path: Path):
    data, sr = read_wav(path)
    return (data[:, 0] + data[:, 1]) / 2, (data[:, 0] - data[:, 1]) / 2, sr, data.shape[1]


def clip_count(page) -> int:
    m = re.search(r"(\d+)클립", page.locator(".col-2 .col-desc").inner_text())
    return int(m.group(1)) if m else -1


result = {"steps": [], "errors": [], "assertions": {}}
fixture = FIX / "vr-stereo.wav"
src_mid, src_side, sr, _ = split_channels(fixture)
before = {"vocal": tone_amp(src_mid, sr, 440.0), "backing": tone_amp(src_side, sr, 220.0)}
result["fixture"] = before

with sync_playwright() as p:
    browser = p.chromium.launch(
        env={**os.environ, "LD_LIBRARY_PATH": BROWSER_LIB},
        args=["--autoplay-policy=no-user-gesture-required"],
    )
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    page.on("console", lambda m: result["errors"].append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: result["errors"].append("PAGEERROR: " + str(e)))
    page.goto(URL, wait_until="networkidle")
    page.wait_for_timeout(1500)
    result["steps"].append(("title", page.title()))
    result["steps"].append(("bundle", page.evaluate("() => Array.from(document.scripts).map(s => s.src).join(',')")[-60:]))
    page.wait_for_selector("[data-test=vr-panel]", timeout=30000)
    result["steps"].append(("panel on deployed build", page.locator("[data-test=vr-panel]").count()))
    page.locator("[data-test=vr-panel]").scroll_into_view_if_needed()
    page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / "100-vr-pages-desktop.png"))

    clips_before = clip_count(page)
    page.set_input_files("[data-test=vr-file-input]", str(fixture))
    page.wait_for_function(
        "() => document.querySelector('[data-test=vr-run]') && !document.querySelector('[data-test=vr-run]').disabled",
        timeout=40000,
    )
    page.locator("[data-test=vr-run]").click()
    page.wait_for_selector("[data-test=vr-result]", timeout=60000)
    page.wait_for_timeout(800)
    stats = page.locator("[data-test=vr-stats]").inner_text().replace("\n", " | ")
    result["steps"].append(("stats", stats))
    result["steps"].append(("clips", clips_before, "→", clip_count(page)))

    with page.expect_download(timeout=60000) as dl:
        page.locator("[data-test=vr-download]").click()
    out = FIX / "vr-pages-result.wav"
    dl.value.save_as(str(out))
    mid, side, osr, och = split_channels(out)
    after = {"vocal": tone_amp(mid, osr, 440.0), "backing": tone_amp(side, osr, 220.0)}
    ratio = {k: after[k] / before[k] for k in after}
    result["steps"].append(("deployed wav", round(len(mid) / osr, 2), "s ·", och, "ch · vocal", round(ratio["vocal"], 3), "· backing", round(ratio["backing"], 3)))
    result["assertions"] = {
        "보컬 440Hz -9dB 이하": ratio["vocal"] <= 0.35,
        "반주 220Hz ±10% 유지": 0.9 <= ratio["backing"] <= 1.1,
        "MR 트랙 적재": clip_count(page) == clips_before + 1,
        "스테레오 결과": och == 2,
    }
    assert all(result["assertions"].values()), result["assertions"]
    page.locator("[data-test=vr-panel]").scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / "100b-vr-pages-desktop.png"))
    page.locator("[data-test=vr-panel]").screenshot(path=str(SHOTS / "100c-vr-pages-desktop-panel.png"))
    result["steps"].append(("desktop overflow px", page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")))
    ctx.close()

    mctx = browser.new_context(
        viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, accept_downloads=True
    )
    m = mctx.new_page()
    m.on("console", lambda msg: result["errors"].append(msg.text) if msg.type == "error" else None)
    m.on("pageerror", lambda e: result["errors"].append("PAGEERROR: " + str(e)))
    m.goto(URL, wait_until="networkidle")
    m.wait_for_timeout(1500)
    m.wait_for_selector("[data-test=vr-panel]", timeout=30000)
    m.set_input_files("[data-test=vr-file-input]", str(fixture))
    m.wait_for_function(
        "() => document.querySelector('[data-test=vr-run]') && !document.querySelector('[data-test=vr-run]').disabled",
        timeout=40000,
    )
    m.locator("[data-test=vr-run]").click()
    m.wait_for_selector("[data-test=vr-result]", timeout=60000)
    m.wait_for_timeout(4500)  # 토스트가 사라진 뒤
    m.locator("[data-test=vr-panel]").scroll_into_view_if_needed()
    m.wait_for_timeout(300)
    result["steps"].append(("mobile stats", m.locator("[data-test=vr-stats]").inner_text().replace("\n", " | ")))
    result["steps"].append(("mobile overflow px", m.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")))
    m.screenshot(path=str(SHOTS / "101-vr-pages-mobile.png"))
    mctx.close()
    browser.close()

print(json.dumps(result, ensure_ascii=False, indent=2))
(ROOT / "test" / "last-vr-pages.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
