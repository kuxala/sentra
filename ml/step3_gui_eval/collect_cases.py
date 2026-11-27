"""
STEP 3a — Capture MilitarySpend screens and turn them into GUI-grounding cases.

Two splits from DISJOINT routes (the model must never be tested on a screen it trained on):
  eval   18 routes, balanced case caps, ~100 hard cases  -> data/gui_eval/
  train  the other routes + dynamic pages, many targets  -> data/gui_train/

Ground truth is click-based. A "clickable unit" (owner) is the closest link/button/input, else the
highest cursor:pointer ancestor that is not a giant container (e.g. a map marker <g> holding its
circle and label). Clicking anywhere that resolves to the same owner counts as the same click.
  - a snapshot ref is correct if a click at its centre resolves to the target owner
  - a vision click point hits the smallest target box that contains it (see vision_model.py)

Groups (how hard the target is for the accessibility layer):
  named / duplicate_name / unnamed / svg / not_in_tree / negative  (see classify())

Run (app on http://localhost:5173):
  ./.venv-vlm/bin/python -I step3_gui_eval/collect_cases.py --split eval
  ./.venv-vlm/bin/python -I step3_gui_eval/collect_cases.py --split train
"""
from __future__ import annotations

import argparse
import json
import random
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.sync_api import Page, sync_playwright
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

BASE_URL = "http://localhost:5173"
LAB_DIR = Path(__file__).resolve().parent.parent
SEED = 7
INSTRUCTION_WRITER_MODEL = "sonnet"
VIEWPORTS = {"desktop": (1440, 900), "mobile": (390, 844)}

EVAL_ROUTES = [
    "/", "/visualization", "/map", "/military-spending-by-country",
    "/military-spending-per-capita", "/country-profiles", "/top-defense-contractors",
    "/defense-spending-by-state", "/world-military-clock",
    "/research", "/reports", "/scenarios", "/methodology", "/faq", "/glossary", "/data",
]
TRAIN_ROUTES = [
    "/about", "/conflict-costs", "/contact", "/contractors", "/defense-contracts", "/defense-dollar-flow",
    "/disclaimer", "/embed", "/for-journalists", "/how-it-works", "/iran-ceasefire-status",
    "/iran-war-casualties", "/iran-war-timeline",     "/operation-epic-fury", "/procurement", "/site-status", "/sitrep",
    "/sponsors", "/strait-of-hormuz", "/us-iran-war", "/us-iran-war-news", "/us-military-spending-2026",
    "/us-military-spending-per-state", "/war-prediction", "/widget/us-military-spending",
    "/widget/world-military-spending", "/country-profiles/japan", "/country-profiles/germany",
    "/country-profiles/brazil", "/country-profiles/india", "/country-profiles/poland",
    "/country-profiles/south-korea", "/research/germany-defense-spending-2026",
    "/research/military-vs-healthcare-spending", "/research/nato-2-percent-military-spending",
    "/research/fastest-growing-military-budgets-2025", "/data/iran-war-casualties",
    "/data/military-spending-by-country-2026", "/data/us-states-defense",
]

# Excluded: WebGL globes / animated canvas (/global-conflict-map, /global-arms-trade, /military-aircraft-radar,
# /military-satellite-tracker, /iran-war-lives). Headless Chrome renders them on the CPU at ~600% load.


@dataclass
class SplitConfig:
    routes: list[str]
    scroll_steps: list[int]
    group_caps: dict[str, int]
    visual_twin_share: float  # share of named/duplicate cases that also get a screenshot-written instruction
    writer_budget: int  # max model-written instructions
    per_page_cap: int


SPLITS = {
    "eval": SplitConfig(EVAL_ROUTES, [0, 1, 2, 3],
                        {"named": 40, "duplicate_name": 30, "unnamed": 30, "svg": 60, "not_in_tree": 50, "negative": 25},
                        0.5, 400, 999),
    "train": SplitConfig(TRAIN_ROUTES, [0, 1, 2],
                         {"named": 900, "duplicate_name": 400, "unnamed": 300, "svg": 400, "not_in_tree": 300, "negative": 0},
                         0.4, 900, 30),
}

INTERACTIVE_ROLES = {
    "link", "button", "tab", "menuitem", "checkbox", "radio", "combobox", "textbox",
    "searchbox", "switch", "option", "slider", "spinbutton",
}
SNAPSHOT_LINE = re.compile(r'^\s*- \'?([\w-]+)(?: "((?:[^"\\]|\\.)*)")?[^\n]*?\[ref=([a-z0-9]+)\]')

FREEZE_ANIMATIONS_CSS = "*, *::before, *::after { animation-play-state: paused !important; transition: none !important; }"
COOLDOWN_MS = 1500  # pause between pages so the laptop is not pegged

PAGE_ANALYSIS_JS = """
() => {
  const INTERACTIVE = 'a[href],button,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],' +
    '[role=switch],[role=option],input:not([type=hidden]),select,textarea,summary';
  const maxOwnerArea = innerWidth * innerHeight * 0.25;
  const ownerCache = new Map();
  const ownerOf = (el) => {
    if (!el || el.nodeType !== 1) return null;
    if (ownerCache.has(el)) return ownerCache.get(el);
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
    ownerCache.set(el, owner || null);
    return owner || null;
  };

  // 1. candidate clickable units
  const owners = new Set();
  for (const el of document.querySelectorAll('body *')) {
    const owner = ownerOf(el);
    if (owner) owners.add(owner);
  }
  const targets = [];
  const indexOf = new Map();
  for (const owner of owners) {
    const box = owner.getBoundingClientRect();
    if (box.width < 6 || box.height < 6) continue;
    if (box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth) continue;
    const style = getComputedStyle(owner);
    if (style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    if (owner.disabled || owner.getAttribute('aria-disabled') === 'true') continue;
    const cx = Math.min(Math.max(box.left + box.width / 2, 1), innerWidth - 2);
    const cy = Math.min(Math.max(box.top + box.height / 2, 1), innerHeight - 2);
    if (ownerOf(document.elementFromPoint(cx, cy)) !== owner) continue;  // centre occluded or not this unit
    indexOf.set(owner, targets.length);
    let heading = '';
    for (const h of document.querySelectorAll('h1,h2,h3,h4')) {
      if (h.compareDocumentPosition(owner) & Node.DOCUMENT_POSITION_FOLLOWING) heading = h.innerText.trim();
    }
    targets.push({
      tag: owner.tagName.toLowerCase(), in_svg: !!owner.closest('svg'),
      text: (owner.innerText || owner.textContent || owner.getAttribute('aria-label') || owner.getAttribute('title') || '').trim().replace(/\\s+/g, ' ').slice(0, 80),
      box: [box.left, box.top, box.width, box.height].map(Math.round),
      center: [Math.round(cx), Math.round(cy)],
      heading: heading.slice(0, 80), acceptable_refs: [],
    });
  }

  // 2. which target does each snapshot ref hit when clicked at its centre?
  for (const el of document.querySelectorAll('[data-eval-ref]')) {
    const box = el.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) continue;
    const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
    const inView = cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight;
    const hit = inView ? ownerOf(document.elementFromPoint(cx, cy)) : ownerOf(el);
    if (hit && indexOf.has(hit)) targets[indexOf.get(hit)].acceptable_refs.push(el.getAttribute('data-eval-ref'));
  }

  // Vision clicks are graded offline from the target boxes (smallest box containing the point),
  // which avoids a per-pixel hit scan that pegged the CPU.
  return {targets};
}
"""


@dataclass
class SnapshotEntry:
    ref: str
    role: str
    name: str


@dataclass
class EvalCase:
    case_id: str
    page_id: str
    route: str
    viewport: str
    group: str
    instruction_source: str
    instruction: str
    expected: str  # "REF" or "NOT_FOUND"
    target_index: int = -1
    acceptable_refs: list[str] = field(default_factory=list)
    target_box: list[int] = field(default_factory=list)
    target_center: list[int] = field(default_factory=list)
    target_text: str = ""
    image_size: list[int] = field(default_factory=list)


def parse_snapshot(snapshot: str) -> list[SnapshotEntry]:
    entries = []
    for line in snapshot.splitlines():
        match = SNAPSHOT_LINE.match(line)
        if match:
            role, name, ref = match.groups()
            entries.append(SnapshotEntry(ref=ref, role=role, name=(name or "").replace('\\"', '"')))
    return entries


def tag_refs_in_dom(page: Page, entries: list[SnapshotEntry]) -> None:
    page.evaluate("() => document.querySelectorAll('[data-eval-ref]').forEach(e => e.removeAttribute('data-eval-ref'))")
    for entry in entries:
        try:  # evaluate_all cannot resolve aria-ref; a ref that vanished since the snapshot is skipped
            page.locator(f"aria-ref={entry.ref}").evaluate(
                "(element, ref) => element.setAttribute('data-eval-ref', ref)", entry.ref, timeout=150)
        except PlaywrightTimeoutError:
            pass


def classify(target: dict, entries_by_ref: dict[str, SnapshotEntry], name_counts: dict[str, int]) -> tuple[str, str]:
    """Returns (group, accessible_name)."""
    refs = target["acceptable_refs"]
    if not refs:
        return "not_in_tree", ""
    interactive = [entries_by_ref[r] for r in refs if r in entries_by_ref and entries_by_ref[r].role in INTERACTIVE_ROLES]
    named = [e for e in interactive if e.name.strip()] or [entries_by_ref[r] for r in refs if r in entries_by_ref and entries_by_ref[r].name.strip()]
    name = named[0].name.strip() if named else ""
    if target["in_svg"]:
        return "svg", name
    if not name:
        return "unnamed", ""
    if name_counts.get(name.lower(), 0) > 1:
        return "duplicate_name", name
    return "named", name


def capture_pages(page: Page, config: SplitConfig, out_dir: Path) -> list[dict]:
    pages = []
    for viewport_name, (width, height) in VIEWPORTS.items():
        page.set_viewport_size({"width": width, "height": height})
        for route in config.routes:
            page.goto(BASE_URL + route, wait_until="networkidle")
            page.add_style_tag(content=FREEZE_ANIMATIONS_CSS)
            page.wait_for_timeout(1000)  # let charts settle
            page_height = page.evaluate("document.documentElement.scrollHeight")
            for step in config.scroll_steps:
                if step and step * height >= page_height - height // 3:
                    break  # page too short for this scroll position
                page.evaluate(f"window.scrollTo(0, {step * height})")
                page.wait_for_timeout(400)
                page_id = f"{viewport_name}{route.replace('/', '_') or '_home'}_s{step}"
                page_dir = out_dir / "pages" / page_id
                page_dir.mkdir(parents=True, exist_ok=True)
                snapshot = page.aria_snapshot(mode="ai")
                entries = parse_snapshot(snapshot)
                tag_refs_in_dom(page, entries)
                analysis = page.evaluate(PAGE_ANALYSIS_JS)
                page.screenshot(path=page_dir / "screenshot.png")
                (page_dir / "snapshot.txt").write_text(snapshot)
                (page_dir / "targets.json").write_text(json.dumps(analysis["targets"], indent=1))
                pages.append({"page_id": page_id, "route": route, "viewport": viewport_name, "size": [width, height],
                              "snapshot": snapshot, "entries": entries, "targets": analysis["targets"]})
                page.wait_for_timeout(COOLDOWN_MS)
                print(f"{page_id}: {len(entries)} refs, {len(analysis['targets'])} targets", flush=True)
    return pages


def build_cases(pages: list[dict], config: SplitConfig, rng: random.Random) -> list[EvalCase]:
    pools: dict[str, list[EvalCase]] = {group: [] for group in config.group_caps}
    all_named = sorted({(p["route"], e.name) for p in pages for e in p["entries"] if e.role in INTERACTIVE_ROLES and len(e.name) > 3})
    seen_targets: set[tuple] = set()  # the same unit on two scroll positions counts once

    for page in pages:
        entries_by_ref = {e.ref: e for e in page["entries"]}
        name_counts: dict[str, int] = {}
        for entry in page["entries"]:
            if entry.role in INTERACTIVE_ROLES and entry.name:
                name_counts[entry.name.lower()] = name_counts.get(entry.name.lower(), 0) + 1

        page_cases = []
        for index, target in enumerate(page["targets"]):
            group, name = classify(target, entries_by_ref, name_counts)
            dedupe_key = (page["viewport"], page["route"], target["text"], target["tag"], target["box"][2], target["box"][3])
            if dedupe_key in seen_targets:
                continue
            seen_targets.add(dedupe_key)
            instruction = ""
            if group == "named":
                instruction = f'Click "{name}"'
            elif group == "duplicate_name" and target["heading"]:
                instruction = f'Click "{name}" in the "{target["heading"]}" section'
            page_cases.append(EvalCase(
                case_id=f"{page['page_id']}_t{index}", page_id=page["page_id"], route=page["route"],
                viewport=page["viewport"], group=group,
                instruction_source="template" if instruction else "visual", instruction=instruction,
                expected="NOT_FOUND" if group == "not_in_tree" else "REF", target_index=index,
                acceptable_refs=target["acceptable_refs"], target_box=target["box"], target_center=target["center"],
                target_text=target["text"], image_size=page["size"],
            ))
        rng.shuffle(page_cases)
        for case in page_cases[: config.per_page_cap]:
            pools[case.group].append(case)

        if "negative" in pools and config.group_caps["negative"]:
            snapshot_lower = page["snapshot"].lower()
            foreign = [name for route, name in all_named if route != page["route"] and name.lower() not in snapshot_lower]
            for name in rng.sample(foreign, min(2, len(foreign))):
                pools["negative"].append(EvalCase(
                    case_id=f"{page['page_id']}_neg_{len(pools['negative'])}", page_id=page["page_id"],
                    route=page["route"], viewport=page["viewport"], group="negative",
                    instruction_source="template", instruction=f'Click "{name}"', expected="NOT_FOUND",
                    image_size=page["size"],
                ))

    cases: list[EvalCase] = []
    for group, cap in config.group_caps.items():
        rng.shuffle(pools[group])
        cases.extend(pools[group][:cap])
    # Screenshot-written twins for part of the labelled cases: same target, human phrasing.
    labelled = [c for c in cases if c.group in ("named", "duplicate_name") and c.instruction_source == "template"]
    for case in labelled[: int(len(labelled) * config.visual_twin_share)]:
        cases.append(EvalCase(**{**asdict(case), "case_id": case.case_id + "_vis", "instruction_source": "visual", "instruction": ""}))
    return cases


def write_visual_instruction(case: EvalCase, out_dir: Path) -> str:
    """A model that sees only pixels writes the instruction. It never sees the snapshot."""
    page_dir = out_dir / "pages" / case.page_id
    boxed_path = page_dir / f"boxed_{case.case_id}.png"
    image = Image.open(page_dir / "screenshot.png").convert("RGB")
    left, top, width, height = case.target_box
    ImageDraw.Draw(image).rectangle([left - 3, top - 3, left + width + 3, top + height + 3], outline=(255, 0, 0), width=3)
    image.save(boxed_path)
    prompt = (
        f"Read the image {boxed_path.name}. A QA tester wants to click the element outlined in red. "
        "Write ONE short instruction for a colleague who sees the same screen WITHOUT the red outline. "
        "Use the element's visible text if it has any; otherwise describe its look and position. "
        "It must identify exactly that element. Output only the instruction, starting with 'Click'."
    )
    try:
        result = subprocess.run(
            ["claude", "-p", prompt, "--model", INSTRUCTION_WRITER_MODEL, "--tools", "Read", "--allowedTools", "Read",
             "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--output-format", "json"],
            cwd=page_dir, capture_output=True, text=True, timeout=180,
        )
        text = json.loads(result.stdout)["result"].strip().strip('"')
        lines = [line for line in text.splitlines() if line.strip().lower().startswith("click")]
        return lines[0].strip() if lines else ""
    except (subprocess.TimeoutExpired, json.JSONDecodeError, KeyError):
        return ""
    finally:
        boxed_path.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--split", choices=list(SPLITS), required=True)
    parser.add_argument("--workers", type=int, default=6)
    arguments = parser.parse_args()
    config = SPLITS[arguments.split]
    out_dir = LAB_DIR / "data" / ("gui_eval" if arguments.split == "eval" else "gui_train")
    assert not set(EVAL_ROUTES) & set(TRAIN_ROUTES), "train and eval routes must not overlap"

    rng = random.Random(SEED)
    out_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page(device_scale_factor=1, reduced_motion="reduce")
        pages = capture_pages(page, config, out_dir)
        browser.close()

    cases = build_cases(pages, config, rng)
    needs_writer = [c for c in cases if c.instruction_source == "visual"][: config.writer_budget]
    cases = [c for c in cases if c.instruction_source == "template" or c in needs_writer]
    print(f"writing {len(needs_writer)} visual instructions with {INSTRUCTION_WRITER_MODEL} ...", flush=True)
    with ThreadPoolExecutor(max_workers=arguments.workers) as pool:
        for case, instruction in zip(needs_writer, pool.map(lambda c: write_visual_instruction(c, out_dir), needs_writer)):
            case.instruction = instruction
    dropped = [c for c in cases if not c.instruction]
    cases = [c for c in cases if c.instruction]

    with open(out_dir / "cases.jsonl", "w") as file:
        for case in cases:
            file.write(json.dumps(asdict(case)) + "\n")
    counts: dict[tuple[str, str], int] = {}
    for case in cases:
        counts[(case.group, case.instruction_source)] = counts.get((case.group, case.instruction_source), 0) + 1
    for (group, source), count in sorted(counts.items()):
        print(f"{group:16s} {source:9s} {count}")
    print(f"dropped {len(dropped)} cases whose instruction writer failed")
    print(f"total {len(cases)} cases from {len(pages)} pages -> {out_dir / 'cases.jsonl'}")


if __name__ == "__main__":
    main()
