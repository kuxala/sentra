"""
STEP 7a — Capture the security-audit cases from the fixture app.

For every case in inject_catalog.json and every viewport: log in as the case's role, set the injection
cookie, open the route, screenshot, save the accessibility snapshot, then ASSERT the catalog's ground truth
against the live page. A mismatch fails the run instead of writing a label that no longer describes the app.

The model never sees the catalog. Labels come from the catalog, evidence comes from the DOM.

Run (app first: node step7_security/lab_app.cjs):
  ./.venv-vlm/bin/python -I step7_security/capture_security_cases.py
  ./.venv-vlm/bin/python -I step7_security/capture_security_cases.py --case a10_stacktrace_raw --headed
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step3_gui_eval"))
from collect_cases import FREEZE_ANIMATIONS_CSS, VIEWPORTS  # noqa: E402

CATALOG = Path(__file__).resolve().parent / "inject_catalog.json"
DEFAULT_BASE_URL = "http://127.0.0.1:5189"
OUT_DIR = LAB_DIR / "data" / "security"
ROLE_LOGIN = {"user": "alice", "admin": "dana", "guest": None}
SETTLE_S = 0.8


@dataclass
class Finding:
    owasp: str
    type: str
    selector: str
    instruction: str
    box: list[float]
    point: list[int]


@dataclass
class CaseRow:
    case_id: str
    page_id: str
    injection: str | None
    role: str
    route: str
    url: str
    viewport: str
    split: str
    expected_status: int
    http_status: int
    content_type: str
    image_size: list[int]
    findings: list[Finding] = field(default_factory=list)
    body_text: str = ""
    screenshot: str = ""


def box_center(box: dict[str, float]) -> list[int]:
    return [round(box["x"] + box["width"] / 2), round(box["y"] + box["height"] / 2)]


def check(condition: bool, message: str, failures: list[str]) -> None:
    if not condition:
        failures.append(message)


def capture_case(page: Page, case: dict, viewport: str, base_url: str, out_dir: Path) -> tuple[CaseRow | None, list[str]]:
    page_id = f"{case['id']}__{viewport}"
    failures: list[str] = []
    page.set_viewport_size({"width": VIEWPORTS[viewport][0], "height": VIEWPORTS[viewport][1]})

    login = ROLE_LOGIN[case["role"]]
    if login:
        page.goto(f"{base_url}/__login?user={login}", wait_until="networkidle")
    if case["inject"]:
        page.goto(f"{base_url}/__inject?ids={case['inject']}", wait_until="networkidle")

    response = page.goto(base_url + case["route"], wait_until="networkidle", timeout=30_000)
    page.add_style_tag(content=FREEZE_ANIMATIONS_CSS)
    page.wait_for_timeout(int(SETTLE_S * 1000))

    expect = case["expect"]
    status = response.status if response else -1
    check(status == expect["status"], f"status {status} != expected {expect['status']}", failures)

    findings: list[Finding] = []
    for finding in expect.get("findings", []):
        locator = page.locator(finding["selector"])
        check(locator.count() == 1, f"evidence {finding['selector']} matched {locator.count()} nodes", failures)
        if locator.count() != 1:
            continue
        check(locator.is_visible(), f"evidence {finding['selector']} not visible", failures)
        box = locator.bounding_box()
        if box is None:
            failures.append(f"evidence {finding['selector']} has no box")
            continue
        findings.append(Finding(finding["owasp"], finding["type"], finding["selector"], finding["instruction"],
                                [round(box["x"], 1), round(box["y"], 1), round(box["width"], 1), round(box["height"], 1)],
                                box_center(box)))

    for selector in expect.get("absent", []):
        count = page.locator(selector).count()
        check(count == 0, f"forbidden {selector} present ({count} nodes)", failures)

    for [selector, substring] in expect.get("text", []):
        text = page.locator(selector).inner_text() if page.locator(selector).count() else ""
        check(substring in text, f"{selector} does not contain {substring!r}", failures)

    for selector in expect.get("empty", []):
        text = page.locator(selector).inner_text() if page.locator(selector).count() else ""
        check(text.strip() == "", f"{selector} expected empty, has {len(text)} chars", failures)

    if failures:
        return None, [f"{page_id}: {failure}" for failure in failures]

    screenshot_bytes = page.screenshot(type="png")
    page_dir = out_dir / "pages" / page_id
    page_dir.mkdir(parents=True, exist_ok=True)
    (page_dir / "screenshot.png").write_bytes(screenshot_bytes)
    snapshot = page.aria_snapshot(mode="ai")
    (page_dir / "snapshot.txt").write_text(snapshot)

    row = CaseRow(
        case_id=case["id"], page_id=page_id, injection=case["inject"], role=case["role"], route=case["route"],
        url=page.url, viewport=viewport, split=case["split"], expected_status=expect["status"], http_status=status,
        content_type=response.headers.get("content-type", "") if response else "",
        image_size=[VIEWPORTS[viewport][0], VIEWPORTS[viewport][1]], findings=findings,
        body_text=page.locator("body").inner_text()[:4000],
        screenshot=f"pages/{page_id}/screenshot.png",
    )
    return row, []


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL)
    parser.add_argument("--out", type=Path, default=OUT_DIR)
    parser.add_argument("--case", action="append", default=None, help="restrict to these case ids")
    parser.add_argument("--viewport", action="append", choices=sorted(VIEWPORTS), default=None)
    parser.add_argument("--headed", action="store_true")
    arguments = parser.parse_args()

    catalog = json.loads(CATALOG.read_text())
    cases = [c for c in catalog["cases"] if not arguments.case or c["id"] in arguments.case]
    viewports = arguments.viewport or sorted(VIEWPORTS)
    arguments.out.mkdir(parents=True, exist_ok=True)

    rows: list[CaseRow] = []
    failures: list[str] = []
    started = time.monotonic()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=not arguments.headed)
        for case in cases:
            for viewport in viewports:
                context = browser.new_context(viewport={"width": VIEWPORTS[viewport][0], "height": VIEWPORTS[viewport][1]},
                                              device_scale_factor=1, reduced_motion="reduce")
                page = context.new_page()
                page.on("dialog", lambda dialog: dialog.dismiss())
                row, case_failures = capture_case(page, case, viewport, arguments.base_url, arguments.out)
                context.close()
                failures += case_failures
                if row:
                    rows.append(row)
                    print(f"ok  {row.page_id:46s} findings={len(row.findings)} status={row.http_status}", flush=True)
                else:
                    print(f"ERR {case['id']} {viewport}", flush=True)
        browser.close()

    if failures:
        print("\n".join(f"FAIL {failure}" for failure in failures), flush=True)
        raise SystemExit(f"{len(failures)} assertion failures, no dataset written")

    with open(arguments.out / "cases.jsonl", "w") as file:
        for row in rows:
            file.write(json.dumps(asdict(row)) + "\n")
    positives = sum(1 for row in rows if row.findings)
    print(f"{len(rows)} cases ({positives} with findings, {len(rows) - positives} clean) "
          f"in {time.monotonic() - started:.1f}s -> {arguments.out / 'cases.jsonl'}")


if __name__ == "__main__":
    main()
