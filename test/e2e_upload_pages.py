"""Uploading a vocal file against the DEPLOYED site (https://mspetter0.github.io/music-studio/).

Same measurements as `test/e2e_upload.py`, but on the live GitHub Pages build: the worklet file,
the bundle and the master chain actually served to the user.
"""
import base64
import io
import json
import os
import time
from pathlib import Path

import numpy as np
import soundfile as sf
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHOTS = ROOT / "screenshots"
FIX = ROOT / "test/fixtures"
SHOTS.mkdir(exist_ok=True)
LIVE = "https://mspetter0.github.io/music-studio/"
LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"
RESULT = {"steps": [], "checks": [], "errors": [], "third_party_errors": [], "failed": []}
THIRD_PARTY = ("youtube", "google", "ytimg", "doubleclick", "gstatic", "googlevideo", "piped")


def check(name, ok, detail=""):
    RESULT["checks"].append({"name": name, "ok": bool(ok), "detail": str(detail)})
    if not ok:
        RESULT["failed"].append(f"{name}: {detail}")


def watch(page):
    def on_console(msg):
        if msg.type != "error":
            return
        loc = (msg.location or {}).get("url", "") or ""
        text = f"{msg.text} ({loc})"
        if any(d in loc for d in THIRD_PARTY):
            RESULT["third_party_errors"].append(text)
        else:
            RESULT["errors"].append(text)

    page.on("console", on_console)
    page.on("pageerror", lambda e: RESULT["errors"].append(f"PAGEERROR: {e}"))


def read_wav(data):
    x, sr = sf.read(io.BytesIO(data), always_2d=True)
    return x.astype(np.float64), sr


def thdn(x, sr, f0, start=1.0, dur=1.0):
    m = x.mean(axis=1)
    seg = m[int(start * sr): int((start + dur) * sr)]
    seg = seg - seg.mean()
    sp = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    fr = np.fft.rfftfreq(len(seg), 1 / sr)
    fund = (fr > f0 - 20) & (fr < f0 + 20)
    return float(100 * np.sqrt(max(sp.sum() - sp[fund].sum(), 1e-30) / max(sp[fund].sum(), 1e-30)))


def centroid(x, sr, start=0.35, dur=0.8):
    m = x.mean(axis=1)
    seg = m[int(start * sr): int((start + dur) * sr)]
    seg = seg - seg.mean()
    sp = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    fr = np.fft.rfftfreq(len(seg), 1 / sr)
    band = (fr > 80) & (fr < 12000)
    return float((sp[band] * fr[band]).sum() / max(sp[band].sum(), 1e-12))


def stereo(x, start, n):
    seg = x[start: start + n]
    L, R = seg[:, 0], seg[:, 1]
    mid = (L + R) / 2
    side = (L - R) / 2
    return round(float(np.corrcoef(L, R)[0, 1]), 3), round(float(20 * np.log10(np.sqrt((side ** 2).mean()) / max(np.sqrt((mid ** 2).mean()), 1e-12))), 1)


def bounce(page, mode):
    before = page.locator(".lib-item").count()
    label = "마스터링 WAV 저장" if mode == "master" else "믹스다운 (믹싱 전)"
    page.get_by_text(label).first.click()
    page.wait_for_function(f"document.querySelectorAll('.lib-item').length >= {before + 1}", timeout=240000)
    page.wait_for_timeout(500)
    return base64.b64decode(page.evaluate("() => window.__studioDebug.libraryWav(0)"))


def main():
    vocal = FIX / "upload-vocal-44k-stereo.wav"
    sine = FIX / "upload-sine-440-0dBFS.wav"
    src, ssr = read_wav(vocal.read_bytes())
    src_centroid = centroid(src, ssr)
    src_stereo = stereo(src, int(0.4 * ssr), int(0.8 * ssr))

    with sync_playwright() as p:
        browser = p.chromium.launch(env={**os.environ, "LD_LIBRARY_PATH": LIB}, args=["--autoplay-policy=no-user-gesture-required"])
        ctx = browser.new_context(viewport={"width": 1440, "height": 950}, accept_downloads=True)
        page = ctx.new_page()
        watch(page)
        started = time.time()
        page.goto(f"{LIVE}?debug=1", wait_until="networkidle", timeout=90000)
        page.wait_for_timeout(1500)
        RESULT["steps"].append(("loaded", page.title(), round(time.time() - started, 1)))
        check("live page boots with debug hook", page.evaluate("() => !!window.__studioDebug"), page.title())

        page.set_input_files("[data-test=file-input-vocal]", str(vocal))
        page.wait_for_timeout(2500)
        ids = page.evaluate("() => window.__studioDebug.bufferIds()")
        stats = page.evaluate("(id) => window.__studioDebug.statsOfBuffer(id)", ids[-1])
        toast = page.locator(".toast").inner_text() if page.locator(".toast").count() else ""
        RESULT["steps"].append(("upload", stats, toast))
        check("live upload decodes the file", stats["channels"] == 2 and abs(stats["duration"] - 8.0) < 0.01, stats)
        check("live upload toast shows the peak", "피크" in toast, toast)
        page.screenshot(path=str(SHOTS / "151-pages-upload.png"))

        mix = bounce(page, "mix")
        mx, msr = read_wav(mix)
        mix_stats = {
            "peak": round(float(np.abs(mx).max()), 4),
            "centroid": round(centroid(mx, msr), 1),
            "stereo": stereo(mx, int(0.4 * msr), int(0.8 * msr)),
            "clipped": int((np.abs(mx) >= 0.99997).sum()),
        }
        RESULT["steps"].append(("live mix bounce", mix_stats))
        check("live mix bounce adds no clipping", mix_stats["clipped"] == 0, mix_stats)
        check(
            "live mix bounce keeps the spectrum",
            abs(mix_stats["centroid"] - src_centroid) / src_centroid < 0.03,
            f"{mix_stats['centroid']} vs {src_centroid:.1f}",
        )
        check("live mix bounce keeps the stereo image", abs(mix_stats["stereo"][0] - src_stereo[0]) < 0.05, f"{mix_stats['stereo']} vs {src_stereo}")

        mas = bounce(page, "master")
        ax, asr = read_wav(mas)
        mas_stats = {
            "peak": round(float(np.abs(ax).max()), 4),
            "centroid": round(centroid(ax, asr), 1),
            "stereo": stereo(ax, int(0.4 * asr), int(0.8 * asr)),
            "clipped": int((np.abs(ax) >= 0.999).sum()),
        }
        RESULT["steps"].append(("live master bounce", mas_stats))
        check("live master bounce has no clipped samples", mas_stats["clipped"] == 0 and mas_stats["peak"] < 0.999, mas_stats)
        check("live master bounce keeps the stereo image", abs(mas_stats["stereo"][0] - src_stereo[0]) < 0.08, f"{mas_stats['stereo']} vs {src_stereo}")

        # auto pitch on the uploaded take
        page.locator(".fx-group.pitch .toggle").first.click()
        page.wait_for_timeout(400)
        mix2 = bounce(page, "mix")
        px, psr = read_wav(mix2)
        pitch_stats = {
            "centroid": round(centroid(px, psr), 1),
            "stereo": stereo(px, int(0.4 * psr), int(0.8 * psr)),
            "peak": round(float(np.abs(px).max()), 4),
            "clipped": int((np.abs(px) >= 0.999).sum()),
        }
        RESULT["steps"].append(("live pitch-on mix", pitch_stats))
        check(
            "live auto pitch keeps the spectrum",
            abs(pitch_stats["centroid"] - src_centroid) / src_centroid < 0.05,
            f"{pitch_stats['centroid']} vs {src_centroid:.1f}",
        )
        check("live auto pitch keeps the stereo image", abs(pitch_stats["stereo"][0] - src_stereo[0]) < 0.08, f"{pitch_stats['stereo']} vs {src_stereo}")

        # 0 dBFS sine: the transparency proof on the live build
        page2 = ctx.new_page()
        watch(page2)
        page2.goto(f"{LIVE}?debug=1", wait_until="networkidle", timeout=90000)
        page2.wait_for_timeout(1200)
        page2.set_input_files("[data-test=file-input-vocal]", str(sine))
        page2.wait_for_timeout(2200)
        sine_mix = bounce(page2, "mix")
        sx, ssr2 = read_wav(sine_mix)
        sine_stats = {"thdn": round(float(thdn(sx, ssr2, 440.0)), 3), "peak": round(float(np.abs(sx).max()), 4), "clipped": int((np.abs(sx) >= 0.99997).sum())}
        RESULT["steps"].append(("live sine mix", sine_stats))
        check("live mix bounce is transparent (THD+N < 0.2 %)", sine_stats["thdn"] < 0.2, sine_stats)
        check("live mix bounce keeps the full-scale peak", sine_stats["peak"] > 0.98, sine_stats)
        page2.screenshot(path=str(SHOTS / "152-pages-sine.png"))

        # mobile
        mctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
        mp = mctx.new_page()
        watch(mp)
        mp.goto(f"{LIVE}?debug=1", wait_until="networkidle", timeout=90000)
        mp.wait_for_timeout(1200)
        mp.set_input_files("[data-test=file-input-vocal]", str(vocal))
        mp.wait_for_timeout(2200)
        mids = mp.evaluate("() => window.__studioDebug.bufferIds()")
        mstats = mp.evaluate("(id) => window.__studioDebug.statsOfBuffer(id)", mids[-1])
        overflow = mp.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        RESULT["steps"].append(("mobile live", mstats, "overflow", overflow))
        check("live mobile upload decodes", mstats["channels"] == 2, mstats)
        check("live mobile has no overflow", overflow <= 1, overflow)
        mp.screenshot(path=str(SHOTS / "153-pages-mobile.png"))
        browser.close()

    RESULT["ok"] = not RESULT["failed"] and not RESULT["errors"]
    print(json.dumps(RESULT, ensure_ascii=False, indent=2))
    (ROOT / "test" / "last-upload-pages.json").write_text(json.dumps(RESULT, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
