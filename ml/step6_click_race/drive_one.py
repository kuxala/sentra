"""
STEP 6a — One real browser, clicking where a local vision model says (click-race spike, no race yet).

For each held-out eval case: open the route in Chromium at the eval viewport, freeze animations, scroll to the
captured position, then the timed step: screenshot -> locator.locate() -> real mouse click at the point.

How a click is judged on the live page (same owner rule as collect_cases.py):
  1. Before the step, the case's stored target (tag, text, box from targets.json) is matched to a live
     "clickable owner" element: same tag and same text, nearest centre; if the stored text is empty or no text
     match exists, same tag with similar size within 40 px. That element gets data-race-target.
  2. A capture-phase click listener resolves the real click event's target to its owner.
     HIT = that owner is the marked element. Unmatched targets count as misses and are reported apart.
Also recorded per case: the stored-screenshot grade of the same point (hit_target_index on the stored boxes),
the model's answer on the stored screenshot (same backend, untimed for the step), and the pixel difference
between the live and the stored screenshot.

Run (app on http://localhost:5173, from ml/):
  ./.venv-vlm/bin/python step6_click_race/drive_one.py --cases 30
GPU endpoint instead of MLX:  CLICK_MODEL_URL=http://<host>:8000/v1 ./.venv-vlm/bin/python step6_click_race/drive_one.py
"""
from __future__ import annotations

import argparse
import io
import json
import os
import random
import resource
import statistics
import subprocess
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw
from playwright.sync_api import sync_playwright

from locator import LocateResult, Locator, PromptFormat, make_locator

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step3_gui_eval"))
from collect_cases import BASE_URL, FREEZE_ANIMATIONS_CSS, VIEWPORTS  # noqa: E402
from vision_model import ClickPoint, hit_target_index, load_targets  # noqa: E402

DATA_DIR = LAB_DIR / "data" / "gui_eval"
STORED_ARM_FILES = {"venus": "venus2b_ft.jsonl", "qwen": "qwen35_ft.jsonl"}  # stored-screenshot results, same model
CLICK_REPORT_WAIT_MS = 1500
PIXEL_DIFF_THRESHOLD = 24  # per-channel difference that counts as "changed"

# Owner rule copied from collect_cases.PAGE_ANALYSIS_JS (it is a single JS string there, not importable piecewise).
OWNER_JS = """
const INTERACTIVE = 'a[href],button,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],' +
  '[role=switch],[role=option],input:not([type=hidden]),select,textarea,summary';
const ownerOf = (el) => {
  if (!el || el.nodeType !== 1) return null;
  const maxOwnerArea = innerWidth * innerHeight * 0.25;
  let owner = el.closest(INTERACTIVE);
  if (!owner && getComputedStyle(el).cursor === 'pointer') {
    owner = el;
    let parent = el.parentElement;
    while (parent && parent !== document.body && getComputedStyle(parent).cursor === 'pointer') {
      const box = parent.getBoundingClientRect();
      if (box.width * box.height > maxOwnerArea) break;
      owner = parent;
      parent = parent.parentElement;
    }
  }
  return owner || null;
};
const textOf = (owner) => (owner.innerText || owner.textContent || owner.getAttribute('aria-label') ||
  owner.getAttribute('title') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
"""

MARK_TARGET_JS = "(stored) => {" + OWNER_JS + """
  document.querySelectorAll('[data-race-target]').forEach(e => e.removeAttribute('data-race-target'));
  const owners = new Set();
  for (const el of document.querySelectorAll('body *')) { const o = ownerOf(el); if (o) owners.add(o); }
  const [sx, sy] = stored.center;
  const candidates = [];
  for (const owner of owners) {
    if (owner.tagName.toLowerCase() !== stored.tag) continue;
    const b = owner.getBoundingClientRect();
    if (b.width < 6 || b.height < 6 || b.bottom <= 0 || b.top >= innerHeight || b.right <= 0 || b.left >= innerWidth) continue;
    const distance = Math.hypot(b.left + b.width / 2 - sx, b.top + b.height / 2 - sy);
    candidates.push({owner, b, distance, textMatch: stored.text !== '' && textOf(owner) === stored.text});
  }
  const byText = candidates.filter(c => c.textMatch).sort((a, b) => a.distance - b.distance);
  const [, , sw, sh] = stored.box;
  const byGeometry = candidates.filter(c => c.distance <= 40 &&
    Math.abs(c.b.width - sw) <= Math.max(4, 0.2 * sw) && Math.abs(c.b.height - sh) <= Math.max(4, 0.2 * sh))
    .sort((a, b) => a.distance - b.distance);
  const pick = byText[0] || byGeometry[0];
  if (!pick) return {found: false, how: 'none', text_matches: 0, distance: -1, box: []};
  pick.owner.setAttribute('data-race-target', '1');
  return {found: true, how: byText[0] ? 'text' : 'geometry', text_matches: byText.length,
          distance: Math.round(pick.distance), box: [pick.b.left, pick.b.top, pick.b.width, pick.b.height].map(Math.round)};
}"""

CLICK_LISTENER_JS = "() => {" + OWNER_JS + """
  window.addEventListener('click', (event) => {
    const owner = ownerOf(event.target);
    const intended = document.querySelector('[data-race-target]');
    window.raceReport({hit: !!owner && owner === intended, trusted: event.isTrusted,
                       owner_tag: owner ? owner.tagName.toLowerCase() : '', owner_text: owner ? textOf(owner) : '',
                       target_tag: event.target.tagName ? event.target.tagName.toLowerCase() : ''});
  }, {capture: true, once: true});
}"""


@dataclass
class StepTiming:
    screenshot_s: float
    model_s: float
    click_s: float
    total_s: float


@dataclass
class CaseResult:
    case_id: str
    route: str
    viewport: str
    group: str
    instruction_source: str
    instruction: str
    locator: str
    navigation_s: float
    timing: StepTiming
    raw_output: str
    prompt_tokens: int
    point_px: list[int]
    target_found: bool
    target_match: str
    target_shift_px: int
    live_hit: int
    click_owner: str
    stored_grade_of_live_point: int
    stored_model_correct: int
    stored_model_point_px: list[int]
    stored_model_s: float
    pod_stored_correct: int
    pixels_changed_share: float


def pick_cases(count: int, seed: int) -> list[dict]:
    cases = [json.loads(line) for line in open(DATA_DIR / "cases.jsonl")]
    cases = [c for c in cases if c["group"] != "negative"]  # same population as the 164-target eval
    return sorted(random.Random(seed).sample(cases, count), key=lambda c: c["case_id"])


def scroll_step(page_id: str) -> int:
    return int(page_id.rsplit("_s", 1)[1])


def changed_share(live_png: bytes, stored_path: Path) -> float:
    live = Image.open(io.BytesIO(live_png)).convert("RGB")
    stored = Image.open(stored_path).convert("RGB")
    if live.size != stored.size:
        return 1.0
    difference = ImageChops.difference(live, stored).convert("L").point(lambda v: 255 if v > PIXEL_DIFF_THRESHOLD else 0)
    return round(sum(difference.histogram()[255:]) / (live.size[0] * live.size[1]), 4)


def browser_rss_mb() -> float:
    """RSS of every process descended from this Python process (Chromium and its helpers)."""
    rows = subprocess.run(["ps", "-axo", "pid=,ppid=,rss="], capture_output=True, text=True).stdout.split("\n")
    children: dict[int, list[tuple[int, int]]] = {}
    for row in rows:
        parts = row.split()
        if len(parts) == 3:
            children.setdefault(int(parts[1]), []).append((int(parts[0]), int(parts[2])))
    total_kb, stack = 0, [os.getpid()]
    while stack:
        for pid, rss_kb in children.get(stack.pop(), []):
            total_kb += rss_kb
            stack.append(pid)
    return round(total_kb / 1024, 1)


def save_evidence(png: bytes, point: list[int], path: Path) -> None:
    image = Image.open(io.BytesIO(png)).convert("RGB")
    if point:
        x, y = point
        ImageDraw.Draw(image).ellipse([x - 8, y - 8, x + 8, y + 8], outline=(255, 0, 0), width=3)
    image.save(path)


def summarize(values: list[float]) -> dict[str, float]:
    return {"median": round(statistics.median(values), 3), "worst": round(max(values), 3), "n": len(values)}


def run_case(page, locator: Locator, case: dict, click_reports: list[dict], shots_dir: Path, pod_correct: dict[str, int]) -> CaseResult:
    width, height = VIEWPORTS[case["viewport"]]
    if page.viewport_size != {"width": width, "height": height}:
        page.set_viewport_size({"width": width, "height": height})
    started = time.monotonic()
    page.goto(BASE_URL + case["route"], wait_until="networkidle")
    page.add_style_tag(content=FREEZE_ANIMATIONS_CSS)
    page.wait_for_timeout(1000)  # same settle times as collect_cases.capture_pages
    page.evaluate(f"window.scrollTo(0, {scroll_step(case['page_id']) * height})")
    page.wait_for_timeout(400)
    navigation_s = time.monotonic() - started

    page_dir = DATA_DIR / "pages" / case["page_id"]
    stored_targets = load_targets(page_dir)
    stored_target = stored_targets[case["target_index"]]
    match = page.evaluate(MARK_TARGET_JS, stored_target)
    page.evaluate(CLICK_LISTENER_JS)
    click_reports.clear()

    # ---- the timed step ----
    t0 = time.monotonic()
    screenshot = page.screenshot()
    t1 = time.monotonic()
    located: LocateResult = locator.locate(screenshot, case["instruction"])
    t2 = time.monotonic()
    if located.point:
        page.mouse.click(located.point.x, located.point.y)
    t3 = time.monotonic()
    # ------------------------

    if located.point:
        deadline = time.monotonic() + CLICK_REPORT_WAIT_MS / 1000
        while not click_reports and time.monotonic() < deadline:
            page.wait_for_timeout(50)
    report = click_reports[0] if click_reports else {}
    point_px = [round(located.point.x), round(located.point.y)] if located.point else []
    stored_hit = hit_target_index(stored_targets, ClickPoint(*point_px)) if point_px else -1

    stored_png = (page_dir / "screenshot.png").read_bytes()
    s0 = time.monotonic()
    stored_located = locator.locate(stored_png, case["instruction"])
    stored_model_s = time.monotonic() - s0
    stored_point = [round(stored_located.point.x), round(stored_located.point.y)] if stored_located.point else []
    stored_model_hit = hit_target_index(stored_targets, ClickPoint(*stored_point)) if stored_point else -1

    save_evidence(screenshot, point_px, shots_dir / f"{case['case_id']}.png")
    return CaseResult(
        case["case_id"], case["route"], case["viewport"], case["group"], case["instruction_source"], case["instruction"],
        locator.name, round(navigation_s, 3),
        StepTiming(round(t1 - t0, 4), round(t2 - t1, 4), round(t3 - t2, 4), round(t3 - t0, 4)),
        located.raw_output[:200], located.prompt_tokens, point_px,
        match["found"], match["how"], match["distance"],
        int(bool(match["found"] and report.get("hit") and report.get("trusted"))),
        f"{report.get('owner_tag', '')}:{report.get('owner_text', '')[:40]}" if report else "",
        int(stored_hit == case["target_index"]),
        int(stored_model_hit == case["target_index"]), stored_point, round(stored_model_s, 3),
        pod_correct.get(case["case_id"], -1), changed_share(screenshot, page_dir / "screenshot.png"),
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="models/venus2b_ft_mlx", help="MLX model dir (ignored when CLICK_MODEL_URL is set)")
    parser.add_argument("--format", choices=["venus", "qwen"], default="venus")
    parser.add_argument("--cases", type=int, default=30)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--cooldown", type=float, default=8.0, help="seconds between cases (keeps the Mac cool)")
    parser.add_argument("--run-dir", default="runs/click_race_v1")
    parser.add_argument("--headed", action="store_true")
    arguments = parser.parse_args()
    prompt_format: PromptFormat = arguments.format

    run_dir = LAB_DIR / arguments.run_dir
    shots_dir = run_dir / "shots"
    shots_dir.mkdir(parents=True, exist_ok=True)
    cases = pick_cases(arguments.cases, arguments.seed)
    stored_file = LAB_DIR / "runs" / "gui_eval_v2" / STORED_ARM_FILES[prompt_format]
    pod_correct = {r["case_id"]: r["correct"] for r in map(json.loads, open(stored_file))}

    load_started = time.monotonic()
    locator = make_locator(LAB_DIR / arguments.model, prompt_format)
    load_s = time.monotonic() - load_started
    warm_case = cases[0]  # warm-up so the first case does not carry compile/cache cost
    locator.locate((DATA_DIR / "pages" / warm_case["page_id"] / "screenshot.png").read_bytes(), warm_case["instruction"])
    print(f"{locator.name} loaded in {load_s:.1f}s, {len(cases)} cases", flush=True)

    results: list[CaseResult] = []
    peak_browser_mb = 0.0
    click_reports: list[dict] = []
    with sync_playwright() as playwright, open(run_dir / "cases.jsonl", "w") as out:
        browser = playwright.chromium.launch(headless=not arguments.headed)
        context = browser.new_context(device_scale_factor=1, reduced_motion="reduce", viewport={"width": 1440, "height": 900})
        context.expose_binding("raceReport", lambda _source, report: click_reports.append(report))
        page = context.new_page()
        context.on("page", lambda new_page: new_page.close())  # links that open a new tab
        page.on("dialog", lambda dialog: dialog.dismiss())
        for route in sorted({c["route"] for c in cases}):  # Vite dev compiles modules on first visit (~25 s cold)
            page.goto(BASE_URL + route, wait_until="networkidle", timeout=180_000)
        for number, case in enumerate(cases, 1):
            result = run_case(page, locator, case, click_reports, shots_dir, pod_correct)
            results.append(result)
            out.write(json.dumps(asdict(result)) + "\n")
            out.flush()
            peak_browser_mb = max(peak_browser_mb, browser_rss_mb())
            print(f"{number:2d}/{len(cases)} {case['case_id']:45s} live={result.live_hit} stored_mlx={result.stored_model_correct} "
                  f"pod={result.pod_stored_correct} step={result.timing.total_s:.2f}s model={result.timing.model_s:.2f}s "
                  f"match={result.target_match}", flush=True)
            if arguments.cooldown:
                time.sleep(arguments.cooldown)
        browser.close()

    peak_metal_gb = None
    if not os.environ.get("CLICK_MODEL_URL"):
        import mlx.core as mx
        peak_metal_gb = round(mx.get_peak_memory() / 1e9, 2)
    summary = {
        "locator": locator.name, "format": prompt_format, "cases": len(results), "seed": arguments.seed,
        "cooldown_s": arguments.cooldown, "model_load_s": round(load_s, 1),
        "live_hits": sum(r.live_hit for r in results),
        "stored_grade_of_live_points": sum(r.stored_grade_of_live_point for r in results),
        "stored_screenshot_same_backend_hits": sum(r.stored_model_correct for r in results),
        "stored_screenshot_pod_hits": sum(r.pod_stored_correct for r in results if r.pod_stored_correct >= 0),
        "target_not_matched": sum(not r.target_found for r in results),
        "invalid_outputs": sum(not r.point_px for r in results),
        "timing_all": {key: summarize([getattr(r.timing, key) for r in results]) for key in ("screenshot_s", "model_s", "click_s", "total_s")},
        "timing_by_viewport": {
            viewport: {key: summarize([getattr(r.timing, key) for r in results if r.viewport == viewport])
                       for key in ("screenshot_s", "model_s", "click_s", "total_s")}
            for viewport in sorted({r.viewport for r in results})},
        "navigation_s": summarize([r.navigation_s for r in results]),
        "peak_python_rss_gb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e9, 2),  # bytes on macOS
        "peak_mlx_metal_gb": peak_metal_gb,
        "peak_browser_rss_mb": peak_browser_mb,
    }
    (run_dir / "summary.json").write_text(json.dumps(summary, indent=1))
    for name, key in (("live", "live_hit"), ("stored_mlx", "stored_model_correct"), ("pod", "pod_stored_correct")):
        (run_dir / f"{name}_scores.txt").write_text("\n".join(str(getattr(r, key)) for r in results) + "\n")
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
