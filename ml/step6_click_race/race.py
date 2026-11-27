"""
STEP 6c — Live click race on the running app: Claude Sonnet (CLI, one browser, cases in order) vs the local
UI-Venus 2B (N browsers pulling from one shared queue). Both sides do the same case list once.

Per case, each side opens the route exactly as drive_one.py does (viewport, networkidle, frozen animations, settle,
scroll) and marks the stored target with drive_one.MARK_TARGET_JS. Then:
  local   screenshot -> locator.locate() -> real mouse click at the point
  sonnet  screenshot (for the audience only) -> live aria_snapshot(mode="ai") -> claude -p (run_eval.py prompt and
          parsing) -> ref -> element box centre -> real mouse click
Both are judged by drive_one.CLICK_LISTENER_JS: HIT = the trusted click resolves to the marked owner element.

Events (packages/contracts RaceEventSchema) go to events.jsonl and to GET /events (SSE) on --port.
The model loads and the browsers open first; the race begins on POST /start.

Run (app on http://localhost:5173, from ml/):
  ./.venv-vlm/bin/python step6_click_race/race.py --cases 6 --local-browsers 2
  curl -X POST http://localhost:5185/start
"""
from __future__ import annotations

import argparse
import asyncio
import io
import json
import os
import signal
import statistics
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal

from PIL import Image
from playwright.async_api import Browser, Page, Playwright, async_playwright
from playwright.async_api import Error as PlaywrightError

from drive_one import CLICK_LISTENER_JS, CLICK_REPORT_WAIT_MS, MARK_TARGET_JS, pick_cases, scroll_step
from locator import LocateResult, Locator, PromptFormat, make_locator
from race_server import EventBus, RaceServer

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step3_gui_eval"))
from collect_cases import BASE_URL, FREEZE_ANIMATIONS_CSS, VIEWPORTS  # noqa: E402
from run_eval import ANSWER_PATTERN, SYSTEM_PROMPT  # noqa: E402
from vision_model import load_targets  # noqa: E402

DATA_DIR = LAB_DIR / "data" / "gui_eval"
RUNS_DIR = LAB_DIR / "runs"
SHOT_JPEG_QUALITY = 70
CLI_TIMEOUT_S = 300  # same as run_eval.run_claude
REF_BOX_TIMEOUT_MS = 1000

SideId = Literal["sonnet", "local"]


@dataclass
class Slot:
    """One browser (its own Chromium process) and the click reports its page sends back."""
    side: SideId
    index: int
    browser: Browser
    page: Page
    click_reports: list[dict] = field(default_factory=list)


@dataclass
class PreparedCase:
    navigation_s: float
    target_found: bool
    target_match: str


@dataclass
class ClaudeAnswer:
    answer: str  # a ref, NOT_FOUND or INVALID
    raw_output: str
    cost_usd: float
    api_ms: int
    model_id: str
    input_tokens: int
    output_tokens: int
    error: str


@dataclass
class StepDetail:
    """Everything measured for one click attempt (events.jsonl only carries the contract fields)."""
    side: SideId
    browser: int
    case_id: str
    group: str
    viewport: str
    at_ms: int
    navigation_s: float
    screenshot_s: float
    snapshot_s: float
    model_s: float
    model_queue_wait_s: float
    click_s: float
    step_s: float
    answer: str
    raw_output: str
    point_px: list[int]
    point_in_viewport: bool
    target_found: bool
    target_match: str
    hit: bool
    click_owner: str
    cost_usd: float
    prompt_tokens: int
    snapshot_chars: int
    cli_api_ms: int
    error: str


@dataclass
class ModelCall:
    result: LocateResult | None
    model_s: float
    queue_wait_s: float
    error: str


class ModelRunner:
    """In-process MLX: one model thread plus a lock, so calls never overlap (the model is also loaded in that thread).
    CLICK_MODEL_URL set: up to `max_concurrent` HTTP calls at once."""

    def __init__(self, model_dir: Path, prompt_format: PromptFormat, max_concurrent: int) -> None:
        self.is_endpoint = bool(os.environ.get("CLICK_MODEL_URL", "").strip())
        self._executor = ThreadPoolExecutor(max_workers=max_concurrent if self.is_endpoint else 1)
        self._lock = nullcontext() if self.is_endpoint else threading.Lock()
        self.locator: Locator = self._executor.submit(make_locator, model_dir, prompt_format).result()

    def _call(self, screenshot_png: bytes, instruction: str, submitted_at: float) -> ModelCall:
        with self._lock:
            started = time.monotonic()
            try:
                result, error = self.locator.locate(screenshot_png, instruction), ""
            except OSError as exception:  # endpoint only: network / HTTP errors count as no answer
                if not self.is_endpoint:
                    raise
                result, error = None, f"{type(exception).__name__}: {exception}"[:200]
            return ModelCall(result, time.monotonic() - started, started - submitted_at, error)

    def warm_up(self, screenshot_png: bytes, instruction: str) -> None:
        self._executor.submit(self._call, screenshot_png, instruction, time.monotonic()).result()

    async def locate(self, screenshot_png: bytes, instruction: str) -> ModelCall:
        return await asyncio.get_running_loop().run_in_executor(
            self._executor, self._call, screenshot_png, instruction, time.monotonic())

    def close(self) -> None:
        self._executor.shutdown(wait=True)


class Race:
    def __init__(self, bus: EventBus, shots_dir: Path, shot_base_url: str, local_usd_per_hour: float, details_path: Path,
                 round_number: int) -> None:
        self.bus = bus
        self.round_number = round_number
        self.shots_dir = shots_dir
        self.shot_base_url = shot_base_url
        self.local_usd_per_hour = local_usd_per_hour
        self.details: list[StepDetail] = []
        self._details_file = open(details_path, "w")
        self._started = 0.0

    def begin(self, cases: int, sides: list[dict]) -> None:
        self._started = time.monotonic()
        self.bus.publish({"type": "race_started", "at": 0, "cases": cases, "sides": sides})

    def at_ms(self) -> int:
        return round((time.monotonic() - self._started) * 1000)

    async def save_shot(self, screenshot_png: bytes, name: str) -> str:
        def encode() -> None:
            Image.open(io.BytesIO(screenshot_png)).convert("RGB").save(
                self.shots_dir / name, "JPEG", quality=SHOT_JPEG_QUALITY, optimize=True)
        name = f"r{self.round_number}-{name}"  # names repeat across rounds and the browser caches /shots
        await asyncio.to_thread(encode)
        return f"{self.shot_base_url}/shots/{name}"

    def emit_step(self, detail: StepDetail, case: dict, model_ms: float, screenshot_url: str) -> None:
        width, height = VIEWPORTS[case["viewport"]]
        detail.at_ms = self.at_ms()
        self.bus.publish({
            "type": "step", "at": detail.at_ms, "side": detail.side, "browser": detail.browser,
            "caseId": case["case_id"], "instruction": case["instruction"],
            "viewport": {"width": width, "height": height},
            "click": {"x": detail.point_px[0], "y": detail.point_px[1]} if detail.point_px else None,
            "hit": detail.hit, "modelMs": round(model_ms, 1), "costUsd": detail.cost_usd, "screenshot": screenshot_url,
        })
        self.details.append(detail)
        self._details_file.write(json.dumps(asdict(detail)) + "\n")
        self._details_file.flush()
        mark = "HIT " if detail.hit else "miss"
        print(f"[{detail.at_ms / 1000:7.2f}s] {detail.side:6s} b{detail.browser} {mark} {case['case_id']:45s} "
              f"step={detail.step_s:.2f}s model={detail.model_s:.2f}s answer={detail.answer[:24]}", flush=True)

    def finish(self) -> int:
        at = self.at_ms()
        self.bus.publish({"type": "race_finished", "at": at})
        self._details_file.close()
        return at


async def open_slot(playwright: Playwright, side: SideId, index: int, headed: bool) -> Slot:
    browser = await playwright.chromium.launch(headless=not headed)
    context = await browser.new_context(device_scale_factor=1, reduced_motion="reduce", viewport={"width": 1440, "height": 900})
    page = await context.new_page()
    slot = Slot(side, index, browser, page)
    await context.expose_binding("raceReport", lambda _source, report: slot.click_reports.append(report))
    context.on("page", lambda new_page: new_page.close())  # links that open a new tab
    page.on("dialog", lambda dialog: dialog.dismiss())
    return slot


async def warm_routes(slot: Slot, cases: list[dict]) -> None:
    """Vite dev compiles modules on first visit (~25 s cold); load every route once before the race."""
    for viewport, route in sorted({(c["viewport"], c["route"]) for c in cases}):
        width, height = VIEWPORTS[viewport]
        await slot.page.set_viewport_size({"width": width, "height": height})
        await slot.page.goto(BASE_URL + route, wait_until="networkidle", timeout=180_000)


async def prepare_case(slot: Slot, case: dict) -> PreparedCase:
    """Same page preparation and target marking as drive_one.run_case."""
    page = slot.page
    width, height = VIEWPORTS[case["viewport"]]
    if page.viewport_size != {"width": width, "height": height}:
        await page.set_viewport_size({"width": width, "height": height})
    started = time.monotonic()
    await page.goto(BASE_URL + case["route"], wait_until="networkidle")
    await page.add_style_tag(content=FREEZE_ANIMATIONS_CSS)
    await page.wait_for_timeout(1000)
    await page.evaluate(f"window.scrollTo(0, {scroll_step(case['page_id']) * height})")
    await page.wait_for_timeout(400)
    navigation_s = time.monotonic() - started
    stored_target = load_targets(DATA_DIR / "pages" / case["page_id"])[case["target_index"]]
    match = await page.evaluate(MARK_TARGET_JS, stored_target)
    await page.evaluate(CLICK_LISTENER_JS)
    slot.click_reports.clear()
    return PreparedCase(round(navigation_s, 3), bool(match["found"]), match["how"])


async def judge_click(slot: Slot, clicked: bool, prepared: PreparedCase) -> tuple[bool, str]:
    if clicked:
        deadline = time.monotonic() + CLICK_REPORT_WAIT_MS / 1000
        while not slot.click_reports and time.monotonic() < deadline:
            await slot.page.wait_for_timeout(50)
    report = slot.click_reports[0] if slot.click_reports else {}
    hit = bool(prepared.target_found and report.get("hit") and report.get("trusted"))
    owner = f"{report.get('owner_tag', '')}:{report.get('owner_text', '')[:40]}" if report else ""
    return hit, owner


def in_viewport(point: list[int], case: dict) -> bool:
    width, height = VIEWPORTS[case["viewport"]]
    return bool(point) and 0 <= point[0] < width and 0 <= point[1] < height


async def local_worker(slot: Slot, queue: asyncio.Queue, model: ModelRunner, race: Race) -> None:
    while True:
        try:
            case = queue.get_nowait()
        except asyncio.QueueEmpty:
            return
        prepared = await prepare_case(slot, case)
        t0 = time.monotonic()
        screenshot = await slot.page.screenshot()
        t1 = time.monotonic()
        call = await model.locate(screenshot, case["instruction"])
        t2 = time.monotonic()
        point = call.result.point if call.result else None
        if point:
            await slot.page.mouse.click(point.x, point.y)
        t3 = time.monotonic()
        hit, owner = await judge_click(slot, point is not None, prepared)
        point_px = [round(point.x), round(point.y)] if point else []
        detail = StepDetail(
            "local", slot.index, case["case_id"], case["group"], case["viewport"], 0, prepared.navigation_s,
            round(t1 - t0, 4), 0.0, round(call.model_s, 4), round(call.queue_wait_s, 4), round(t3 - t2, 4), round(t3 - t0, 4),
            str(point_px) if point_px else "NO_POINT", call.result.raw_output[:200] if call.result else "",
            point_px, in_viewport(point_px, case), prepared.target_found, prepared.target_match, hit, owner,
            round(call.model_s * race.local_usd_per_hour / 3600, 8), call.result.prompt_tokens if call.result else 0,
            0, 0, call.error)
        url = await race.save_shot(screenshot, f"local-b{slot.index}-{case['case_id']}.jpg")
        race.emit_step(detail, case, call.model_s * 1000, url)


async def call_claude(snapshot: str, instruction: str, model: str) -> ClaudeAnswer:
    """run_eval.run_claude with a live snapshot instead of a stored one: same command, prompt and parsing."""
    prompt = f"Accessibility snapshot:\n```\n{snapshot}\n```\n\nInstruction: {instruction}"
    process = await asyncio.create_subprocess_exec(
        "claude", "-p", "--model", model, "--tools", "", "--strict-mcp-config", "--setting-sources", "",
        "--no-session-persistence", "--system-prompt", SYSTEM_PROMPT, "--output-format", "json",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, cwd="/tmp")
    try:
        stdout, _ = await asyncio.wait_for(process.communicate(prompt.encode()), CLI_TIMEOUT_S)
        payload = json.loads(stdout.decode())
    except (asyncio.TimeoutError, json.JSONDecodeError) as exception:
        if process.returncode is None:
            process.kill()
        return ClaudeAnswer("INVALID", "", 0.0, 0, "", 0, 0, type(exception).__name__)
    raw = str(payload.get("result", ""))
    usage = payload.get("usage", {})
    match = ANSWER_PATTERN.match(raw)
    input_tokens = sum(int(usage.get(key, 0)) for key in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
    return ClaudeAnswer(match.group(1) if match else "INVALID", raw[:300], float(payload.get("total_cost_usd", 0.0)),
                        int(payload.get("duration_api_ms", 0)), ",".join(payload.get("modelUsage", {}).keys()),
                        input_tokens, int(usage.get("output_tokens", 0)), raw[:200] if payload.get("is_error") else "")


async def ref_centre(page: Page, ref: str) -> list[int]:
    """Centre of the ref's element in viewport pixels, [] if the ref does not resolve or has no box."""
    try:
        box = await page.locator(f"aria-ref={ref}").bounding_box(timeout=REF_BOX_TIMEOUT_MS)
    except PlaywrightError:
        return []
    return [round(box["x"] + box["width"] / 2), round(box["y"] + box["height"] / 2)] if box else []


async def sonnet_worker(slot: Slot, cases: list[dict], model: str, race: Race) -> None:
    for case in cases:
        prepared = await prepare_case(slot, case)
        screenshot = await slot.page.screenshot()  # what the audience sees; not part of the timed step
        t0 = time.monotonic()
        snapshot = await slot.page.aria_snapshot(mode="ai")
        t1 = time.monotonic()
        answer = await call_claude(snapshot, case["instruction"], model)
        t2 = time.monotonic()
        point_px: list[int] = []
        if answer.answer not in ("NOT_FOUND", "INVALID"):
            point_px = await ref_centre(slot.page, answer.answer)
            if point_px:
                await slot.page.mouse.click(point_px[0], point_px[1])
        t3 = time.monotonic()
        hit, owner = await judge_click(slot, bool(point_px), prepared)
        error = answer.error or ("ref did not resolve to a visible box" if answer.answer not in ("NOT_FOUND", "INVALID") and not point_px else "")
        detail = StepDetail(
            "sonnet", slot.index, case["case_id"], case["group"], case["viewport"], 0, prepared.navigation_s,
            0.0, round(t1 - t0, 4), round(t2 - t1, 4), 0.0, round(t3 - t2, 4), round(t3 - t0, 4),
            answer.answer, answer.raw_output, point_px, in_viewport(point_px, case), prepared.target_found,
            prepared.target_match, hit, owner, answer.cost_usd, answer.input_tokens, len(snapshot), answer.api_ms, error)
        url = await race.save_shot(screenshot, f"sonnet-b{slot.index}-{case['case_id']}.jpg")
        race.emit_step(detail, case, (t2 - t1) * 1000, url)


def median_of(details: list[StepDetail], key: str) -> float:
    values = [getattr(d, key) for d in details]
    return round(statistics.median(values), 3) if values else 0.0


def summarize(race: Race, finished_ms: int, sides: list[dict], locator_name: str, arguments: argparse.Namespace) -> dict:
    per_side = {}
    for side in sides:
        details = [d for d in race.details if d.side == side["side"]]
        per_side[side["side"]] = {
            "browsers": side["browsers"], "clicks": len(details), "hits": sum(d.hit for d in details),
            "finished_at_s": round(max(d.at_ms for d in details) / 1000, 2) if details else None,
            "cost_usd": round(sum(d.cost_usd for d in details), 6),
            "target_not_matched": sum(not d.target_found for d in details),
            "no_click": sum(not d.point_px for d in details),
            "errors": [d.error for d in details if d.error],
            "median_s": {key: median_of(details, key) for key in
                         ("navigation_s", "screenshot_s", "snapshot_s", "model_s", "model_queue_wait_s", "click_s", "step_s")},
            "worst_step_s": round(max(d.step_s for d in details), 3) if details else None,
        }
    return {"cases": arguments.cases, "seed": arguments.seed, "local_locator": locator_name,
            "local_usd_per_hour": arguments.local_usd_per_hour, "race_finished_at_s": round(finished_ms / 1000, 2),
            "sides": per_side}


def round_file(stem: str, number: int, extension: str) -> str:
    """Round 1 keeps the original names (events.jsonl, steps.jsonl, summary.json); later rounds add -<n>."""
    return f"{stem}.{extension}" if number == 1 else f"{stem}-{number}.{extension}"


async def wait_for(flag: threading.Event, stop: asyncio.Event) -> bool:
    while not flag.is_set():
        if stop.is_set():
            return False
        await asyncio.sleep(0.1)
    return True


async def run(arguments: argparse.Namespace) -> None:
    run_dir = RUNS_DIR / arguments.out
    shots_dir = run_dir / "shots"
    if (run_dir / "events.jsonl").exists():
        raise SystemExit(f"{run_dir} already has events.jsonl; pick another --out")
    shots_dir.mkdir(parents=True, exist_ok=True)
    cases = pick_cases(arguments.cases, arguments.seed)
    (run_dir / "cases.json").write_text(json.dumps([c["case_id"] for c in cases], indent=1))

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signal_number in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(signal_number, stop.set)

    bus = EventBus(run_dir / "events.jsonl")
    server = RaceServer(arguments.port, bus, shots_dir)
    server.round_events_path = lambda number: run_dir / round_file("events", number, "jsonl")
    server.start()
    print(f"serving http://localhost:{arguments.port}/events  (out: {run_dir})", flush=True)

    load_started = time.monotonic()
    model = await asyncio.to_thread(ModelRunner, LAB_DIR / arguments.model, arguments.format, arguments.max_concurrent_model)
    warm_case = cases[0]  # untimed warm-up on a stored screenshot, as drive_one.py does
    await asyncio.to_thread(model.warm_up, (DATA_DIR / "pages" / warm_case["page_id"] / "screenshot.png").read_bytes(),
                            warm_case["instruction"])
    print(f"{model.locator.name} ready in {time.monotonic() - load_started:.1f}s", flush=True)

    async with async_playwright() as playwright:
        local_slots = [await open_slot(playwright, "local", index, arguments.headed) for index in range(arguments.local_browsers)]
        sonnet_slots = [] if arguments.no_sonnet else [await open_slot(playwright, "sonnet", 0, arguments.headed)]
        await asyncio.gather(*(warm_routes(slot, cases) for slot in local_slots + sonnet_slots))

        sides = ([] if arguments.no_sonnet else [{"side": "sonnet", "label": arguments.sonnet_label, "browsers": 1}]) + \
                [{"side": "local", "label": arguments.local_label, "browsers": arguments.local_browsers}]
        server.ready = True
        print(f"READY: {len(cases)} cases, sides={[s['side'] for s in sides]}. Start with: "
              f"curl -X POST http://localhost:{arguments.port}/start  (again after it finishes for another round)", flush=True)

        while await wait_for(server.start_requested, stop):
            number = server.rounds
            server.running = True
            server.start_requested.clear()
            race = Race(bus, shots_dir, f"http://localhost:{arguments.port}", arguments.local_usd_per_hour,
                        run_dir / round_file("steps", number, "jsonl"), number)
            print(f"round {number} started", flush=True)
            queue: asyncio.Queue = asyncio.Queue()
            for case in cases:
                queue.put_nowait(case)
            race.begin(len(cases), sides)
            workers = [local_worker(slot, queue, model, race) for slot in local_slots]
            workers += [sonnet_worker(slot, cases, arguments.sonnet_model, race) for slot in sonnet_slots]
            race_task = asyncio.ensure_future(asyncio.gather(*workers))
            stop_task = asyncio.ensure_future(stop.wait())
            await asyncio.wait({race_task, stop_task}, return_when=asyncio.FIRST_COMPLETED)
            stop_task.cancel()
            if not race_task.done():
                race_task.cancel()
                print(f"interrupted before round {number} finished (no race_finished event)", flush=True)
                break
            race_task.result()  # re-raise a worker error instead of reporting a finished race
            finished_ms = race.finish()
            summary = summarize(race, finished_ms, sides, model.locator.name, arguments)
            (run_dir / round_file("summary", number, "json")).write_text(json.dumps(summary, indent=1))
            print(json.dumps(summary, indent=1), flush=True)
            server.running = False
            print(f"round {number} finished; POST /start again for another round, Ctrl-C to stop.", flush=True)
        for slot in local_slots + sonnet_slots:
            await slot.browser.close()

    model.close()
    server.stop()


def main() -> None:
    parser = argparse.ArgumentParser(description="Live click race: Sonnet (CLI) vs local UI-Venus 2B")
    parser.add_argument("--cases", type=int, default=30)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--local-browsers", type=int, default=2)
    parser.add_argument("--port", type=int, default=5185, help="events / shots / start server")
    parser.add_argument("--out", default=time.strftime("click_race_live_%Y%m%d_%H%M%S"), help="output folder under ml/runs/")
    parser.add_argument("--local-usd-per-hour", type=float, default=0.0, help="local step cost = model seconds x rate / 3600")
    parser.add_argument("--no-sonnet", action="store_true", help="skip the Sonnet side (no Claude spend)")
    parser.add_argument("--max-concurrent-model", type=int, default=4, help="concurrent calls with CLICK_MODEL_URL (MLX is always 1)")
    parser.add_argument("--model", default="models/venus2b_ft_mlx", help="MLX model dir (ignored when CLICK_MODEL_URL is set)")
    parser.add_argument("--format", choices=["venus", "qwen"], default="venus")
    parser.add_argument("--sonnet-model", default="sonnet", help="claude --model value")
    parser.add_argument("--sonnet-label", default="Claude Sonnet, via CLI")
    parser.add_argument("--local-label", default="UI-Venus 2B, self-hosted")
    parser.add_argument("--headed", action="store_true")
    arguments = parser.parse_args()
    if arguments.cases < 1 or arguments.local_browsers < 1 or arguments.max_concurrent_model < 1:
        parser.error("--cases, --local-browsers and --max-concurrent-model must be >= 1")
    if Path(arguments.out).is_absolute() or ".." in Path(arguments.out).parts:
        parser.error("--out is a folder name under ml/runs/")
    asyncio.run(run(arguments))


if __name__ == "__main__":
    main()
