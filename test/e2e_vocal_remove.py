"""원곡 → 반주(MR) 분리 검증 (STUDIO 4, 데스크톱 + 모바일).

무엇을 증명하나
  1. 스테레오 WAV를 올리고 [반주(MR) 분리 실행]을 누르면 실제로 보컬이 지워진다.
     — 중앙(L=R) 440Hz 보컬 톤은 크게 줄고, 사이드(L=-R) 220Hz 반주 톤은 그대로 남는지를
       결과 MR WAV를 내려받아 FFT로 수치 검증한다.
  2. 강도(약하게/표준/강하게)가 실제 감쇄량을 바꾼다(표준 → 강하게에서 440Hz가 더 줄어든다).
  3. 분리 결과가 2번 칼럼 MR 트랙에 적재된다(자동 추가 옵션 / 수동 [MR 트랙에 추가] 둘 다).
  4. 모노 파일은 안내 문구와 함께 중역 감쇄 폴백으로 동작한다.
  5. 원곡 / 분리된 MR 미리듣기 토글, MR WAV 다운로드, 콘솔 오류 0, 가로 오버플로 0.
"""
import json
import os
import re
import threading
import wave
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SHOTS = ROOT / "screenshots"
FIX = ROOT / "test" / "fixtures"
SHOTS.mkdir(exist_ok=True)
FIX.mkdir(exist_ok=True)
PORT = 4198
BROWSER_LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"

FS = 44100
SECONDS = 4.0
VOCAL_HZ = 440.0  # 중앙(L=R) — 지워져야 하는 보컬
BACKING_HZ = 220.0  # 사이드(L=-R) — 남아야 하는 반주
AMP = 0.35


def write_wav(path: Path, channels: list[np.ndarray], sr: int = FS):
    """16bit PCM WAV로 저장."""
    data = np.stack(channels, axis=1)
    pcm = np.clip(data, -1, 1)
    pcm = (pcm * 32767).astype("<i2")
    with wave.open(str(path), "wb") as f:
        f.setnchannels(len(channels))
        f.setsampwidth(2)
        f.setframerate(sr)
        f.writeframes(pcm.tobytes())
    return path


def read_wav(path: Path):
    with wave.open(str(path)) as f:
        n, ch, sr = f.getnframes(), f.getnchannels(), f.getframerate()
        raw = np.frombuffer(f.readframes(n), dtype="<i2").astype(np.float64) / 32768.0
    return raw.reshape(-1, ch), sr


def tone_amp(sig: np.ndarray, sr: int, freq: float, seconds: float = 2.5) -> float:
    """한 사인 성분의 진폭(FFT 최대값) — 창·길이가 같으면 파일 간 비교가 성립한다."""
    seg = sig[: int(sr * seconds)]
    seg = seg - seg.mean()
    spec = np.abs(np.fft.rfft(seg * np.hanning(seg.size))) * 2 / seg.size
    freqs = np.fft.rfftfreq(seg.size, 1 / sr)
    band = (freqs > freq - 8) & (freqs < freq + 8)
    return float(spec[band].max())


def channels_of(path: Path):
    data, sr = read_wav(path)
    if data.shape[1] >= 2:
        return dict(mid=(data[:, 0] + data[:, 1]) / 2, side=(data[:, 0] - data[:, 1]) / 2), sr, data.shape[1]
    return dict(mid=data[:, 0], side=np.zeros(len(data))), sr, 1


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def clip_count(page) -> int:
    """2번 칼럼 헤더의 'N클립' — MR 트랙 적재를 숫자로 확인한다."""
    desc = page.locator(".col-2 .col-desc").inner_text()
    m = re.search(r"(\d+)클립", desc)
    return int(m.group(1)) if m else -1


def main():
    # ---------------------------------------------------------- fixtures
    t = np.arange(int(FS * SECONDS)) / FS
    vocal = AMP * np.sin(2 * np.pi * VOCAL_HZ * t)
    backing = AMP * np.sin(2 * np.pi * BACKING_HZ * t)
    stereo = write_wav(FIX / "vr-stereo.wav", [vocal + backing, vocal - backing])
    mono_t = np.arange(int(FS * 3.0)) / FS
    mono = write_wav(
        FIX / "vr-mono.wav",
        [0.3 * np.sin(2 * np.pi * 440 * mono_t) + 0.3 * np.sin(2 * np.pi * 220 * mono_t)],
    )
    src_mid, src_sr, src_ch = channels_of(stereo)
    before = {
        "vocal": tone_amp(src_mid["mid"], src_sr, VOCAL_HZ),
        "backing": tone_amp(src_mid["side"], src_sr, BACKING_HZ),
    }

    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Quiet, directory=str(DIST)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    result = {"steps": [], "errors": [], "fixture": {"before": before, "channels": src_ch}}

    with sync_playwright() as p:
        browser = p.chromium.launch(
            env={**os.environ, "LD_LIBRARY_PATH": BROWSER_LIB},
            args=["--autoplay-policy=no-user-gesture-required"],
        )
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
        page = ctx.new_page()
        page.on("console", lambda m: result["errors"].append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: result["errors"].append("PAGEERROR: " + str(e)))
        page.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        page.wait_for_timeout(900)

        panel = page.locator("[data-test=vr-panel]")
        result["steps"].append(("panel present", panel.count()))
        result["steps"].append(("run disabled before file", page.locator("[data-test=vr-run]").is_disabled()))
        panel.scroll_into_view_if_needed()
        page.wait_for_timeout(200)
        panel.screenshot(path=str(SHOTS / "90-vr-desktop-empty.png"))

        def download(name: str) -> Path:
            with page.expect_download(timeout=60000) as dl:
                page.locator("[data-test=vr-download]").click()
            path = FIX / name
            dl.value.save_as(str(path))
            return path

        def run(strength: str | None = None):
            if strength:
                page.locator(f"[data-test=vr-strength-{strength}]").click()
                page.wait_for_timeout(150)
            page.locator("[data-test=vr-run]").click()
            page.wait_for_selector("[data-test=vr-result]", timeout=60000)
            page.wait_for_timeout(400)

        # ---------------------------------------------- 1) 표준 · 자동 적재
        clips_before = clip_count(page)
        page.set_input_files("[data-test=vr-file-input]", str(stereo))
        page.wait_for_function(
            "() => document.querySelector('[data-test=vr-run]') && !document.querySelector('[data-test=vr-run]').disabled",
            timeout=30000,
        )
        result["steps"].append(("file loaded", page.locator("[data-test=vr-file-name]").inner_text()))

        run("normal")
        stats_text = page.locator("[data-test=vr-stats]").inner_text()
        result["steps"].append(("stats", stats_text))
        result["steps"].append(("mode chip", page.locator("[data-test=vr-mode]").inner_text()))
        result["steps"].append(("clips (auto add)", clips_before, "→", clip_count(page)))
        result["steps"].append(("auto add button state", page.locator("[data-test=vr-add]").inner_text()))
        assert clip_count(page) == clips_before + 1, "자동 적재로 클립이 1개 늘어야 합니다"
        assert "MR 트랙에 추가됨" in page.locator("[data-test=vr-add]").inner_text()

        normal_wav = download("vr-normal.wav")
        nch, nsr, nchannels = channels_of(normal_wav)
        normal = {
            "vocal": tone_amp(nch["mid"], nsr, VOCAL_HZ),
            "backing": tone_amp(nch["side"], nsr, BACKING_HZ),
        }
        normal_ratio = {
            "vocal": normal["vocal"] / before["vocal"],
            "backing": normal["backing"] / before["backing"],
        }
        dur = len(nch["mid"]) / nsr
        result["steps"].append(
            ("normal wav", round(dur, 2), "s ·", nchannels, "ch · vocal ratio", round(normal_ratio["vocal"], 3),
             "· backing ratio", round(normal_ratio["backing"], 3))
        )
        page.locator("[data-test=vr-panel]").screenshot(path=str(SHOTS / "91-vr-desktop-result.png"))

        # 미리듣기 토글 (원곡 / 분리된 MR)
        page.locator("[data-test=vr-preview-source]").click()
        page.wait_for_timeout(500)
        src_on = "on" in (page.locator("[data-test=vr-preview-source]").get_attribute("class") or "")
        page.locator("[data-test=vr-preview-result]").click()
        page.wait_for_timeout(500)
        res_on = "on" in (page.locator("[data-test=vr-preview-result]").get_attribute("class") or "")
        page.locator("[data-test=vr-preview-result]").click()
        result["steps"].append(("preview toggles", "source on:", src_on, "result on:", res_on))

        # ------------------------------------- 2) 강하게 · 수동 적재
        page.locator("[data-test=vr-auto-add]").uncheck()
        page.wait_for_timeout(150)
        clips_before2 = clip_count(page)
        run("strong")
        strong_wav = download("vr-strong.wav")
        sch, ssr, _ = channels_of(strong_wav)
        strong = {
            "vocal": tone_amp(sch["mid"], ssr, VOCAL_HZ),
            "backing": tone_amp(sch["side"], ssr, BACKING_HZ),
        }
        strong_ratio = {
            "vocal": strong["vocal"] / before["vocal"],
            "backing": strong["backing"] / before["backing"],
        }
        result["steps"].append(
            ("strong wav", "vocal ratio", round(strong_ratio["vocal"], 4), "· backing ratio", round(strong_ratio["backing"], 3))
        )
        result["steps"].append(("clips after manual-off run", clips_before2, "→", clip_count(page)))
        assert clip_count(page) == clips_before2, "자동 추가를 꺼 두면 클립이 늘면 안 됩니다"
        result["steps"].append(("add button after re-run", page.locator("[data-test=vr-add]").inner_text()))
        assert "추가됨" not in page.locator("[data-test=vr-add]").inner_text(), "새 결과는 아직 트랙에 없어야 합니다"
        page.locator("[data-test=vr-add]").click()
        page.wait_for_timeout(500)
        result["steps"].append(("clips after manual add", clips_before2, "→", clip_count(page)))
        # 같은 원곡의 새 결과는 같은 자리에 쌓지 않고 기존 결과 클립을 바꿔 넣는다(이중 재생 방지)
        assert clip_count(page) == clips_before2, "같은 원곡 재분리는 클립을 겹쳐 쌓지 않아야 합니다"
        assert "추가됨" in page.locator("[data-test=vr-add]").inner_text()

        # 수치 검증: 보컬(중앙 440Hz)은 크게 줄고, 반주(사이드 220Hz)는 유지
        result["assertions"] = {
            "normal vocal -9dB 이하": normal_ratio["vocal"] <= 0.35,
            "normal backing ±10% 유지": 0.9 <= normal_ratio["backing"] <= 1.1,
            "strong vocal 표준보다 더 감소": strong_ratio["vocal"] < normal_ratio["vocal"] * 0.5,
            "strong vocal -26dB 이하": strong_ratio["vocal"] <= 0.05,
            "strong backing ±10% 유지": 0.9 <= strong_ratio["backing"] <= 1.1,
            "길이 보존": abs(dur - SECONDS) < 0.1,
            "스테레오 유지": nchannels == 2,
        }
        assert all(result["assertions"].values()), result["assertions"]

        # 강하게 결과 화면 + 약하게 버튼도 눌러 본다(값만 확인)
        page.locator("[data-test=vr-strength-light]").click()
        page.wait_for_timeout(200)
        result["steps"].append(
            ("strength chip on", page.locator("[data-test=vr-strength-light]").get_attribute("class"))
        )
        page.locator("[data-test=vr-panel]").screenshot(path=str(SHOTS / "92-vr-desktop-strong.png"))

        # ------------------------------------------------ 3) 모노 폴백
        page.set_input_files("[data-test=vr-file-input]", str(mono))
        page.wait_for_function(
            "() => document.querySelector('[data-test=vr-file-name]')?.textContent.includes('vr-mono')",
            timeout=30000,
        )
        page.wait_for_timeout(300)
        run("normal")
        mono_note = page.locator("[data-test=vr-mono-note]").inner_text()
        result["steps"].append(("mono notice", mono_note))
        result["steps"].append(("mono mode chip", page.locator("[data-test=vr-mode]").inner_text()))
        assert "모노 파일은 좌우 분리가 없어" in mono_note
        mono_wav = download("vr-mono-result.wav")
        mch, msr, mchannels = channels_of(mono_wav)
        rms = float(np.sqrt(np.mean(mch["mid"] ** 2)))
        result["steps"].append(("mono result", "channels", mchannels, "· rms", round(rms, 4), "· vocal amp", round(tone_amp(mch["mid"], msr, 440), 4)))
        assert mchannels == 1 and rms > 0.02, "모노 폴백 결과가 비어 있으면 안 됩니다"
        page.locator("[data-test=vr-panel]").screenshot(path=str(SHOTS / "93-vr-desktop-mono.png"))

        # 기존 기능 회귀 (샘플 MR · 가상 테이크)
        page.get_by_text("샘플 MR 생성", exact=False).first.click()
        page.wait_for_timeout(800)
        page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        page.wait_for_timeout(700)
        result["steps"].append(("regression", "takes", page.locator(".take-item").count(), "assets", page.locator(".asset-item").count()))

        result["steps"].append(("desktop overflow px", page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")))
        page.screenshot(path=str(SHOTS / "94-vr-desktop-full.png"))
        ctx.close()

        # ------------------------- 4) 빈 타임라인에 수동으로 넣기(자동 추가 끔)
        fctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
        f = fctx.new_page()
        f.on("console", lambda msg: result["errors"].append(msg.text) if msg.type == "error" else None)
        f.on("pageerror", lambda e: result["errors"].append("PAGEERROR: " + str(e)))
        f.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        f.wait_for_timeout(900)
        f.locator("[data-test=vr-auto-add]").uncheck()
        f.set_input_files("[data-test=vr-file-input]", str(stereo))
        f.wait_for_function(
            "() => document.querySelector('[data-test=vr-run]') && !document.querySelector('[data-test=vr-run]').disabled",
            timeout=30000,
        )
        f.locator("[data-test=vr-run]").click()
        f.wait_for_selector("[data-test=vr-result]", timeout=60000)
        f.wait_for_timeout(400)
        fresh_before = clip_count(f)
        f.locator("[data-test=vr-add]").click()
        f.wait_for_timeout(500)
        result["steps"].append(("fresh manual add", fresh_before, "→", clip_count(f)))
        assert fresh_before == 0 and clip_count(f) == 1, "수동 추가로 클립이 1개 생겨야 합니다"
        fctx.close()

        # ------------------------------------------------------- mobile
        mctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            is_mobile=True,
            has_touch=True,
            accept_downloads=True,
        )
        m = mctx.new_page()
        m.on("console", lambda msg: result["errors"].append(msg.text) if msg.type == "error" else None)
        m.on("pageerror", lambda e: result["errors"].append("PAGEERROR: " + str(e)))
        m.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        m.wait_for_timeout(1000)
        m.locator("[data-test=vr-panel]").scroll_into_view_if_needed()
        m.wait_for_timeout(300)
        m.screenshot(path=str(SHOTS / "95-vr-mobile-empty.png"))
        m.set_input_files("[data-test=vr-file-input]", str(stereo))
        m.wait_for_function(
            "() => document.querySelector('[data-test=vr-run]') && !document.querySelector('[data-test=vr-run]').disabled",
            timeout=30000,
        )
        m.locator("[data-test=vr-run]").click()
        m.wait_for_selector("[data-test=vr-result]", timeout=60000)
        m.wait_for_timeout(600)
        result["steps"].append(("mobile stats", m.locator("[data-test=vr-stats]").inner_text()))
        result["steps"].append(
            ("mobile overflow px", m.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth"))
        )
        result["steps"].append(
            ("mobile max right", round(m.evaluate(
                "() => Math.max(...Array.from(document.querySelectorAll('.mobile-page *')).map(e => e.getBoundingClientRect().right))"
            )))
        )
        m.locator("[data-test=vr-panel]").screenshot(path=str(SHOTS / "96-vr-mobile-result.png"))
        m.screenshot(path=str(SHOTS / "97-vr-mobile-full.png"))
        # 미리듣기 토글이 모바일에서도 동작
        m.locator("[data-test=vr-preview-result]").click()
        m.wait_for_timeout(600)
        result["steps"].append(("mobile preview on", m.locator("[data-test=vr-preview-result]").get_attribute("class")))
        m.locator("[data-test=vr-preview-result]").click()
        mctx.close()
        browser.close()

    httpd.shutdown()
    print(json.dumps(result, ensure_ascii=False, indent=2))
    (ROOT / "test" / "last-vocal-remove.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
