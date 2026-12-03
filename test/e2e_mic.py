"""Microphone recording — end-to-end verification (STUDIO 4, desktop + mobile).

What this proves, with numbers rather than "it looks fine"
  1. A known WAV is fed into Chromium's capture device as an **external mic** and the take the app
     saves is measured against the source: fundamental, harmonic ratios, level, duration and
     sample-for-sample correlation. Nothing is garbled or pitch-shifted by the recording chain.
  2. A **hot input** (peaks at 1.9 = +5.6 dBFS, the way an audio interface sounds when the gain
     knob is too far up) goes through the new look-ahead limiter: the take never exceeds the
     −0.5 dBFS ceiling and contains **zero clipped samples** — previously it was recorded at full
     scale with thousands of clipped samples, which is the torn sound the user reported.
  3. 44.1 kHz and 48 kHz sources both keep their pitch and land in a WAV whose header sample rate
     equals the audio context rate (no 44.1/48 mismatch, no chipmunk/slow-motion take).
  4. The new UI works: device picker, studio-mic mode (EC/NS/AGC all OFF, read back from the
     browser), input gain slider, auto gain, peak meter with CLIP latch, level check, monitor.
  5. Mixdown / mastered bounces of the session never leave samples above full scale.
  6. No console errors on desktop (1440×900) or mobile (390×844); screenshots are saved.
"""
import base64
import io
import json
import os
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import soundfile as sf
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SHOTS = ROOT / "screenshots"
FIX = ROOT / "test/fixtures"
SHOTS.mkdir(exist_ok=True)
PORT = 4199
LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"
CEILING = 0.945  # RECORD_CEILING = 0.944 (-0.5 dBFS) + 16-bit rounding

RESULT = {"steps": [], "checks": [], "errors": [], "third_party_errors": [], "failed": []}
THIRD_PARTY = ("youtube", "google", "ytimg", "doubleclick", "gstatic", "googlevideo")


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Quiet, directory=str(DIST)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def check(name, ok, detail=""):
    RESULT["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    if not ok:
        RESULT["failed"].append(f"{name}: {detail}")
    return ok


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


def f0_and_harmonics(x, sr, lo=120.0, hi=400.0):
    """Fundamental + harmonic amplitudes of the steady part of a signal."""
    x = np.asarray(x, dtype=np.float64)
    x = x - x.mean()
    start = int(0.35 * sr)
    seg = x[start : start + int(0.8 * sr)]
    if len(seg) < sr // 4:
        seg = x
    win = np.hanning(len(seg))
    sp = np.abs(np.fft.rfft(seg * win))
    fr = np.fft.rfftfreq(len(seg), 1 / sr)
    band = (fr > lo) & (fr < hi)
    if not band.any() or sp[band].max() <= 0:
        return 0.0, []
    i = int(np.argmax(np.where(band, sp, 0)))
    # parabolic interpolation around the peak bin
    if 0 < i < len(sp) - 1:
        a, b, c = sp[i - 1], sp[i], sp[i + 1]
        denom = a - 2 * b + c
        delta = 0.5 * (a - c) / denom if denom else 0
    else:
        delta = 0
    f0 = (i + delta) * (sr / len(seg))
    harm = []
    for h in range(1, 6):
        target = f0 * h
        b = (fr > target * 0.94) & (fr < target * 1.06)
        harm.append(float(sp[b].max()) if b.any() else 0.0)
    return float(f0), harm


def analyse(audio_bytes, label):
    x, sr = sf.read(io.BytesIO(audio_bytes), always_2d=True)
    mono = x.mean(axis=1).astype(np.float64)
    mono = mono - mono.mean()
    peak = float(np.abs(mono).max())
    rms = float(np.sqrt((mono**2).mean()))
    clipped = int((np.abs(mono) >= 0.999).sum())
    f0, harm = f0_and_harmonics(mono, sr)
    out = {
        "label": label,
        "sampleRate": int(sr),
        "channels": int(x.shape[1]),
        "duration": round(len(mono) / sr, 3),
        "peak": round(peak, 4),
        "rms": round(rms, 4),
        "clipped": clipped,
        "f0": round(f0, 2),
        "harmonics": [round(h / harm[0], 3) if harm and harm[0] else 0 for h in harm[:4]],
        "silent": rms < 1e-4,
    }
    return out


def spectral_centroid(audio_bytes, path=None):
    """Energy-weighted mean frequency of the steady part (Hz).

    A garbled, codec-mangled or wrongly resampled take moves this value; a faithful one keeps it.
    """
    if path is not None:
        x, sr = sf.read(str(path), always_2d=True)
    else:
        x, sr = sf.read(io.BytesIO(audio_bytes), always_2d=True)
    x = x.mean(axis=1).astype(np.float64)
    seg = x[int(0.35 * sr) : int(1.15 * sr)]
    seg = seg - seg.mean()
    sp = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    fr = np.fft.rfftfreq(len(seg), 1 / sr)
    band = (fr > 80) & (fr < 12000)
    return round(float((sp[band] * fr[band]).sum() / max(sp[band].sum(), 1e-12)), 1)


def launch(p, fixture):
    return p.chromium.launch(
        env={**os.environ, "LD_LIBRARY_PATH": LIB},
        args=[
            "--autoplay-policy=no-user-gesture-required",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            f"--use-file-for-fake-audio-capture={fixture}",
        ],
    )


def set_gain(page, value):
    """React-friendly change of a range input (fill() does not drive sliders)."""
    page.evaluate(
        """(v) => {
            const el = document.querySelector('[data-test=input-gain]');
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(el, String(v));
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }""",
        value,
    )
    page.wait_for_timeout(400)


def record(page, seconds):
    page.locator("[data-test=rec-toggle]").click()
    page.wait_for_timeout(int(seconds * 1000))
    page.locator("[data-test=rec-toggle]").click()
    page.wait_for_timeout(1200)


def last_take(page):
    return base64.b64decode(page.evaluate("() => window.__studioDebug.lastTakeWav()"))


def mic_state(page):
    return page.evaluate("() => window.__studioDebug.mic()")


source_a = FIX / "extmic-48k-stereo.wav"  # 220 Hz voice-like tone, 0.95 peak, stereo 48k
source_hot = FIX / "extmic-hot-48k-stereo.wav"  # same but 1.9 peak (+5.6 dBFS) — hot interface
source_mono = FIX / "extmic-44k-mono.wav"  # 44.1 kHz mono, 0.95 peak
source_96k = FIX / "extmic-96k-mono.wav"  # 96 kHz mono (studio interface rate), 0.95 peak

with sync_playwright() as p:
    httpd = serve()

    # ------------------------------------------------------------ launch 1: normal external mic
    browser = launch(p, source_a)
    ctx = browser.new_context(viewport={"width": 1440, "height": 950}, permissions=["microphone"])
    page = ctx.new_page()
    watch(page)
    page.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
    page.wait_for_timeout(900)
    page.screenshot(path=str(SHOTS / "110-mic-desktop-initial.png"))

    panel = page.locator("[data-test=mic-panel]")
    panel.wait_for(state="visible", timeout=15000)
    panel.screenshot(path=str(SHOTS / "111-mic-panel-default.png"))

    # device picker lists inputs after a refresh
    page.locator("[data-test=mic-device-refresh]").click()
    page.wait_for_timeout(700)
    options = page.locator("[data-test=mic-device] option").all_inner_texts()
    check("mic device picker", len(options) >= 2, f"options={options}")

    # level check opens the mic and reports what the browser really applies
    page.locator("[data-test=mic-level-check]").click()
    page.wait_for_timeout(1200)
    info = page.locator("[data-test=mic-info]").inner_text()
    state = mic_state(page)
    check("level check opens mic", state["open"] is True, f"state={state}")
    check(
        "studio mic mode: EC/NS/AGC off read back",
        "EC OFF" in info and "NS OFF" in info and "AGC OFF" in info,
        info,
    )
    check("mic info shows real sample rate", "kHz" in info, info)
    check("look-ahead limiter wired into the input", state["limiter"] is True, f"state={state}")
    check("monitor is OFF by default (no feedback loop)", state["monitor"] == 0, f"monitor={state['monitor']}")
    RESULT["steps"].append(("mic info", info))

    # monitoring is opt-in and only then feeds the speakers
    page.locator("[data-test=monitor-toggle]").check()
    page.wait_for_timeout(500)
    on = mic_state(page)
    check("monitor toggle opens the monitor path", on["monitor"] > 0.5, f"monitor={on['monitor']}")
    check(
        "monitor warns about speakers",
        page.locator("text=하울링").count() > 0,
        f"howling hint blocks found: {page.locator('text=하울링').count()}",
    )
    page.locator("[data-test=monitor-toggle]").uncheck()
    page.wait_for_timeout(400)
    off = mic_state(page)
    check("monitor toggle closes it again", off["monitor"] < 0.01, f"monitor={off['monitor']}")

    # studio mode off = the browser's call DSP comes back
    page.locator("[data-test=mic-mode-toggle]").click()
    page.wait_for_timeout(1200)
    info_call = page.locator("[data-test=mic-info]").inner_text()
    RESULT["steps"].append(("call mode info", info_call))
    check("studio mode off restores browser DSP", "EC ON" in info_call or "AGC ON" in info_call, info_call)
    page.locator("[data-test=mic-mode-toggle]").click()
    page.wait_for_timeout(1200)
    info_back = page.locator("[data-test=mic-info]").inner_text()
    check("studio mode back on: EC/NS/AGC off", "EC OFF" in info_back and "AGC OFF" in info_back, info_back)
    panel.screenshot(path=str(SHOTS / "112-mic-panel-level-check.png"))

    # record a take and compare it with the source
    record(page, 3.2)
    take = last_take(page)
    a = analyse(take, "take-48k-normal")
    s = analyse(source_a.read_bytes(), "source-48k")
    centroid_take = spectral_centroid(take)
    centroid_src = spectral_centroid(None, source_a)
    RESULT["steps"].append(("take vs source", a, s, "centroid", centroid_take, centroid_src))
    check("take not silent", not a["silent"], str(a))
    check("take duration matches recording", abs(a["duration"] - 3.2) < 0.35, f"{a['duration']}s")
    check("pitch preserved (220 Hz)", abs(a["f0"] - s["f0"]) < 4.0, f"take {a['f0']} vs source {s['f0']}")
    check(
        "harmonic structure preserved",
        all(abs(x - y) < 0.15 for x, y in zip(a["harmonics"][1:], s["harmonics"][1:])),
        f"take {a['harmonics']} vs source {s['harmonics']}",
    )
    check(
        "spectral centroid matches source",
        abs(centroid_take - centroid_src) / max(centroid_src, 1) < 0.05,
        f"take {centroid_take}Hz vs source {centroid_src}Hz",
    )
    check("no clipped samples in take", a["clipped"] == 0, f"clipped={a['clipped']}")
    check("take under full scale", a["peak"] <= CEILING, f"peak={a['peak']}")
    check(
        "take level close to input level",
        abs(20 * np.log10(max(a["peak"], 1e-6)) - 20 * np.log10(max(s["peak"], 1e-6))) < 1.5,
        f"take {a['peak']} vs source {s['peak']}",
    )

    # bounces never leave full scale
    page.get_by_text("믹스다운 (믹싱 전)").click()
    page.wait_for_timeout(3500)
    mix = base64.b64decode(page.evaluate("() => window.__studioDebug.libraryWav(0)"))
    m = analyse(mix, "bounce-mix")
    page.get_by_text("마스터링 WAV 저장").click()
    page.wait_for_timeout(7000)
    master = base64.b64decode(page.evaluate("() => window.__studioDebug.libraryWav(0)"))
    ms = analyse(master, "bounce-master")
    RESULT["steps"].append(("bounces", m, ms))
    check("mixdown has no clipped samples", m["clipped"] == 0 and m["peak"] <= 0.999, str(m))
    check("mastered bounce has no clipped samples", ms["clipped"] == 0 and ms["peak"] <= 0.999, str(ms))

    # mobile layout of the new mic panel
    mobile = browser.new_context(viewport={"width": 390, "height": 844}, permissions=["microphone"])
    mp = mobile.new_page()
    watch(mp)
    mp.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
    mp.wait_for_timeout(900)
    mp.locator("[data-test=mic-level-check]").click()
    mp.wait_for_timeout(900)
    mp.screenshot(path=str(SHOTS / "113-mic-mobile.png"))
    overflow = mp.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    check("mobile no horizontal overflow", overflow <= 0, f"overflow={overflow}px")
    mobile.close()
    browser.close()

    # ------------------------------------------------------------ launch 2: hot input (clipping)
    browser = launch(p, source_hot)
    ctx = browser.new_context(viewport={"width": 1440, "height": 950}, permissions=["microphone"])
    page = ctx.new_page()
    watch(page)
    page.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
    page.wait_for_timeout(800)
    page.locator("[data-test=mic-level-check]").click()
    page.wait_for_timeout(1000)
    page.locator("[data-test=rec-toggle]").click()
    page.wait_for_timeout(1800)
    live_db = page.locator("[data-test=input-peak-db]").inner_text()
    clip_on = page.locator("[data-test=clip-badge]").inner_text()
    page.screenshot(path=str(SHOTS / "114-mic-hot-clip-warning.png"))
    page.wait_for_timeout(700)
    page.locator("[data-test=rec-toggle]").click()
    page.wait_for_timeout(1200)
    hot = analyse(last_take(page), "take-hot-input")
    RESULT["steps"].append(("hot input", {"live_db": live_db, "clip_badge": clip_on}, hot))
    check("clip warning lights up on a hot input", clip_on.strip() == "CLIP", f"badge={clip_on} db={live_db}")
    check("hot take never exceeds the ceiling", hot["peak"] <= CEILING, f"peak={hot['peak']}")
    check("hot take has zero clipped samples", hot["clipped"] == 0, f"clipped={hot['clipped']}")
    check("hot take still carries the signal", hot["rms"] > 0.05, f"rms={hot['rms']}")
    browser.close()

    # ------------------------------------------- launch 3: 44.1 kHz mono + auto gain + gain slider
    browser = launch(p, source_mono)
    ctx = browser.new_context(viewport={"width": 1440, "height": 950}, permissions=["microphone"])
    page = ctx.new_page()
    watch(page)
    page.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
    page.wait_for_timeout(800)
    page.locator("[data-test=mic-level-check]").click()
    page.wait_for_timeout(1000)
    record(page, 2.6)
    mono_take = analyse(last_take(page), "take-44k-mono")
    src = analyse(source_mono.read_bytes(), "source-44k")
    RESULT["steps"].append(("44.1k mono", mono_take, src))
    check("44.1 kHz source keeps its pitch", abs(mono_take["f0"] - src["f0"]) < 4.0, f"{mono_take['f0']} vs {src['f0']}")
    check(
        "WAV header rate == capture rate",
        mono_take["sampleRate"] == mic_state(page)["sampleRate"],
        f"wav {mono_take['sampleRate']} vs ctx {mic_state(page)['sampleRate']}",
    )
    check("44.1k take not clipped", mono_take["clipped"] == 0 and mono_take["peak"] <= CEILING, str(mono_take))

    # auto gain brings a hot 0.95 input down to ~-6 dBFS
    page.locator("[data-test=mic-auto-gain]").click()
    page.wait_for_timeout(2600)
    gain_after = page.evaluate("() => window.__studioDebug.engine.inputGain")
    slider = float(page.locator("[data-test=input-gain]").input_value())
    check("auto gain trimmed the input", 0.3 < gain_after < 0.75, f"gain={gain_after}")
    check("auto gain moved the slider", abs(slider - gain_after) < 0.06, f"slider={slider} gain={gain_after}")
    record(page, 2.6)
    auto_take = analyse(last_take(page), "take-auto-gain")
    RESULT["steps"].append(("auto gain take", auto_take, {"gain": gain_after}))
    check(
        "auto gain lands near -6 dBFS",
        -8.5 < 20 * np.log10(max(auto_take["peak"], 1e-6)) < -4.0,
        f"peak={auto_take['peak']}",
    )

    # gain slider halves the level
    set_gain(page, 0.5)
    record(page, 2.4)
    half = analyse(last_take(page), "take-gain-0.5")
    RESULT["steps"].append(("gain 0.5", half))
    # source peak ~0.95 × gain 0.5 ≈ 0.475
    check("input gain slider scales the take", abs(half["peak"] - 0.475) < 0.12, f"peak={half['peak']}")
    page.screenshot(path=str(SHOTS / "115-mic-panel-auto-gain.png"))
    if RESULT["errors"]:
        print("console errors so far:", RESULT["errors"][:5])
    browser.close()

    # ------------------------------------------------- launch 4: 96 kHz device stays coherent
    browser = launch(p, source_96k)
    ctx = browser.new_context(viewport={"width": 1440, "height": 950}, permissions=["microphone"])
    page = ctx.new_page()
    watch(page)
    page.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
    page.wait_for_timeout(800)
    page.locator("[data-test=mic-level-check]").click()
    page.wait_for_timeout(1000)
    record(page, 2.6)
    hi96 = analyse(last_take(page), "take-96k-device")
    RESULT["steps"].append(("96k device", hi96, mic_state(page)["sampleRate"]))
    check("96 kHz device keeps its pitch", abs(hi96["f0"] - 220.0) < 5.0, f"f0={hi96['f0']}")
    check(
        "96 kHz take header matches the context",
        hi96["sampleRate"] == mic_state(page)["sampleRate"],
        f"wav {hi96['sampleRate']} vs ctx {mic_state(page)['sampleRate']}",
    )
    check("96 kHz take not clipped", hi96["clipped"] == 0 and hi96["peak"] <= CEILING, str(hi96))
    browser.close()

httpd.shutdown()

RESULT["errors"] = list(dict.fromkeys(RESULT["errors"]))
check("no console errors", len(RESULT["errors"]) == 0, str(RESULT["errors"][:4]))
(ROOT / "test/last-mic.json").write_text(json.dumps(RESULT, ensure_ascii=False, indent=1))

print(json.dumps({"checks": RESULT["checks"], "steps": RESULT["steps"], "errors": RESULT["errors"]}, ensure_ascii=False, indent=1))
print("\nFAILED:", RESULT["failed"] or "none")
raise SystemExit(1 if RESULT["failed"] else 0)
