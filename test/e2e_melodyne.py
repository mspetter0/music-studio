"""Melodyne-style graphic tune editor — end-to-end verification (STUDIO 4).

What this proves
  1. A vocal take is analysed into syllable blobs and drawn on the piano roll (blocks + curve).
  2. Mouse dragging a blob changes its pitch (+12 semitones) and the change is audible: the
     exported WAV fundamental of that syllable doubles (FFT).
  3. Double click = perfect tune, All Auto-Tune = snap to the chosen key/scale, Reset = neutral.
  4. Zoom / play / close+reopen keep the edited state.
  5. An already-recorded vocal file can be uploaded as a vocal track (and MR<->vocal can be
     switched), so existing vocal recordings get mixing, mastering and tuning.
  6. Mobile 390px layout fits, editor opens and drags with touch-sized controls.
  7. No console errors.
"""
import json
import os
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
PORT = 4193
RESULT = {"steps": [], "errors": [], "logs": []}
LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def read_wav(path):
    with wave.open(str(path)) as f:
        n, ch, sr = f.getnframes(), f.getnchannels(), f.getframerate()
        data = np.frombuffer(f.readframes(n), dtype="<i2").astype(np.float32) / 32768.0
    return data.reshape(-1, ch).mean(axis=1), sr


def f0_window(sig, sr, t0, dur, lo=70, hi=2000):
    seg = sig[int(sr * t0): int(sr * (t0 + dur))]
    seg = seg[np.abs(seg) > 1e-4]
    if seg.size < 2048:
        return 0.0
    spec = np.abs(np.fft.rfft(seg * np.hanning(seg.size)))
    freqs = np.fft.rfftfreq(seg.size, 1 / sr)
    band = (freqs > lo) & (freqs < hi)
    return float(freqs[band][np.argmax(spec[band])])


def frame_f0(sig, sr, hop=0.02, win=0.09):
    out = []
    n = int(sr * win)
    step = int(sr * hop)
    for start in range(0, max(1, len(sig) - n), step):
        seg = sig[start:start + n]
        if np.sqrt(np.mean(seg ** 2)) < 0.01:
            continue
        seg = seg - seg.mean()
        corr = np.correlate(seg, seg, mode="full")[n - 1:]
        lo, hi = int(sr / 1000), int(sr / 65)
        if hi >= len(corr):
            continue
        lag = lo + int(np.argmax(corr[lo:hi]))
        if lag <= 0 or corr[lag] / (corr[0] + 1e-9) < 0.5:
            continue
        y0, y1, y2 = corr[lag - 1], corr[lag], corr[lag + 1]
        denom = y0 - 2 * y1 + y2
        shift = 0.5 * (y0 - y2) / denom if denom != 0 else 0.0
        freq = sr / (lag + max(-0.5, min(0.5, shift)))
        if 65 < freq < 1200:
            out.append(freq)
    return out


def note_deviation(sig, sr, notes):
    """Median pitch of each syllable vs. the nearest semitone, in cents (vibrato averaged out)."""
    devs = []
    for n in notes:
        t0 = n["start"] + 0.05
        t1 = n["end"] - 0.02
        if t1 - t0 < 0.12:
            continue
        freqs = frame_f0(sig[int(sr * t0): int(sr * t1)], sr)
        if len(freqs) < 3:
            continue
        midi = 69 + 12 * np.log2(np.median(freqs) / 440)
        devs.append(abs(midi - round(midi)) * 100)
    return (float(np.mean(devs)) if devs else None), len(devs)


def deviation_cents(sig, sr, hop=0.05, win=0.09):
    """Mean |cents| of voiced frames from the nearest semitone (autocorrelation f0)."""
    devs = []
    step = int(sr * hop)
    n = int(sr * win)
    for start in range(0, len(sig) - n, step):
        seg = sig[start:start + n]
        if np.sqrt(np.mean(seg ** 2)) < 0.01:
            continue
        seg = seg - seg.mean()
        corr = np.correlate(seg, seg, mode="full")[n - 1:]
        lo, hi = int(sr / 1000), int(sr / 65)
        if hi >= len(corr):
            continue
        window = corr[lo:hi]
        lag = lo + int(np.argmax(window))
        if corr[lag] / (corr[0] + 1e-9) < 0.5:
            continue
        y0, y1, y2 = corr[lag - 1], corr[lag], corr[lag + 1]
        denom = y0 - 2 * y1 + y2
        shift = 0.5 * (y0 - y2) / denom if denom != 0 else 0.0
        lag_ref = lag + max(-0.5, min(0.5, shift))
        freq = sr / lag_ref
        if freq < 70 or freq > 1200:
            continue
        midi = 69 + 12 * np.log2(freq / 440)
        devs.append(abs(midi - round(midi)) * 100)
    return float(np.mean(devs)) if devs else None, len(devs)


def make_upload_fixture(path):
    """A short 'already recorded vocal' file: three drifting notes over a room floor."""
    sr = 44100
    total = 2.4
    t = np.arange(int(sr * total)) / sr
    sig = np.zeros_like(t)
    for i, (start, dur, freq) in enumerate([(0.1, 0.6, 293.66), (0.75, 0.7, 349.23), (1.55, 0.7, 440.0)]):
        mask = (t >= start) & (t < start + dur)
        local = t[mask] - start
        vib = 0.012 * np.sin(2 * np.pi * 5.2 * local)
        env = np.minimum(1, local / 0.05) * np.minimum(1, (dur - local) / 0.12)
        sig[mask] += 0.35 * env * np.sin(2 * np.pi * (freq * (1 + vib + 0.008 * (i - 1))) * local)
    sig += np.random.default_rng(3).normal(0, 0.002, sig.shape)
    out = np.stack([sig, sig], axis=1)
    with wave.open(str(path), "wb") as f:
        f.setnchannels(2)
        f.setsampwidth(2)
        f.setframerate(sr)
        f.writeframes((np.clip(out, -1, 1) * 32767).astype("<i2").tobytes())


def main():
    make_upload_fixture(FIX / "vocal-upload.wav")
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Quiet, directory=str(DIST)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    result = RESULT
    errors, logs = result["errors"], result["logs"]
    step = lambda *a: result["steps"].append(a)

    with sync_playwright() as p:
        browser = p.chromium.launch(
            args=[
                "--autoplay-policy=no-user-gesture-required",
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
            ],
            env={**os.environ, "LD_LIBRARY_PATH": LIB},
        )
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
        page = ctx.new_page()
        page.on("console", lambda m: (errors if m.type == "error" else logs).append(m.text))
        page.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))
        page.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        page.wait_for_timeout(900)

        page.get_by_text("샘플 MR 생성", exact=False).first.click()
        page.wait_for_timeout(700)
        page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        page.wait_for_timeout(900)

        # ---------------------------------------------------------- open editor
        page.locator("[data-test=tab-manual]").click()
        page.wait_for_timeout(500)
        page.locator(".man-chip").nth(1).click()
        page.wait_for_timeout(300)
        page.locator("[data-test=open-tune-editor]").click()
        page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes.length > 0", timeout=30000)
        page.wait_for_timeout(700)
        dbg = page.evaluate("() => window.__tuneDebug")
        step("editor open", dbg["open"], "clip", dbg["clipId"][:12], "notes", len(dbg["notes"]))
        step("blob count text", page.locator("[data-test=tune-note-count]").inner_text())
        step("first blobs", [(round(n["start"], 2), round(n["end"], 2), n["label"]) for n in dbg["notes"][:5]])
        step("drift before", round(dbg["driftBefore"], 1), "after", round(dbg["driftAfter"], 1))
        step("canvas", page.locator("[data-test=tune-grid] canvas").count())
        step("status message", page.locator("[data-test=tune-message]").inner_text())
        page.screenshot(path=str(SHOTS / "80-desktop-tune-editor.png"))
        page.locator(".tune-stage").screenshot(path=str(SHOTS / "80b-desktop-tune-roll.png"))

        grid = page.locator("[data-test=tune-grid]")
        box = grid.bounding_box()
        row_h = dbg["rowH"]

        def note_point(index, fresh=True):
            d = page.evaluate("() => window.__tuneDebug") if fresh else dbg
            n = d["notes"][index]
            return box["x"] + n["x"], box["y"] + n["y"], d, n

        # ---------------------------------------------------- drag a blob up 12
        x, y, _, n0 = note_point(1)
        page.mouse.move(x, y)
        page.mouse.down()
        for k in range(1, 13):
            page.mouse.move(x, y - k * row_h, steps=1)
            page.wait_for_timeout(20)
        tip_text = page.locator("[data-test=tune-drag-tip]").inner_text() if page.locator("[data-test=tune-drag-tip]").count() else "(none)"
        step("drag tooltip", tip_text)
        page.screenshot(path=str(SHOTS / "81-desktop-tune-drag.png"))
        page.mouse.up()
        page.wait_for_timeout(500)
        d = page.evaluate("() => window.__tuneDebug")
        step("after +12 drag", d["notes"][1]["semis"], d["notes"][1]["label"], "was", n0["label"])
        step("selected status", page.locator("[data-test=tune-selected]").inner_text())

        # ------------------------------------------------- double click snap
        x2, y2, _, n2 = note_point(3)
        page.mouse.dblclick(x2, y2)
        page.wait_for_timeout(600)
        d = page.evaluate("() => window.__tuneDebug")
        snap_note = d["notes"][3]
        step("dblclick snap", round(snap_note["displayed"], 3), "cents", snap_note["cents"], "msg", page.locator("[data-test=tune-message]").inner_text())

        # ------------------------------------------- shift drag = fine cents
        x3, y3, _, n3 = note_point(5)
        page.keyboard.down("Shift")
        page.mouse.move(x3, y3)
        page.mouse.down()
        page.mouse.move(x3, y3 - row_h * 0.4, steps=5)
        page.wait_for_timeout(120)
        fine_tip = page.locator("[data-test=tune-drag-tip]").inner_text() if page.locator("[data-test=tune-drag-tip]").count() else "(none)"
        page.mouse.up()
        page.keyboard.up("Shift")
        page.wait_for_timeout(400)
        d = page.evaluate("() => window.__tuneDebug")
        step("shift fine drag", d["notes"][5]["semis"], "st", d["notes"][5]["cents"], "c", "tip", fine_tip)

        # ------------------------------------------------- edge drag = length
        x4, y4, _, n4 = note_point(6)
        edge_x = x4 + n4["w"] / 2 - 1
        page.mouse.move(edge_x, y4)
        page.mouse.down()
        page.mouse.move(edge_x + 26, y4, steps=5)
        page.wait_for_timeout(120)
        len_tip = page.locator("[data-test=tune-drag-tip]").inner_text() if page.locator("[data-test=tune-drag-tip]").count() else "(none)"
        page.screenshot(path=str(SHOTS / "81b-desktop-tune-resize.png"))
        page.mouse.up()
        page.wait_for_timeout(400)
        d = page.evaluate("() => window.__tuneDebug")
        step("edge resize", round(n4["end"], 3), "->", round(d["notes"][6]["end"], 3), "tip", len_tip)

        # ------------------------------------------------------ all auto tune
        page.locator("[data-test=tune-autotune]").click()
        page.wait_for_timeout(800)
        d = page.evaluate("() => window.__tuneDebug")
        minor = [9, 11, 0, 2, 4, 5, 7]  # A minor
        in_scale = all(round(n["displayed"]) % 12 in minor and abs(n["displayed"] - round(n["displayed"])) < 0.02 for n in d["notes"])
        step("A minor autotune all in scale", in_scale, "drift after", round(d["driftAfter"], 2))
        page.screenshot(path=str(SHOTS / "82-desktop-tune-autotune.png"))

        page.locator("[data-test=tune-key]").select_option("D")
        page.locator("[data-test=tune-scale]").select_option("major")
        page.wait_for_timeout(200)
        page.locator("[data-test=tune-autotune]").click()
        page.wait_for_timeout(800)
        d = page.evaluate("() => window.__tuneDebug")
        d_major = [2, 4, 6, 7, 9, 11, 1]
        in_d = all(round(n["displayed"]) % 12 in d_major for n in d["notes"])
        step("D major autotune in scale", in_d, "scale label", page.locator("[data-test=tune-scale-label]").inner_text())

        # ------------------------------------------------------------ zoom
        pps0 = d["pps"]
        page.locator("[data-test=tune-zoom-x-in]").click()
        page.wait_for_timeout(300)
        pps1 = page.evaluate("() => window.__tuneDebug.pps")
        page.locator("[data-test=tune-zoom-x-out]").click()
        page.locator("[data-test=tune-zoom-x-out]").click()
        page.wait_for_timeout(300)
        pps2 = page.evaluate("() => window.__tuneDebug.pps")
        row0 = page.evaluate("() => window.__tuneDebug.rowH")
        page.locator("[data-test=tune-zoom-y-in]").click()
        page.wait_for_timeout(250)
        row1 = page.evaluate("() => window.__tuneDebug.rowH")
        step("zoom x", round(pps0, 1), round(pps1, 1), round(pps2, 1), "zoom y", row0, row1)

        # ------------------------------------------------------------- play
        page.locator("[data-test=tune-play]").click()
        page.wait_for_timeout(1500)
        tc = page.locator(".timecode .tc-now").inner_text()
        play_label = page.locator("[data-test=tune-play]").inner_text()
        page.screenshot(path=str(SHOTS / "83-desktop-tune-playing.png"))
        page.locator("[data-test=tune-play]").click()
        page.wait_for_timeout(400)
        step("playhead while playing", tc, "button", play_label)

        # ---------------------------------------------------------- reset
        page.locator("[data-test=tune-reset]").click()
        page.wait_for_timeout(600)
        d = page.evaluate("() => window.__tuneDebug")
        step("after reset offsets", sorted({(n["semis"], n["cents"]) for n in d["notes"]}), "msg", page.locator("[data-test=tune-message]").inner_text())

        # ------------------------------------------------ close / reopen state
        page.locator("[data-test=tune-autotune]").click()
        page.wait_for_timeout(600)
        edited = page.evaluate("() => window.__tuneDebug.notes.map(n => n.semis * 100 + n.cents)")
        page.locator("[data-test=tune-close]").click()
        page.wait_for_timeout(400)
        step("editor closed", page.locator("[data-test=tune-grid]").count())
        page.locator("[data-test=open-tune-editor]").click()
        page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes.length > 0", timeout=20000)
        page.wait_for_timeout(500)
        kept = page.evaluate("() => window.__tuneDebug.notes.map(n => n.semis * 100 + n.cents)")
        step("edits kept after reopen", kept == edited, len(kept))

        # ---------------------------------------------------- audio proof (WAV)
        page.locator("[data-test=tune-close]").click()
        page.wait_for_timeout(300)
        page.locator(".lane-row").nth(1).locator('.ms-btn[title="솔로"]').click()
        page.wait_for_timeout(300)

        def render(name):
            before = page.locator(".lib-item").count()
            page.get_by_text("믹스다운 (믹싱 전)", exact=False).first.click()
            page.wait_for_function(
                f"document.querySelectorAll('.lib-item').length > {before}", timeout=180000
            )
            page.wait_for_timeout(400)
            with page.expect_download(timeout=60000) as dl:
                page.locator(".lib-item").first.locator('.lib-actions button[title="다운로드"]').click()
            path = FIX / name
            dl.value.save_as(str(path))
            return path

        # neutral take
        page.locator("[data-test=open-tune-editor]").click()
        page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes.length > 0", timeout=20000)
        page.wait_for_timeout(400)
        page.locator("[data-test=tune-reset]").click()
        page.wait_for_timeout(500)
        base_note = page.evaluate("() => window.__tuneDebug.notes[1]")
        note_list = [{"start": n["start"], "end": n["end"]} for n in page.evaluate("() => window.__tuneDebug.notes")]
        page.locator("[data-test=tune-close]").click()
        page.wait_for_timeout(300)
        base_path = render("tune-base.wav")
        base, sr = read_wav(base_path)
        t0 = base_note["start"] + 0.06
        dur = max(0.12, (base_note["end"] - base_note["start"]) - 0.14)
        base_f0 = f0_window(base, sr, t0, dur)
        base_dev, base_frames = deviation_cents(base, sr)
        base_note_dev, note_n = note_deviation(base, sr, note_list)
        step("base wav", round(len(base) / sr, 2), "note f0", round(base_f0, 1), "dev", round(base_dev, 1) if base_dev else None, "frames", base_frames)
        step("base per-note detune (cents)", round(base_note_dev, 1) if base_note_dev else None, "notes measured", note_n)

        # +12 semitones on that syllable only
        page.locator("[data-test=open-tune-editor]").click()
        page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes.length > 0", timeout=20000)
        page.wait_for_timeout(400)
        dbg = page.evaluate("() => window.__tuneDebug")
        box = page.locator("[data-test=tune-grid]").bounding_box()
        row_h = dbg["rowH"]
        n = dbg["notes"][1]
        cx, cy = box["x"] + n["x"], box["y"] + n["y"]
        page.mouse.move(cx, cy)
        page.mouse.down()
        for k in range(1, 13):
            page.mouse.move(cx, cy - k * row_h, steps=1)
        page.mouse.up()
        page.wait_for_timeout(500)
        step("syllable +12 offset", page.evaluate("() => window.__tuneDebug.notes[1].semis"))
        page.locator("[data-test=tune-close]").click()
        page.wait_for_timeout(300)
        up_path = render("tune-up12.wav")
        up, _ = read_wav(up_path)
        up_f0 = f0_window(up, sr, t0, dur)
        step("+12 wav note f0", round(up_f0, 1), "ratio", round(up_f0 / base_f0, 3) if base_f0 else None)
        step("octave up on that syllable", bool(base_f0) and 1.85 <= up_f0 / base_f0 <= 2.15)

        # all auto tune → the whole take is closer to the semitone grid
        page.locator("[data-test=open-tune-editor]").click()
        page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes.length > 0", timeout=20000)
        page.wait_for_timeout(400)
        page.locator("[data-test=tune-reset]").click()
        page.wait_for_timeout(400)
        page.locator("[data-test=tune-autotune]").click()
        page.wait_for_timeout(600)
        page.locator("[data-test=tune-close]").click()
        page.wait_for_timeout(300)
        tune_path = render("tune-autotuned.wav")
        tuned, _ = read_wav(tune_path)
        tuned_dev, tuned_frames = deviation_cents(tuned, sr)
        tuned_note_dev, tuned_n = note_deviation(tuned, sr, note_list)
        step("pitch drift base vs autotuned (cents)", round(base_dev, 1) if base_dev else None, round(tuned_dev, 1) if tuned_dev else None, "frames", tuned_frames)
        step("per-note detune base vs autotuned", round(base_note_dev, 1) if base_note_dev else None, round(tuned_note_dev, 1) if tuned_note_dev else None, "notes", tuned_n)
        step("autotune tuned every syllable", bool(base_note_dev and tuned_note_dev) and tuned_note_dev < max(3.0, base_note_dev * 0.4))
        page.screenshot(path=str(SHOTS / "84-desktop-tune-render.png"))
        page.locator(".lane-row").nth(1).locator('.ms-btn[title="솔로"]').click()
        page.wait_for_timeout(300)

        # ------------------------------------- existing vocal file upload + kind
        page.locator(".tune-backdrop").count() and page.locator("[data-test=tune-close]").click()
        with page.expect_file_chooser() as fc:
            page.locator("[data-test=upload-vocal]").click()
        # the picker that opened belongs to the vocal destination input
        chooser_input = fc.value.element.get_attribute("data-test")
        page.wait_for_timeout(300)
        page.locator("[data-test=file-input-vocal]").set_input_files(str(FIX / "vocal-upload.wav"))
        step("vocal picker opened", chooser_input)
        page.wait_for_timeout(1600)
        step("uploaded as vocal clip", page.locator(".take-item").count())
        kinds = page.locator("[data-test=track-kind]").all_inner_texts()
        step("track kinds after vocal upload", kinds)
        step("uploaded clip on vocal track", "VOX" in kinds)
        page.screenshot(path=str(SHOTS / "85-desktop-upload-vocal.png"))

        # MR <-> vocal switch on the MR track
        page.locator("[data-test=track-kind]").first.click()
        page.wait_for_timeout(500)
        switched = page.locator("[data-test=track-kind]").first.inner_text()
        page.locator("[data-test=track-kind]").first.click()
        page.wait_for_timeout(400)
        back = page.locator("[data-test=track-kind]").first.inner_text()
        step("MR→VOX→MR", switched, back)

        # tune editor accepts the uploaded vocal clip too
        page.locator(".take-item").filter(has_text="vocal-upload").first.click()
        page.wait_for_timeout(500)
        page.locator("[data-test=ci-tune]").click()
        page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.open", timeout=20000)
        page.wait_for_timeout(2200)
        up_dbg = page.evaluate("() => window.__tuneDebug")
        step("uploaded file blobs", len(up_dbg["notes"]), page.locator("[data-test=tune-message]").inner_text())
        page.screenshot(path=str(SHOTS / "86-desktop-upload-tune.png"))
        page.locator("[data-test=tune-close]").click()
        page.wait_for_timeout(300)

        step("desktop overflow px", page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth"))
        step("desktop console errors", len(errors))
        page.screenshot(path=str(SHOTS / "87-desktop-final.png"))
        ctx.close()

        # ---------------------------------------------------------- mobile
        mctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        m = mctx.new_page()
        m.on("console", lambda msg: (errors if msg.type == "error" else logs).append(msg.text))
        m.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))
        m.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
        m.wait_for_timeout(1000)
        m.get_by_text("샘플 MR 생성", exact=False).first.click()
        m.wait_for_timeout(800)
        m.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        m.wait_for_timeout(1000)
        m.locator(".mobile-tabs button").nth(1).click()
        m.wait_for_timeout(900)
        m.locator("[data-test=tab-manual]").click()
        m.wait_for_timeout(700)
        m.screenshot(path=str(SHOTS / "88-mobile-manual.png"))
        m.locator("[data-test=open-tune-editor]").click()
        m.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.notes.length > 0", timeout=30000)
        m.wait_for_timeout(800)
        m.screenshot(path=str(SHOTS / "89-mobile-tune-editor.png"))
        mdbg = m.evaluate("() => window.__tuneDebug")
        step("mobile notes", len(mdbg["notes"]), "panel w", m.evaluate("() => document.querySelector('.tune-panel').getBoundingClientRect().width"))
        mbox = m.locator("[data-test=tune-grid]").bounding_box()
        mn = mdbg["notes"][1]
        mx, my = mbox["x"] + min(mn["x"], 300), mbox["y"] + mn["y"]
        m.mouse.move(mx, my)
        m.mouse.down()
        for k in range(1, 4):
            m.mouse.move(mx, my - k * mdbg["rowH"], steps=1)
        m.mouse.up()
        m.wait_for_timeout(600)
        mstep = m.evaluate("() => window.__tuneDebug.notes[1]")
        step("mobile drag semis", mstep["semis"], mstep["label"])
        m.locator("[data-test=tune-autotune]").click()
        m.wait_for_timeout(700)
        m.screenshot(path=str(SHOTS / "90-mobile-tune-autotune.png"))
        step("mobile overflow px", m.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth"))
        step("mobile console errors", len(errors))
        mctx.close()
        browser.close()

    httpd.shutdown()
    result["logs"] = logs[-8:]
    print(json.dumps(result, ensure_ascii=False, indent=2))
    (ROOT / "test" / "last-melodyne.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # keep the partial evidence for debugging
        import traceback

        traceback.print_exc()
        RESULT["errors"].append("EXC: " + repr(exc))
        print(json.dumps(RESULT, ensure_ascii=False, indent=2))
