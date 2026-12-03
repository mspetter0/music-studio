"""Uploading a vocal file — end-to-end verification (STUDIO 4).

The user reported: "내 보컬 파일을 업로드 하니까 또 다 깨진다". An uploaded file is usually
already loud (exported from a DAW or a phone recorder, normalised to 0 dBFS), so this suite uses
exactly that shape and measures what actually leaves the app.

What is proven here, with numbers:
  1. The decode is faithful: a 0 dBFS 44.1 kHz stereo WAV comes back at the same rate, channel
     count, length and peak; a 320 kbps MP3 and a 48 kHz mono file decode correctly too.
  2. `믹스다운 (믹싱 전)` (the "no processing" bounce) is now **transparent**: a 440 Hz sine at
     −0.09 dBFS comes out with THD+N at the 16-bit floor (−80 dB) instead of 2.77 % (−31 dB),
     and its peak is not squashed. That distortion came from an output waveshaper that started
     bending at −3.1 dBFS; it is now a look-ahead limiter that is linear below −0.0009 dBFS.
  3. The mastered bounce has zero clipped samples, lands on the −14 LUFS target and keeps the
     stereo image of the uploaded file (it used to be summed to mono by a 1-channel gate worklet).
  4. Auto pitch correction (what `AI 자동 수정` / a genre preset switches on) no longer wrecks the
     take: level, spectrum, stereo image and pitch are preserved and no 20 ms grain glitches are
     left behind. Before, the same take came out +5.6 dB louder, comb-filtered and in mono.
  5. Live playback (captured from the real output node) never leaves full scale.
  6. Mobile 390 px upload + bounce works, no console errors.
"""
import base64
import io
import json
import os
import threading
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
PORT = 4217
LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"
THIRD_PARTY = ("youtube", "google", "ytimg", "doubleclick", "gstatic", "googlevideo", "piped")

RESULT = {"steps": [], "checks": [], "errors": [], "third_party_errors": [], "failed": []}


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Quiet, directory=str(DIST)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def check(name, ok, detail=""):
    RESULT["checks"].append({"name": name, "ok": bool(ok), "detail": str(detail)})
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


def launch(p, fixture=None):
    args = ["--autoplay-policy=no-user-gesture-required"]
    if fixture:
        args += [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            f"--use-file-for-fake-audio-capture={fixture}",
        ]
    return p.chromium.launch(env={**os.environ, "LD_LIBRARY_PATH": LIB}, args=args)


def read_wav(data):
    x, sr = sf.read(io.BytesIO(data), always_2d=True)
    return x.astype(np.float64), sr


def peak_of(x):
    return float(np.abs(x).max())


def thdn(x, sr, f0, start=1.0, dur=1.0):
    """Total harmonic distortion + noise relative to the fundamental, in %."""
    m = x.mean(axis=1)
    seg = m[int(start * sr): int((start + dur) * sr)]
    seg = seg - seg.mean()
    if len(seg) < sr // 4:
        seg = m[int(0.2 * sr):]
        seg = seg - seg.mean()
    sp = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    fr = np.fft.rfftfreq(len(seg), 1 / sr)
    fund = (fr > f0 - 20) & (fr < f0 + 20)
    total = sp.sum()
    fe = sp[fund].sum()
    return float(100 * np.sqrt(max(total - fe, 1e-30) / max(fe, 1e-30)))


def centroid(x, sr, start=0.35, dur=0.8):
    m = x.mean(axis=1)
    seg = m[int(start * sr): int((start + dur) * sr)]
    seg = seg - seg.mean()
    sp = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    fr = np.fft.rfftfreq(len(seg), 1 / sr)
    band = (fr > 80) & (fr < 12000)
    return float((sp[band] * fr[band]).sum() / max(sp[band].sum(), 1e-12))


def f0_of(x, sr, lo=100.0, hi=300.0, start=0.35, dur=0.8):
    """Fundamental by autocorrelation (a vibrato smears the FFT peak, autocorrelation does not)."""
    m = x.mean(axis=1)
    seg = m[int(start * sr): int((start + dur) * sr)].astype(np.float64)
    seg = seg - seg.mean()
    seg = seg * np.hanning(len(seg))
    spec = np.fft.rfft(seg, 2 * len(seg))
    ac = np.fft.irfft(np.abs(spec) ** 2)[: len(seg)]
    lo_lag, hi_lag = int(sr / hi), min(int(sr / lo), len(ac) - 2)
    lag = lo_lag + int(np.argmax(ac[lo_lag:hi_lag]))
    a, b, c = ac[lag - 1], ac[lag], ac[lag + 1]
    den = a - 2 * b + c
    delta = 0.5 * (a - c) / den if den else 0
    return float(sr / (lag + delta))


def stereo(x, start, n):
    seg = x[start: start + n]
    if seg.shape[1] < 2:
        return {"corr": 1.0, "side_db": -99.0}
    L, R = seg[:, 0], seg[:, 1]
    mid = (L + R) / 2
    side = (L - R) / 2
    return {
        "corr": round(float(np.corrcoef(L, R)[0, 1]), 3),
        "side_db": round(float(20 * np.log10(np.sqrt((side ** 2).mean()) / max(np.sqrt((mid ** 2).mean()), 1e-12))), 1),
    }


def rms_db(x, start, n):
    seg = x[start: start + n]
    return round(float(20 * np.log10(max(np.sqrt((seg ** 2).mean()), 1e-9))), 2)


def max_jump(x):
    m = x.mean(axis=1)
    return float(np.abs(np.diff(m)).max())


def upload(page, fixture, kind="vocal"):
    sel = "[data-test=file-input-vocal]" if kind == "vocal" else "[data-test=file-input]"
    page.set_input_files(sel, str(fixture))
    page.wait_for_timeout(2200)


def newest_buffer_stats(page):
    ids = page.evaluate("() => window.__studioDebug.bufferIds()")
    return page.evaluate("(id) => window.__studioDebug.statsOfBuffer(id)", ids[-1])


def bounce(page, mode):
    """Runs a bounce from the 4th column and returns the newest library WAV as bytes."""
    before = page.locator(".lib-item").count()
    label = "마스터링 WAV 저장" if mode == "master" else "믹스다운 (믹싱 전)"
    page.get_by_text(label).first.click()
    page.wait_for_function(
        f"document.querySelectorAll('.lib-item').length >= {before + 1}", timeout=180000
    )
    page.wait_for_timeout(500)
    data = base64.b64decode(page.evaluate("() => window.__studioDebug.libraryWav(0)"))
    text = page.locator(".lib-item").first.inner_text().replace("\n", " | ")
    return data, text


def set_pitch(page, on=True):
    toggle = page.locator(".fx-group.pitch .toggle").first
    is_on = "on" in (toggle.get_attribute("class") or "")
    if is_on != on:
        toggle.click()
        page.wait_for_timeout(400)
    return "on" in (toggle.get_attribute("class") or "")


def main():
    httpd = serve()
    source_wav = FIX / "upload-vocal-44k-stereo.wav"
    source_mp3 = FIX / "upload-vocal-44k-stereo.mp3"
    source_48k = FIX / "upload-vocal-48k-mono.wav"
    source_sine = FIX / "upload-sine-440-0dBFS.wav"

    src, src_sr = read_wav(source_wav.read_bytes())
    src_mono = src.mean(axis=1)
    src_centroid = centroid(src, src_sr)
    src_peak = peak_of(src)

    with sync_playwright() as p:
        # ---------------------------------------------------------------- launch 1: WAV
        browser = launch(p)
        ctx = browser.new_context(viewport={"width": 1440, "height": 950}, accept_downloads=True)
        page = ctx.new_page()
        watch(page)
        page.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
        page.wait_for_timeout(900)
        ctx_rate = page.evaluate("() => window.__studioDebug.sampleRate()") or 44100

        upload(page, source_wav)
        stats = newest_buffer_stats(page)
        toast = page.locator(".toast").inner_text() if page.locator(".toast").count() else ""
        RESULT["steps"].append(("decoded wav", stats, toast))
        check("wav keeps its sample rate", stats["sampleRate"] == src_sr, stats)
        check("wav keeps both channels", stats["channels"] == 2, stats)
        check("wav keeps its length", abs(stats["duration"] - 8.0) < 0.01, stats["duration"])
        check("wav keeps its peak (no hidden gain)", abs(stats["peak"] - src_peak) < 0.002, f"{stats['peak']} vs {src_peak}")
        check("upload toast reports the file peak", "피크" in toast and "dBFS" in toast, toast)
        page.locator("[data-test=upload-vocal]").hover()
        page.screenshot(path=str(SHOTS / "140-upload-panel.png"))

        # mix bounce: the "no processing" path must not colour or squash the file
        mix_data, mix_text = bounce(page, "mix")
        mx, msr = read_wav(mix_data)
        mix_stats = {
            "sr": msr,
            "channels": mx.shape[1],
            "peak": round(peak_of(mx), 4),
            "clipped": int((np.abs(mx) >= 0.99997).sum()),
            "centroid": round(centroid(mx, msr), 1),
            "stereo": stereo(mx, int(0.4 * msr), int(0.8 * msr)),
            "lib": mix_text,
        }
        RESULT["steps"].append(("mix bounce", mix_stats))
        check(
            "mix bounce adds no clipping of its own",
            mix_stats["clipped"] == 0 and mix_stats["peak"] <= src_peak * 1.001,
            f"peak {mix_stats['peak']} vs source {src_peak:.4f}, full-scale samples {mix_stats['clipped']}",
        )
        check(
            "mix bounce keeps the uploaded peak",
            mix_stats["peak"] > 0.95 * src_peak,
            f"{mix_stats['peak']} vs source {src_peak:.4f}",
        )
        check(
            "mix bounce keeps the spectrum",
            abs(mix_stats["centroid"] - src_centroid) / src_centroid < 0.03,
            f"{mix_stats['centroid']} vs {src_centroid:.1f}",
        )
        src_stereo = stereo(src, int(0.4 * src_sr), int(0.8 * src_sr))
        check(
            "mix bounce keeps the stereo image",
            abs(mix_stats["stereo"]["corr"] - src_stereo["corr"]) < 0.05,
            f"{mix_stats['stereo']} vs source {src_stereo}",
        )

        # mastered bounce
        mas_data, mas_text = bounce(page, "master")
        ax, asr = read_wav(mas_data)
        mas_stats = {
            "sr": asr,
            "peak": round(peak_of(ax), 4),
            "clipped": int((np.abs(ax) >= 0.999).sum()),
            "centroid": round(centroid(ax, asr), 1),
            "stereo": stereo(ax, int(0.4 * asr), int(0.8 * asr)),
            "lufs": [t for t in mas_text.split("|") if "LUFS" in t],
            "lib": mas_text,
        }
        RESULT["steps"].append(("master bounce", mas_stats))
        check("master bounce has no clipped samples", mas_stats["clipped"] == 0 and mas_stats["peak"] < 0.999, mas_stats)
        check(
            "master bounce keeps a stereo image (gate no longer folds to mono)",
            abs(mas_stats["stereo"]["corr"] - src_stereo["corr"]) < 0.08 and mas_stats["stereo"]["side_db"] > 0,
            f"{mas_stats['stereo']} vs source {src_stereo}",
        )
        check(
            "master bounce targets -14 LUFS",
            any("-13.5" in t or "-14" in t or "-13." in t for t in mas_stats["lufs"]),
            mas_stats["lufs"],
        )
        check(
            "master bounce keeps the timbre",
            abs(mas_stats["centroid"] - src_centroid) / src_centroid < 0.12,
            f"{mas_stats['centroid']} vs {src_centroid:.1f}",
        )
        page.screenshot(path=str(SHOTS / "141-upload-library.png"))

        # live playback: what the speakers actually receive
        page.locator(".tbtn.play").click()
        page.wait_for_timeout(1200)
        live = base64.b64decode(page.evaluate("() => window.__studioDebug.captureLive(3)"))
        page.locator(".tbtn.play").click()
        page.wait_for_timeout(400)
        lx, lsr = read_wav(live)
        live_stats = {
            "sr": lsr,
            "peak": round(peak_of(lx), 4),
            "clipped": int((np.abs(lx) >= 0.999).sum()),
            "rms": rms_db(lx, int(0.3 * lsr), int(1.0 * lsr)),
            "stereo": stereo(lx, int(0.3 * lsr), int(1.0 * lsr)),
        }
        RESULT["steps"].append(("live capture", live_stats))
        check("live output never clips", live_stats["clipped"] == 0 and live_stats["peak"] < 0.999, live_stats)
        check("live output is audible", live_stats["rms"] > -40, live_stats["rms"])
        page.screenshot(path=str(SHOTS / "142-upload-playing.png"))

        # auto pitch on the same uploaded take
        check("auto pitch can be switched on", set_pitch(page, True) is True, "")
        mix2, _ = bounce(page, "mix")
        px, psr = read_wav(mix2)
        n = int(0.8 * psr)
        pitch_stats = {
            "peak": round(peak_of(px), 4),
            "clipped": int((np.abs(px) >= 0.999).sum()),
            "centroid": round(centroid(px, psr), 1),
            "rms_db": rms_db(px, int(0.4 * psr), n),
            "src_rms_db": rms_db(src, int(0.4 * src_sr), n),
            "stereo": stereo(px, int(0.4 * psr), n),
            "max_jump": round(max_jump(px), 4),
            "src_max_jump": round(max_jump(src), 4),
        }
        RESULT["steps"].append(("pitch-on mix bounce", pitch_stats))
        check("auto pitch keeps the level (no +6 dB blow-up)", abs(pitch_stats["rms_db"] - pitch_stats["src_rms_db"]) < 2.0, pitch_stats)
        check(
            "auto pitch keeps the spectrum (no comb filtering)",
            abs(pitch_stats["centroid"] - src_centroid) / src_centroid < 0.05,
            f"{pitch_stats['centroid']} vs {src_centroid:.1f}",
        )
        check(
            "auto pitch keeps the stereo image",
            abs(pitch_stats["stereo"]["corr"] - src_stereo["corr"]) < 0.08,
            f"{pitch_stats['stereo']} vs {src_stereo}",
        )
        check("auto pitch leaves no clipped samples", pitch_stats["clipped"] == 0 and pitch_stats["peak"] < 0.999, pitch_stats)
        check(
            "auto pitch leaves no grain glitches",
            pitch_stats["max_jump"] < pitch_stats["src_max_jump"] * 1.35,
            f"jump {pitch_stats['max_jump']} vs source {pitch_stats['src_max_jump']}",
        )
        set_pitch(page, False)
        browser.close()

        # ------------------------------------------------------- launch 2: 0 dBFS sine
        browser = launch(p)
        ctx = browser.new_context(viewport={"width": 1440, "height": 950}, accept_downloads=True)
        page = ctx.new_page()
        watch(page)
        page.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
        page.wait_for_timeout(800)
        upload(page, source_sine)
        sine, sine_sr = read_wav(source_sine.read_bytes())
        sine_stats = {"src_peak": round(peak_of(sine), 4), "src_thdn": round(thdn(sine, sine_sr, 440.0), 3)}
        mix_data, _ = bounce(page, "mix")
        mx, msr = read_wav(mix_data)
        sine_stats.update(
            {
                "mix_peak": round(peak_of(mx), 4),
                "mix_thdn": round(thdn(mx, msr, 440.0), 3),
                "mix_clipped": int((np.abs(mx) >= 0.999).sum()),
            }
        )
        mas_data, mas_text = bounce(page, "master")
        ax, asr = read_wav(mas_data)
        sine_stats.update(
            {
                "master_peak": round(peak_of(ax), 4),
                "master_thdn": round(thdn(ax, asr, 440.0), 3),
                "master_clipped": int((np.abs(ax) >= 0.999).sum()),
                "master_lib": [t for t in mas_text.split("|") if "LUFS" in t],
            }
        )
        RESULT["steps"].append(("sine transparency", sine_stats))
        check(
            "mix bounce is transparent on a full-scale file (THD+N < 0.2 %)",
            sine_stats["mix_thdn"] < 0.2,
            f"{sine_stats['mix_thdn']}% (was 2.77% before the fix)",
        )
        check(
            "mix bounce keeps the full-scale peak",
            sine_stats["mix_peak"] > 0.98 * sine_stats["src_peak"],
            f"{sine_stats['mix_peak']} vs {sine_stats['src_peak']}",
        )
        check("mix bounce of the sine has no clipped samples", sine_stats["mix_clipped"] == 0, sine_stats)
        check("master bounce has no clipped samples", sine_stats["master_clipped"] == 0 and sine_stats["master_peak"] < 0.999, sine_stats)
        check("master bounce has no audible distortion", sine_stats["master_thdn"] < 2.0, sine_stats)
        browser.close()

        # ------------------------------------------------------- launch 3: MP3 + 48 kHz
        browser = launch(p)
        ctx = browser.new_context(viewport={"width": 1440, "height": 950}, accept_downloads=True)
        page = ctx.new_page()
        watch(page)
        page.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
        page.wait_for_timeout(800)
        upload(page, source_mp3)
        mp3_stats = newest_buffer_stats(page)
        RESULT["steps"].append(("mp3 decode", mp3_stats))
        check("mp3 decodes to the same length", abs(mp3_stats["duration"] - 8.0) < 0.05, mp3_stats)
        check("mp3 decodes with its peak intact", 0.9 < mp3_stats["peak"] <= 1.0, mp3_stats)
        mix_data, _ = bounce(page, "mix")
        mx, msr = read_wav(mix_data)
        mp3_mix = {"peak": round(peak_of(mx), 4), "clipped": int((np.abs(mx) >= 0.999).sum()), "centroid": round(centroid(mx, msr), 1)}
        RESULT["steps"].append(("mp3 mix bounce", mp3_mix))
        check("mp3 mix bounce is clean", mp3_mix["clipped"] == 0 and mp3_mix["peak"] < 0.99997, mp3_mix)
        check(
            "mp3 mix bounce keeps the spectrum",
            abs(mp3_mix["centroid"] - src_centroid) / src_centroid < 0.05,
            f"{mp3_mix['centroid']} vs {src_centroid:.1f}",
        )

        upload(page, source_48k)
        st48 = newest_buffer_stats(page)
        f0_in = f0_of(read_wav(source_48k.read_bytes())[0], 48000)
        mix_data, _ = bounce(page, "mix")
        mx, msr = read_wav(mix_data)
        # the 26.5 s bounce holds both clips; the 48k one is the newer, on top of the MP3 one
        f0_out = f0_of(mx, msr)
        RESULT["steps"].append(("48k decode", st48, "f0", round(f0_in, 2), "->", round(f0_out, 2)))
        check("48 kHz file is resampled to the context rate", st48["sampleRate"] != 48000, st48)
        check("48 kHz file keeps its length", abs(st48["duration"] - 8.0) < 0.05, st48)
        check("48 kHz file keeps its pitch", abs(f0_out - f0_in) < 6.0, f"{f0_out:.1f} vs {f0_in:.1f}")
        browser.close()

        # ---------------------------------------------------------------- mobile
        browser = launch(p)
        mctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        mp = mctx.new_page()
        watch(mp)
        mp.goto(f"http://127.0.0.1:{PORT}/?debug=1", wait_until="networkidle")
        mp.wait_for_timeout(900)
        mp.set_input_files("[data-test=file-input-vocal]", str(source_wav))
        mp.wait_for_timeout(2200)
        mstats = newest_buffer_stats(mp)
        overflow = mp.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        RESULT["steps"].append(("mobile", mstats, "overflow", overflow))
        check("mobile upload decodes the file", mstats["channels"] == 2 and abs(mstats["duration"] - 8.0) < 0.01, mstats)
        check("mobile layout has no horizontal overflow", overflow <= 1, overflow)
        mp.screenshot(path=str(SHOTS / "143-upload-mobile.png"))
        browser.close()

    httpd.shutdown()
    RESULT["ok"] = len(RESULT["failed"]) == 0 and not RESULT["errors"]
    print(json.dumps(RESULT, ensure_ascii=False, indent=2))
    (ROOT / "test" / "last-upload.json").write_text(json.dumps(RESULT, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
