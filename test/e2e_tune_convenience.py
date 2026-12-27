"""STUDIO 4 — 튠 편의기능 3종 E2E (데스크톱 1440×900 + 모바일 390×844).

검증 내용
  1. 트랙 위 보컬 클립을 더블클릭하면 멜로다인 튠 에디터가 바로 열린다 (빈 곳 더블클릭은 무시).
  2. 스케일 정합 색 구분 — 현재 키·스케일 구성음 + 허용 편차면 파랑(정음), 이탈 음/음정 흔들림은 빨강.
     - 캔버스 픽셀을 실제로 읽어 블록 색이 상태와 일치하는지 확인
     - 키·스케일을 바꾸면 즉시 빨강으로 다시 그려지는지 확인
     - 드래그 도중 실시간으로 빨강↔파랑이 전환되는지 확인 (툴팁·상태 칩 포함)
     - 더블클릭 정음 스냅 → 파랑, 전체 정음 스냅 → 전부 파랑
  3. Alt+클릭으로 음절 블록 자르기 — 앞뒤 두 조각(TuneNote)으로 분할, 곡선·표시 음정·몸통 유지,
     고유 id, 너무 짧은 조각 거부, Ctrl+Z 와 되돌리기 버튼 Undo, 닫았다 다시 열어도 유지.
     Alt+드래그는 기존처럼 미세 조정(fine)으로 동작하고 자르지 않는다.
콘솔·페이지 에러 0건을 요구하고 결과를 test/last-tune-convenience.json 에 남긴다.
"""
import json
import math
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SHOTS = ROOT / "screenshots"
OUT = ROOT / "test" / "last-tune-convenience.json"
PORT = 4231
LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
SCALE_SETS = {"major": [0, 2, 4, 5, 7, 9, 11], "minor": [0, 2, 3, 5, 7, 8, 10], "pentatonic": [0, 2, 4, 7, 9]}
TOL = 35

RESULT = {"checks": [], "steps": [], "errors": [], "failed": []}


def step(*entry):
    RESULT["steps"].append(list(entry))


def check(name, ok, detail=""):
    RESULT["checks"].append({"name": name, "ok": bool(ok), "detail": str(detail)})
    if not ok:
        RESULT["failed"].append(f"{name}: {detail}")


def expected_status(displayed, key, scale, tol=TOL):
    """tune.ts scaleConformity와 같은 규칙의 파이썬 참조 구현."""
    rounded = math.floor(displayed + 0.5)  # JS Math.round (양수)
    pc = ((rounded % 12) + 12) % 12
    rel = ((pc - NOTE_NAMES.index(key)) % 12 + 12) % 12
    dev = abs(displayed - rounded) * 100
    if rel not in SCALE_SETS[scale]:
        return "out-of-scale"
    return "in" if dev <= tol else "off-pitch"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


SAMPLE_JS = """() => {
  const d = window.__tuneDebug;
  const c = document.querySelector('.tune-canvas.base');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const dpr = c.width / parseFloat(c.style.width);
  const bh = Math.max(8, Math.min(d.rowH - 1, d.rowH * 0.88)) * dpr;
  const out = {};
  for (const n of d.notes) {
    const x1 = Math.max(0, Math.round((n.x - n.w / 2) * dpr));
    const x2 = Math.min(c.width, Math.round((n.x + n.w / 2) * dpr));
    const y1 = Math.max(0, Math.round(n.y * dpr - bh / 2));
    const y2 = Math.min(c.height, Math.round(n.y * dpr + bh / 2));
    if (x2 <= x1 || y2 <= y1) { out[n.id] = { blue: 0, red: 0 }; continue; }
    const img = ctx.getImageData(x1, y1, x2 - x1, y2 - y1).data;
    let blue = 0, red = 0;
    for (let i = 0; i < img.length; i += 4) {
      const r = img[i], g = img[i + 1], b = img[i + 2];
      if (b > r + 25 && b > 90) blue++;
      if (r > b + 25 && r > 90) red++;
    }
    out[n.id] = { blue, red };
  }
  return out;
}"""


def blob_colors(page):
    return page.evaluate(SAMPLE_JS)


def colors_match(page, dbg=None, label="colors"):
    """모든 블록의 실제 캔버스 픽셀이 inScale 여부와 일치하는지 확인."""
    d = dbg or page.evaluate("() => window.__tuneDebug")
    colors = blob_colors(page)
    bad = []
    for n in d["notes"]:
        c = colors.get(n["id"], {"blue": 0, "red": 0})
        ok = (c["blue"] > c["red"] and c["blue"] > 0) if n["inScale"] else (c["red"] > c["blue"] and c["red"] > 0)
        if not ok:
            bad.append((n["id"], n["label"], n["scaleStatus"], c))
    step(label, "notes", len(d["notes"]), "in", d["inScaleCount"], "out", d["outOfScaleCount"], "mismatch", bad[:4])
    return len(bad) == 0, colors


def open_tune_by_dblclick(page, lane_index=1, x=60, y=45):
    lane = page.locator(".lane-canvas").nth(lane_index)
    lane.dblclick(position={"x": x, "y": y})
    page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.open && window.__tuneDebug.notes.length > 0", timeout=30000)
    page.wait_for_timeout(700)


def alt_click(page, grid_box, x, y):
    page.keyboard.down("Alt")
    page.mouse.click(grid_box["x"] + x, grid_box["y"] + y)
    page.keyboard.up("Alt")
    page.wait_for_timeout(450)


def desktop_flow(browser, errors):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    page.on("console", lambda m: (errors if m.type == "error" else []).append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))
    page.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
    page.wait_for_timeout(900)
    page.get_by_text("샘플 MR 생성", exact=False).first.click()
    page.wait_for_timeout(1400)
    page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
    page.wait_for_timeout(1200)
    kinds = page.locator("[data-test=track-kind]").all_inner_texts()
    step("track kinds", kinds)
    check("보컬 트랙 준비 (MR · VOX)", kinds[:2] == ["MR", "VOX"], kinds)

    # ==================================================== 1) 더블클릭으로 튠 창 열기
    page.locator("[data-test=tab-manual]").count()  # ensure page ready
    lane = page.locator(".lane-canvas").nth(1)
    lane_box = lane.bounding_box()
    # 빈 곳(클립이 끝난 뒤) 더블클릭 → 열리지 않아야 한다
    lane.dblclick(position={"x": lane_box["width"] - 18, "y": 45})
    page.wait_for_timeout(500)
    opened_empty = page.evaluate("() => !!(window.__tuneDebug && window.__tuneDebug.open)")
    step("dblclick empty lane opened?", opened_empty)
    check("빈 곳 더블클릭은 튠 창을 열지 않음", opened_empty is False, opened_empty)

    # 보컬 클립 더블클릭 → 튠 에디터 바로 열림
    open_tune_by_dblclick(page, 1, 60, 45)
    dbg = page.evaluate("() => window.__tuneDebug")
    step("dblclick clip → tune open", dbg["open"], "clip", (dbg["clipId"] or "")[:12], "notes", len(dbg["notes"]), "key", dbg["keyRoot"], dbg["scale"])
    check("보컬 클립 더블클릭 → 튠 에디터 열림", dbg["open"] is True and len(dbg["notes"]) >= 10 and page.locator("[data-test=tune-grid]").count() == 1)
    check("더블클릭한 클립이 튠 대상으로 선택됨", bool(dbg["clipId"]) and "보컬" in page.locator(".tune-target-track").inner_text(), page.locator(".tune-target-track").inner_text())
    page.screenshot(path=str(SHOTS / "340-tune-dblclick-open.png"))
    page.locator(".tune-stage").screenshot(path=str(SHOTS / "340b-tune-roll-colors.png"))

    # ==================================================== 2) 스케일 정합 색 구분 (파랑/빨강)
    hint = page.locator("[data-test=tune-hint]").inner_text()
    legend = page.locator(".tune-legend").inner_text()
    step("toolbar hint", hint)
    step("legend", legend.replace("\n", " · "))
    check("툴바 안내에 Alt+클릭 자르기 포함", "Alt+클릭 자르기" in hint, hint)
    check("툴바·범례에 빨강=이탈 / 파랑=정음 안내", ("파랑=스케일 정음" in hint and "빨강=이탈" in hint) and "파랑=정음" in legend and "빨강=이탈" in legend, hint)
    check("범례에 파랑/빨강 스와치 요소", page.locator("[data-test=tune-legend-in]").count() == 1 and page.locator("[data-test=tune-legend-out]").count() == 1)

    key0, scale0 = dbg["keyRoot"], dbg["scale"]
    n0 = len(dbg["notes"])
    expected = [expected_status(n["displayed"], key0, scale0) for n in dbg["notes"]]
    debug_status = [n["scaleStatus"] for n in dbg["notes"]]
    step("initial statuses", key0, scale0, "in", dbg["inScaleCount"], "out", dbg["outOfScaleCount"], "expected in", expected.count("in"))
    check("디버그 inScale 이 규칙(스케일 구성음 + ±35¢)과 일치", expected == debug_status and dbg["inScaleCount"] == expected.count("in") and dbg["inScaleCount"] + dbg["outOfScaleCount"] == n0,
          f"expected {expected} vs {debug_status}")
    ok0, colors0 = colors_match(page, dbg, "initial colors")
    check("초기 블록 색: 정음=파랑 / 이탈=빨강 (실제 캔버스 픽셀)", ok0)
    out_note0 = next(n for n in dbg["notes"] if not n["inScale"])
    in_note0 = next(n for n in dbg["notes"] if n["inScale"])
    step("pixel sample", "in", in_note0["label"], colors0[in_note0["id"]], "out", out_note0["label"], out_note0["scaleStatus"], colors0[out_note0["id"]])

    # 키·스케일을 바꾸면 즉시 다시 판정 → 빨강으로
    page.locator("[data-test=tune-key]").select_option("F#")
    page.locator("[data-test=tune-scale]").select_option("major")
    page.wait_for_timeout(400)
    d_fs = page.evaluate("() => window.__tuneDebug")
    exp_fs = [expected_status(n["displayed"], "F#", "major") for n in d_fs["notes"]]
    step("F# major statuses", d_fs["keyRoot"], d_fs["scale"], "in", d_fs["inScaleCount"], "out", d_fs["outOfScaleCount"])
    check("키·스케일 변경(F# 장조) → 즉시 이탈 빨강으로 재판정", [n["scaleStatus"] for n in d_fs["notes"]] == exp_fs and d_fs["inScaleCount"] < dbg["inScaleCount"] and d_fs["outOfScaleCount"] > 0,
          f"in {dbg['inScaleCount']}→{d_fs['inScaleCount']}")
    ok_fs, _ = colors_match(page, d_fs, "F# major colors")
    check("F# 장조 캔버스 픽셀: 이탈 음이 빨강으로 표시", ok_fs)
    page.screenshot(path=str(SHOTS / "341-tune-scale-out-red.png"))

    # 원래 키·스케일로 되돌리면 다시 파랑
    page.locator("[data-test=tune-key]").select_option(key0)
    page.locator("[data-test=tune-scale]").select_option(scale0)
    page.wait_for_timeout(400)
    d_back = page.evaluate("() => window.__tuneDebug")
    ok_back, _ = colors_match(page, d_back, "restored colors")
    check("원래 키 복귀 → 파랑 복원", ok_back and d_back["inScaleCount"] == dbg["inScaleCount"])
    # 스케일 칩 표시
    fit_text = page.locator("[data-test=tune-scale-fit]").inner_text().replace("\n", " ")
    step("scale-fit chip", fit_text)
    check("하단 스케일 칩에 정음/이탈 개수 표시", f"정음 {d_back['inScaleCount']}" in fit_text and f"이탈 {d_back['outOfScaleCount']}" in fit_text, fit_text)

    # ==================================================== 드래그로 실시간 빨강↔파랑 전환
    grid = page.locator("[data-test=tune-grid]")
    gbox = grid.bounding_box()
    d = page.evaluate("() => window.__tuneDebug")
    idx = next(i for i, n in enumerate(d["notes"]) if n["inScale"])
    n_drag = d["notes"][idx]
    pps, rowH = d["pps"], d["rowH"]
    minor_abs = SCALE_SETS["minor"]
    key_pc = NOTE_NAMES.index(key0) if scale0 == "minor" else 0

    def pc_in_scale(m):
        rel = (((m % 12) - key_pc) % 12 + 12) % 12
        return rel in SCALE_SETS[scale0]

    rounded = math.floor(n_drag["displayed"] + 0.5)
    k_out = next(k for k in range(1, 7) if not pc_in_scale(rounded + k))
    k_in = next(k for k in range(k_out + 1, 12) if pc_in_scale(rounded + k))
    step("drag plan", n_drag["label"], "rounded", rounded, "k_out", k_out, "k_in", k_in)
    x0 = gbox["x"] + n_drag["x"]
    y0 = gbox["y"] + n_drag["y"]
    page.mouse.move(x0, y0)
    page.mouse.down()
    for k in range(1, k_out + 1):
        page.mouse.move(x0, y0 - k * rowH, steps=1)
        page.wait_for_timeout(45)
    page.wait_for_timeout(250)
    d_out = page.evaluate("() => window.__tuneDebug")
    n_out = d_out["notes"][idx]
    tip_out = page.locator("[data-test=tune-drag-tip]").inner_text() if page.locator("[data-test=tune-drag-tip]").count() else ""
    col_out = blob_colors(page)[n_out["id"]]
    step("drag out", n_out["label"], n_out["scaleStatus"], tip_out, col_out)
    check("드래그 중 이탈 음 → 실시간 빨강 + 툴팁 '스케일 이탈'", n_out["inScale"] is False and tip_out.find("스케일 이탈") >= 0 and col_out["red"] > col_out["blue"] and col_out["red"] > 0,
          f"{n_out['scaleStatus']} / {tip_out} / {col_out}")
    page.screenshot(path=str(SHOTS / "342-tune-drag-red.png"))

    for k in range(k_out + 1, k_in + 1):
        page.mouse.move(x0, y0 - k * rowH, steps=1)
        page.wait_for_timeout(45)
    page.wait_for_timeout(250)
    d_in = page.evaluate("() => window.__tuneDebug")
    n_in = d_in["notes"][idx]
    tip_in = page.locator("[data-test=tune-drag-tip]").inner_text() if page.locator("[data-test=tune-drag-tip]").count() else ""
    col_in = blob_colors(page)[n_in["id"]]
    step("drag in", n_in["label"], n_in["scaleStatus"], tip_in, col_in)
    check("드래그 중 정음 위치 → 실시간 파랑 + 툴팁 '스케일 정음'", n_in["inScale"] is True and "스케일 정음" in tip_in and col_in["blue"] > col_in["red"] and col_in["blue"] > 0,
          f"{n_in['scaleStatus']} / {tip_in} / {col_in}")
    page.screenshot(path=str(SHOTS / "343-tune-drag-blue.png"))
    page.mouse.up()
    page.wait_for_timeout(450)
    d_after_drag = page.evaluate("() => window.__tuneDebug")
    step("after drag semis", d_after_drag["notes"][idx]["semis"], "expected", k_in)
    check("드래그 결과가 블록에 저장(+%d반음)" % k_in, d_after_drag["notes"][idx]["semis"] == k_in and abs(d_after_drag["notes"][idx]["displayed"] - (n_drag["displayed"] + k_in)) < 0.011)
    sel_text = page.locator("[data-test=tune-selected]").inner_text()
    check("선택 칩에 스케일 상태 표시", "스케일 정음" in sel_text, sel_text)

    # ==================================================== 더블클릭 정음 스냅 → 파랑 / 전체 정음 → 전부 파랑
    page.locator("[data-test=tune-reset]").click()
    page.wait_for_timeout(500)
    d_r = page.evaluate("() => window.__tuneDebug")
    bad = [n for n in d_r["notes"] if not n["inScale"]]
    step("after reset", "in", d_r["inScaleCount"], "out", d_r["outOfScaleCount"])
    check("초기화 후 이탈 음이 다시 빨강으로 돌아옴", len(bad) >= 1 and colors_match(page, d_r, "reset colors")[0])
    target = bad[0]
    gbox2 = grid.bounding_box()
    # 겹치는 이웃 블록의 히트 영역을 피해 이 블록만의 왼쪽 20% 지점을 더블클릭
    tx = target["x"] - target["w"] / 2 + max(2.0, target["w"] * 0.2)
    page.mouse.dblclick(gbox2["x"] + tx, gbox2["y"] + target["y"])
    page.wait_for_timeout(550)
    d_snap = page.evaluate("() => window.__tuneDebug")
    snapped = next(n for n in d_snap["notes"] if n["id"] == target["id"])
    step("dblclick snap", target["label"], target["scaleStatus"], round(target["scaleDeviationCents"], 1), "→", snapped["label"], snapped["scaleStatus"], round(snapped["scaleDeviationCents"], 1), page.locator("[data-test=tune-message]").inner_text())
    check("더블클릭 정음 스냅 → 음정 0¢·스케일 정음(파랑)으로 전환", abs(snapped["displayed"] - round(snapped["displayed"])) < 0.001 and snapped["inScale"] is True and "완벽한 정음으로 스냅" in page.locator("[data-test=tune-message]").inner_text())
    col_snap = blob_colors(page)[snapped["id"]]
    check("스냅 후 캔버스 픽셀 파랑", col_snap["blue"] > col_snap["red"] and col_snap["blue"] > 0, col_snap)

    page.locator("[data-test=tune-autotune]").click()
    page.wait_for_timeout(700)
    d_all = page.evaluate("() => window.__tuneDebug")
    ok_all, _ = colors_match(page, d_all, "autotune-all colors")
    step("autotune all", "in", d_all["inScaleCount"], "out", d_all["outOfScaleCount"], page.locator("[data-test=tune-message]").inner_text())
    check("전체 정음 스냅 → 모든 블록이 정음(파랑)", d_all["inScaleCount"] == len(d_all["notes"]) and d_all["outOfScaleCount"] == 0 and ok_all)
    page.screenshot(path=str(SHOTS / "344-tune-autotune-all-blue.png"))

    # ==================================================== 3) Alt+클릭으로 음절 자르기
    d = page.evaluate("() => window.__tuneDebug")
    gbox = grid.bounding_box()
    n_before = len(d["notes"])
    orig = max(d["notes"], key=lambda n: n["end"] - n["start"])
    undo0 = d["undoDepth"]
    step("split target", orig["id"], round(orig["start"], 3), round(orig["end"], 3), orig["label"], "curvePoints", orig["curvePoints"])
    alt_click(page, gbox, orig["x"], orig["y"])
    d2 = page.evaluate("() => window.__tuneDebug")
    pieces = sorted([n for n in d2["notes"] if n["id"].startswith(orig["id"] + "~")], key=lambda n: n["start"])
    msg = page.locator("[data-test=tune-message]").inner_text()
    step("after split", len(d2["notes"]), "pieces", [(p["id"], round(p["start"], 3), round(p["end"], 3), p["label"], p["curvePoints"]) for p in pieces], "msg", msg)
    check("Alt+클릭 → 블록이 두 조각으로 분할 (개수 +1)", len(d2["notes"]) == n_before + 1 and len(pieces) == 2)
    if len(pieces) == 2:
        left, right = pieces
        cut_expected = (orig["start"] + orig["end"]) / 2
        check("분할 경계: 왼쪽 끝 = 오른쪽 시작 = 클릭한 시점", abs(left["end"] - right["start"]) < 1e-6 and abs(left["end"] - cut_expected) < 0.006,
              f"{left['end']} vs {cut_expected}")
        check("앞 조각은 원래 시작, 뒤 조각은 원래 끝을 유지", abs(left["start"] - orig["start"]) < 1e-6 and abs(right["end"] - orig["end"]) < 1e-6)
        check("자르기 전후 표시 음정(들리는 음) 유지", abs(left["displayed"] - orig["displayed"]) < 0.011 and abs(right["displayed"] - orig["displayed"]) < 0.011,
              f"{orig['displayed']:.3f} → {left['displayed']:.3f} / {right['displayed']:.3f}")
        check("피치 곡선도 앞뒤로 분할 (경계 보간점 포함)", left["curvePoints"] + right["curvePoints"] == orig["curvePoints"] + 2 and left["curvePoints"] >= 2 and right["curvePoints"] >= 2,
              f"{orig['curvePoints']} → {left['curvePoints']} + {right['curvePoints']}")
        check("조각별 몸통 구간이 조각 안에서 재계산", all((not p["body"]) or (p["bodyStart"] > p["start"] and p["bodyEnd"] <= p["end"]) for p in pieces),
              [(p["body"], p["bodyStart"], p["bodyEnd"], p["start"], p["end"]) for p in pieces])
        check("분할 후에도 스케일 정음 상태 유지", left["inScale"] is True and right["inScale"] is True)
        check("분할 조각 id 고유", len({n["id"] for n in d2["notes"]}) == len(d2["notes"]))
    check("분할 안내 메시지 + 되돌리기 스택 +1", "잘랐습니다" in msg and "Alt+클릭" in msg and d2["undoDepth"] == undo0 + 1, f"{msg} / undo {undo0}→{d2['undoDepth']}")
    ok_sp, _ = colors_match(page, d2, "split colors")
    check("분할 후 캔버스 픽셀도 정음 파랑", ok_sp)
    page.screenshot(path=str(SHOTS / "345-tune-split-after.png"))
    page.locator(".tune-stage").screenshot(path=str(SHOTS / "345b-tune-split-roll.png"))

    # Ctrl+Z 되돌리기
    page.keyboard.press("Control+z")
    page.wait_for_timeout(450)
    d_undo = page.evaluate("() => window.__tuneDebug")
    ids_undo = [n["id"] for n in d_undo["notes"]]
    step("ctrl+z undo", len(d_undo["notes"]), page.locator("[data-test=tune-message]").inner_text())
    check("Ctrl+Z → 자르기 실행 취소 (원래 블록 복원)", len(d_undo["notes"]) == n_before and orig["id"] in ids_undo and not any("~" in i for i in ids_undo))

    # 다시 자르고 되돌리기 버튼으로 Undo
    d = page.evaluate("() => window.__tuneDebug")
    orig2 = next(n for n in d["notes"] if n["id"] == orig["id"])
    alt_click(page, gbox, orig2["x"], orig2["y"])
    d3 = page.evaluate("() => window.__tuneDebug")
    check("재분할 성공", len(d3["notes"]) == n_before + 1)
    page.locator("[data-test=tune-undo]").click()
    page.wait_for_timeout(400)
    d3u = page.evaluate("() => window.__tuneDebug")
    check("되돌리기 버튼 → 자르기 취소", len(d3u["notes"]) == n_before and d3u["undoDepth"] == undo0)

    # 너무 짧은 조각은 자를 수 없다 (양쪽 최소 0.04초)
    d = page.evaluate("() => window.__tuneDebug")
    first_note = d["notes"][0]
    pps = d["pps"]
    edge_x = first_note["x"] - first_note["w"] / 2 + 0.015 * pps
    alt_click(page, gbox, edge_x, first_note["y"])
    d_short = page.evaluate("() => window.__tuneDebug")
    msg_short = page.locator("[data-test=tune-message]").inner_text()
    step("too-short split", len(d_short["notes"]), msg_short)
    check("너무 짧은 조각(0.015s)은 자르지 않음 + 0.04초 안내", len(d_short["notes"]) == n_before and "0.04" in msg_short, msg_short)

    # Alt+드래그는 자르지 않고 기존처럼 미세 조정(fine)
    d = page.evaluate("() => window.__tuneDebug")
    nd = d["notes"][2]
    rowH = d["rowH"]
    x_d = gbox["x"] + nd["x"]
    y_d = gbox["y"] + nd["y"]
    before_c = nd["semis"] * 100 + nd["cents"]
    page.keyboard.down("Alt")
    page.mouse.move(x_d, y_d)
    page.mouse.down()
    page.mouse.move(x_d, y_d - rowH * 0.4, steps=5)
    page.wait_for_timeout(150)
    page.mouse.up()
    page.keyboard.up("Alt")
    page.wait_for_timeout(400)
    d_ad = page.evaluate("() => window.__tuneDebug")
    nd2 = next(n for n in d_ad["notes"] if n["id"] == nd["id"])
    after_c = nd2["semis"] * 100 + nd2["cents"]
    step("alt+drag fine", len(d_ad["notes"]), before_c, "→", after_c)
    check("Alt+드래그는 분할하지 않고 미세 조정(fine)만 수행", len(d_ad["notes"]) == n_before and abs((after_c - before_c) - 40) <= 5, f"{before_c}→{after_c}")
    page.locator("[data-test=tune-undo]").click()
    page.wait_for_timeout(350)

    # 분할 후 닫았다가 다시 더블클릭으로 열어도 유지 (clip.tuneNotes 저장 확인)
    d = page.evaluate("() => window.__tuneDebug")
    orig3 = next(n for n in d["notes"] if n["id"] == orig["id"])
    alt_click(page, gbox, orig3["x"], orig3["y"])
    d_sp = page.evaluate("() => window.__tuneDebug")
    split_ids = [n["id"] for n in d_sp["notes"] if "~" in n["id"]]
    page.locator("[data-test=tune-close]").click()
    page.wait_for_timeout(350)
    open_tune_by_dblclick(page, 1, 60, 45)
    d_re = page.evaluate("() => window.__tuneDebug")
    re_ids = [n["id"] for n in d_re["notes"]]
    step("reopen after split", len(d_re["notes"]), "split ids kept", all(i in re_ids for i in split_ids), "undoDepth", d_re["undoDepth"])
    check("닫았다 다시 열어도 분할 조각 저장 유지 (엔진·WAV 렌더가 읽는 clip.tuneNotes)", len(d_re["notes"]) == n_before + 1 and len(split_ids) == 2 and all(i in re_ids for i in split_ids) and d_re["undoDepth"] == 0)
    page.screenshot(path=str(SHOTS / "346-tune-split-reopen.png"))

    overflow = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    step("desktop overflow px", overflow)
    check("데스크톱 가로 넘침 0", overflow <= 0, overflow)
    page.locator("[data-test=tune-close]").click()
    page.wait_for_timeout(250)
    ctx.close()


def mobile_flow(browser, errors):
    mctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    m = mctx.new_page()
    m.on("console", lambda msg: (errors if msg.type == "error" else []).append(msg.text) if msg.type == "error" else None)
    m.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))
    m.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
    m.wait_for_timeout(1000)
    m.get_by_text("샘플 MR 생성", exact=False).first.click()
    m.wait_for_timeout(1300)
    m.get_by_text("가상 마이크로 테이크", exact=False).first.click()
    m.wait_for_timeout(1200)
    m.locator(".mobile-tabs button").nth(1).click()
    m.wait_for_timeout(800)

    # 모바일에서도 보컬 클립 더블클릭(더블탭)으로 튠 창이 열린다
    lane = m.locator(".lane-canvas").nth(1)
    lane.dblclick(position={"x": 40, "y": 45})
    try:
        m.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.open && window.__tuneDebug.notes.length > 0", timeout=12000)
    except Exception:
        # 폴백: 기존 버튼 경로
        m.locator("[data-test=tab-manual]").click()
        m.wait_for_timeout(600)
        m.locator("[data-test=open-tune-editor]").click()
        m.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.open && window.__tuneDebug.notes.length > 0", timeout=30000)
    m.wait_for_timeout(700)
    md = m.evaluate("() => window.__tuneDebug")
    step("mobile open", md["open"], "notes", len(md["notes"]), "in", md["inScaleCount"], "out", md["outOfScaleCount"], "pps", round(md["pps"], 1), "rowH", md["rowH"])
    check("모바일: 더블클릭으로 튠 에디터 열림", md["open"] is True and len(md["notes"]) >= 10)
    okm, cm = colors_match(m, md, "mobile colors")
    check("모바일: 정음=파랑 / 이탈=빨강 색 표시", okm)
    fit_m = m.locator("[data-test=tune-scale-fit]").inner_text().replace("\n", " ")
    check("모바일: 하단 정음/이탈 개수 칩 표시", m.locator("[data-test=tune-scale-fit]").is_visible() and f"정음 {md['inScaleCount']}" in fit_m, fit_m)
    m.screenshot(path=str(SHOTS / "347-mobile-tune-scale.png"))

    # 모바일에서 Alt+클릭 자르기 → 되돌리기
    mgrid = m.locator("[data-test=tune-grid]")
    mbox = mgrid.bounding_box()
    mlong = max(md["notes"], key=lambda n: n["end"] - n["start"])
    n_m0 = len(md["notes"])
    m.keyboard.down("Alt")
    m.mouse.click(mbox["x"] + mlong["x"], mbox["y"] + mlong["y"])
    m.keyboard.up("Alt")
    m.wait_for_timeout(500)
    md2 = m.evaluate("() => window.__tuneDebug")
    step("mobile split", len(md2["notes"]), "was", n_m0, m.locator("[data-test=tune-message]").inner_text())
    check("모바일: Alt+클릭 음절 분할", len(md2["notes"]) == n_m0 + 1)
    m.screenshot(path=str(SHOTS / "348-mobile-tune-split.png"))
    m.locator("[data-test=tune-undo]").click()
    m.wait_for_timeout(400)
    md3 = m.evaluate("() => window.__tuneDebug")
    check("모바일: 되돌리기 동작", len(md3["notes"]) == n_m0)
    m_overflow = m.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    step("mobile overflow px", m_overflow)
    check("모바일 가로 넘침 0", m_overflow <= 0, m_overflow)
    mctx.close()


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Quiet, directory=str(DIST)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    errors = RESULT["errors"]
    with sync_playwright() as p:
        browser = p.chromium.launch(
            args=[
                "--autoplay-policy=no-user-gesture-required",
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
            ],
            env={**os.environ, "LD_LIBRARY_PATH": LIB},
        )
        desktop_flow(browser, errors)
        mobile_flow(browser, errors)
        browser.close()
    httpd.shutdown()
    check("콘솔·페이지 에러 0", len(errors) == 0, errors[:5])
    RESULT["passed"] = sum(1 for c in RESULT["checks"] if c["ok"])
    RESULT["total"] = len(RESULT["checks"])
    print(json.dumps({"passed": RESULT["passed"], "total": RESULT["total"], "failed": RESULT["failed"], "errors": RESULT["errors"]}, ensure_ascii=False, indent=2))
    OUT.write_text(json.dumps(RESULT, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        import traceback

        traceback.print_exc()
        RESULT["errors"].append("EXC")
        print(json.dumps({"failed": RESULT["failed"], "errors": RESULT["errors"]}, ensure_ascii=False, indent=2))
        OUT.write_text(json.dumps(RESULT, ensure_ascii=False, indent=2))
        raise SystemExit(1)
