"""배포된 GitHub Pages 사이트(https://mspetter0.github.io/music-studio/) 실접속 검증 —
튠 편의기능 3종(클립 더블클릭 열기 · 스케일 정합 파랑/빨강 색 구분 · Alt+클릭 음절 자르기 + Undo).

결과: test/last-tune-pages.json, 스크린샷: screenshots/350~352-tune-live-*.png
"""
import json
import os
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHOTS = ROOT / "screenshots"
OUT = ROOT / "test" / "last-tune-pages.json"
URL = "https://mspetter0.github.io/music-studio/"
LIB = "/workspace/tools/syslibs/root/usr/lib/x86_64-linux-gnu"

RESULT = {"url": URL, "checks": [], "steps": [], "errors": [], "failed": []}


def step(*e):
    RESULT["steps"].append(list(e))


def check(name, ok, detail=""):
    RESULT["checks"].append({"name": name, "ok": bool(ok), "detail": str(detail)})
    if not ok:
        RESULT["failed"].append(f"{name}: {detail}")


SAMPLE_JS = """() => {
  const d = window.__tuneDebug;
  if (!d || !d.notes || !d.notes.length) return {};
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


def colors_match(page):
    d = page.evaluate("() => window.__tuneDebug")
    colors = page.evaluate(SAMPLE_JS)
    bad = []
    for n in d["notes"]:
        c = colors.get(n["id"], {"blue": 0, "red": 0})
        ok = (c["blue"] > c["red"] and c["blue"] > 0) if n["inScale"] else (c["red"] > c["blue"] and c["red"] > 0)
        if not ok:
            bad.append((n["id"], n["scaleStatus"], c))
    return len(bad) == 0, d, bad[:3]


def main():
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
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append("PAGEERROR: " + str(e)))
        resp = page.goto(f"{URL}?v={int(time.time())}", wait_until="networkidle")
        status = resp.status if resp else 0
        step("http status", status)
        check("라이브 사이트 HTTP 200", status == 200, status)
        scripts = page.evaluate("() => performance.getEntriesByType('resource').map(r => r.name).filter(n => n.includes('/assets/'))")
        step("loaded assets", scripts)
        check("새 번들 로드 (index-*.js·*.css)", any(x.endswith(".js") and "index-" in x for x in scripts) and any(x.endswith(".css") for x in scripts), scripts[:4])
        page.wait_for_timeout(900)
        page.get_by_text("샘플 MR 생성", exact=False).first.click()
        page.wait_for_timeout(1500)
        page.get_by_text("가상 마이크로 테이크", exact=False).first.click()
        page.wait_for_timeout(1200)

        # 1) 보컬 클립 더블클릭 → 튠 에디터
        lane = page.locator(".lane-canvas").nth(1)
        lane.dblclick(position={"x": 60, "y": 45})
        page.wait_for_function("() => window.__tuneDebug && window.__tuneDebug.open && window.__tuneDebug.notes.length > 0", timeout=30000)
        page.wait_for_timeout(700)
        d = page.evaluate("() => window.__tuneDebug")
        hint = page.locator("[data-test=tune-hint]").inner_text()
        step("live open", d["open"], len(d["notes"]), d["keyRoot"], d["scale"], "in", d["inScaleCount"], "out", d["outOfScaleCount"])
        step("hint", hint)
        check("라이브: 보컬 클립 더블클릭 → 튠 에디터 열림", d["open"] is True and len(d["notes"]) == 15)
        check("라이브: 툴바 안내에 Alt+클릭 자르기 · 파랑/빨강 안내", "Alt+클릭 자르기" in hint and "파랑=스케일 정음" in hint and "빨강=이탈" in hint, hint)
        ok0, d0, bad0 = colors_match(page)
        step("live colors", ok0, "in", d0["inScaleCount"], "out", d0["outOfScaleCount"], bad0)
        check("라이브: 정음=파랑 / 이탈=빨강 캔버스 표시", ok0 and d0["inScaleCount"] == 14 and d0["outOfScaleCount"] == 1)
        page.screenshot(path=str(SHOTS / "350-tune-live-open.png"))

        # 2) 키 변경 → 빨강 / 복귀 → 파랑
        page.locator("[data-test=tune-key]").select_option("F#")
        page.locator("[data-test=tune-scale]").select_option("major")
        page.wait_for_timeout(450)
        ok_red, d_red, bad_red = colors_match(page)
        step("live F# major", "in", d_red["inScaleCount"], "out", d_red["outOfScaleCount"], bad_red)
        check("라이브: F# 장조 변경 → 전부 이탈 빨강", d_red["inScaleCount"] == 0 and ok_red)
        page.locator("[data-test=tune-key]").select_option(d0["keyRoot"])
        page.locator("[data-test=tune-scale]").select_option(d0["scale"])
        page.wait_for_timeout(450)
        ok_back, d_back, _ = colors_match(page)
        check("라이브: 원래 키 복귀 → 파랑 복원", ok_back and d_back["inScaleCount"] == 14)

        # 3) 전체 정음 스냅 → 전부 파랑
        page.locator("[data-test=tune-autotune]").click()
        page.wait_for_timeout(600)
        ok_all, d_all, bad_all = colors_match(page)
        step("live autotune all", "in", d_all["inScaleCount"], "out", d_all["outOfScaleCount"], bad_all)
        check("라이브: 전체 정음 스냅 → 전부 정음 파랑", d_all["inScaleCount"] == 15 and ok_all)
        page.screenshot(path=str(SHOTS / "351-tune-live-all-blue.png"))

        # 4) Alt+클릭 자르기 → Undo
        gbox = page.locator("[data-test=tune-grid]").bounding_box()
        orig = max(d_all["notes"], key=lambda n: n["end"] - n["start"])
        n0 = len(d_all["notes"])
        page.keyboard.down("Alt")
        page.mouse.click(gbox["x"] + orig["x"], gbox["y"] + orig["y"])
        page.keyboard.up("Alt")
        page.wait_for_timeout(500)
        d_sp = page.evaluate("() => window.__tuneDebug")
        pieces = [n for n in d_sp["notes"] if n["id"].startswith(orig["id"] + "~")]
        msg = page.locator("[data-test=tune-message]").inner_text()
        step("live split", len(d_sp["notes"]), [(p["id"], round(p["start"], 3), round(p["end"], 3)) for p in pieces], msg)
        check("라이브: Alt+클릭 → 음절 두 조각으로 분할", len(d_sp["notes"]) == n0 + 1 and len(pieces) == 2 and "잘랐습니다" in msg)
        page.screenshot(path=str(SHOTS / "352-tune-live-split.png"))
        page.keyboard.press("Control+z")
        page.wait_for_timeout(450)
        d_un = page.evaluate("() => window.__tuneDebug")
        check("라이브: Ctrl+Z → 분할 취소", len(d_un["notes"]) == n0)

        overflow = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check("라이브: 데스크톱 가로 넘침 0", overflow <= 0, overflow)
        ctx.close()
        browser.close()
    check("라이브: 콘솔·페이지 에러 0", len(errors) == 0, errors[:5])
    RESULT["passed"] = sum(1 for c in RESULT["checks"] if c["ok"])
    RESULT["total"] = len(RESULT["checks"])
    print(json.dumps({"passed": RESULT["passed"], "total": RESULT["total"], "failed": RESULT["failed"], "errors": RESULT["errors"]}, ensure_ascii=False, indent=2))
    OUT.write_text(json.dumps(RESULT, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
