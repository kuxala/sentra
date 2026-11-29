"""
STEP 7 (P1-B) — Grade local llama-server GGUF results with the published hit rule.

Reads ml/models/local-gguf/results/<arm>.jsonl written by run_local_eval.py (P1-A):
  one object per line: {case_id, arm, raw_output, point, px, wall_ms, cold}
Grading re-parses raw_output itself (first [x,y] only, model output is untrusted text;
never eval/exec). The contract's `point`/`px` fields are not trusted for grading.

Hit rule — identical to step4_gui_venus/grade_pod_results.py (the published 67.1% run):
  * first [x,y] in raw_output, both coords >= 0, on the 0-1000 scale -> CSS px via
    the case's image_size; [-1,-1], negatives or no match -> no point -> miss.
  * non-negative case: correct iff vision_model.hit_target_index(targets, point)
    equals the case's target_index (smallest containing box wins).
  * negative case (expected NOT_FOUND, target_index -1): correct iff the model
    refused (no valid point). A stray point that hits nothing is NOT a refusal.

Primary table: the 164 non-negative cases (named, svg, duplicate_name, unnamed);
negative cases get their own row over the 25 negatives. Baseline rows are published
constants (README.md §1 and the venus2b_zs graded run), not re-measured here.

Latency columns come from results/run-meta.json (P1-A contract):
  {"llama_build": str, "machine": str,
   "arms": [{"arm": str, "files": [...], "cold_ms": num, "warm_median_ms": num,
             "warm_p95_ms": num, "peak_rss_mb": num, "cases": num}, ...]}
Extra keys are tolerated. A legacy object-keyed `arms` is also accepted. If the
meta has no "platform" key, the platform is derived from this host (the eval runs
locally) when meta["machine"] matches the host OS; otherwise the gate fails closed.

Provenance (Decision 4): q4_k_m vs own_q4_k_m predicted points agree when both are
null (both refused) or both non-null with |dx| <= 20 and |dy| <= 20 on the 0-1000
scale. Third-party files accepted only at >= 95% agreement over paired cases.

Go/no-go (p1.md): healing on by default only if warm median <= 5 s on darwin-arm64
AND named-label accuracy no more than 5 points below the untuned-2B baseline.
Baseline = 61/68 (89.7%, README §1 rounds to 90%; index.md Decision 2 says 90%).
NOTE: p1.md's "untuned-2B 87% row" misquotes the 8B row (README §1: 8B = 87%,
2B = 90%); this script uses the verified 2B counts. Flagged to the coordinator.

Run:
  python3 ml/step7_local_gguf/grade.py [--results DIR] [--eval-dir DIR]
Defaults read the git-ignored data/results from the main checkout by absolute path
(p1.md: they exist only there, not in worktrees).
"""
from __future__ import annotations

import argparse
import json
import platform as host_platform
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step3_gui_eval"))
from vision_model import ClickPoint, hit_target_index, load_targets  # noqa: E402

MAIN_CHECKOUT = Path("/Users/user/dev/personal/sentra")
POINT = re.compile(r"\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]")

ARM_ORDER = ["q4_k_m", "q8_0", "own_q4_k_m"]
GROUPS = ["named", "svg", "duplicate_name", "unnamed"]

# Published constants (README.md §1; venus2b_zs graded run). Not re-measured.
BASELINE_VENUS2B_ZS = {"overall": (110, 164), "named": (61, 68), "svg": (14, 60),
                       "duplicate_name": (29, 30), "unnamed": (6, 6)}
BASELINE_SONNET_OVERALL = (144, 189)  # all 189 cases incl. negatives (published)
SONNET_NAMED_PCT = 90.0  # README §1, rounded
SONNET_SVG_PCT = 50.0    # README §1 "charts/maps", rounded

NAMED_BASELINE = (61, 68)          # untuned 2B, verified counts (see NOTE above)
GATE_NAMED_SLACK_PTS = 5.0         # named accuracy >= baseline - 5 points
GATE_WARM_MEDIAN_MAX_MS = 5000.0   # on darwin-arm64
GATE_PLATFORM = "darwin-arm64"
PROVENANCE_MIN_AGREEMENT_PCT = 95.0
PROVENANCE_TOLERANCE = 20.0        # per axis, 0-1000 scale


@dataclass(frozen=True)
class EvalCase:
    case_id: str
    page_id: str
    group: str
    target_index: int
    image_size: tuple[int, int]


@dataclass
class ArmGrade:
    arm: str
    hits: dict[str, int] = field(default_factory=dict)
    totals: dict[str, int] = field(default_factory=dict)
    points: dict[str, tuple[float, float] | None] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)

    def cell(self, group: str) -> str:
        total = self.totals.get(group, 0)
        if total == 0:
            return "—"
        hits = self.hits.get(group, 0)
        return f"{hits}/{total} ({hits / total * 100:.1f}%)"

    def named_pct(self) -> float | None:
        total = self.totals.get("named", 0)
        return self.hits.get("named", 0) / total * 100 if total else None


def load_cases(eval_dir: Path) -> dict[str, EvalCase]:
    cases: dict[str, EvalCase] = {}
    with open(eval_dir / "cases.jsonl") as file:
        for line in file:
            row = json.loads(line)
            width, height = row["image_size"]
            cases[row["case_id"]] = EvalCase(row["case_id"], row["page_id"], row["group"],
                                             row["target_index"], (width, height))
    return cases


def parse_point_1000(raw_output: object) -> tuple[float, float] | None:
    """First [x,y] only; both coords >= 0. Untrusted text — regex, never eval."""
    if not isinstance(raw_output, str):
        return None
    match = POINT.search(raw_output)
    if not match:
        return None
    x, y = float(match.group(1)), float(match.group(2))
    if x < 0 or y < 0:
        return None
    return x, y


def grade_arm(raw_file: Path, eval_dir: Path, cases: dict[str, EvalCase],
              targets_cache: dict[str, list[dict]]) -> ArmGrade:
    arm = raw_file.name.removesuffix(".jsonl")
    grade = ArmGrade(arm)
    seen: set[str] = set()
    with open(raw_file) as file:
        for line in file:
            row = json.loads(line)
            case_id = row["case_id"]
            if case_id not in cases:
                grade.warnings.append(f"unknown case_id {case_id!r} skipped")
                continue
            if case_id in seen:
                grade.warnings.append(f"duplicate case_id {case_id!r} ignored (first wins)")
                continue
            seen.add(case_id)
            case = cases[case_id]
            point_1000 = parse_point_1000(row.get("raw_output"))
            grade.points[case_id] = point_1000
            correct = False
            if case.group == "negative":
                correct = point_1000 is None  # refusal is the correct behavior
            elif point_1000 is not None:
                width, height = case.image_size
                point = ClickPoint(point_1000[0] / 1000 * width, point_1000[1] / 1000 * height)
                if case.page_id not in targets_cache:
                    targets_cache[case.page_id] = load_targets(eval_dir / "pages" / case.page_id)
                hit = hit_target_index(targets_cache[case.page_id], point)
                correct = hit == case.target_index
            bucket = "negative" if case.group == "negative" else case.group
            grade.totals[bucket] = grade.totals.get(bucket, 0) + 1
            grade.hits[bucket] = grade.hits.get(bucket, 0) + int(correct)
    missing = sorted(set(cases) - seen)
    if missing:
        grade.warnings.append(f"{len(missing)}/{len(cases)} cases missing, e.g. {missing[:3]}")
    return grade


def provenance(grade_a: ArmGrade, grade_b: ArmGrade) -> tuple[int, int]:
    """Agreeing pairs / total pairs over cases present in both arms."""
    agree = total = 0
    for case_id, point_a in grade_a.points.items():
        if case_id not in grade_b.points:
            continue
        point_b = grade_b.points[case_id]
        total += 1
        if point_a is None and point_b is None:
            agree += 1
        elif point_a is not None and point_b is not None:
            if (abs(point_a[0] - point_b[0]) <= PROVENANCE_TOLERANCE
                    and abs(point_a[1] - point_b[1]) <= PROVENANCE_TOLERANCE):
                agree += 1
    return agree, total


def fmt_ms(value: object) -> str:
    return f"{value / 1000:.2f} s" if isinstance(value, (int, float)) else "—"


def meta_arm_entries(meta: dict) -> dict[str, dict]:
    """run-meta `arms` is an array of {arm, ...} (P1-A contract); tolerate object form."""
    arms = meta.get("arms", [])
    if isinstance(arms, dict):
        return {name: entry for name, entry in arms.items() if isinstance(entry, dict)}
    return {entry["arm"]: entry for entry in arms
            if isinstance(entry, dict) and isinstance(entry.get("arm"), str)}


def resolve_platform(meta: dict) -> tuple[str | None, bool]:
    """(platform, derived_from_host). Explicit meta key wins; else host if machine matches."""
    explicit = meta.get("platform")
    if isinstance(explicit, str) and explicit:
        return explicit, False
    system = host_platform.system()
    machine = host_platform.machine()
    os_markers = {"Darwin": "macOS", "Linux": "Linux", "Windows": "Windows"}
    marker = os_markers.get(system)
    if marker and marker.lower() in str(meta.get("machine", "")).lower():
        arch = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64", "AMD64": "x64"}.get(machine)
        if arch:
            return f"{system.lower()}-{arch}", True
    return None, False


def gate_pass(arm_meta: dict | None, platform: str | None, named_pct: float | None) -> tuple[bool, str]:
    baseline_pct = NAMED_BASELINE[0] / NAMED_BASELINE[1] * 100
    threshold = baseline_pct - GATE_NAMED_SLACK_PTS
    reasons: list[str] = []
    if platform != GATE_PLATFORM:
        reasons.append(f"platform {platform!r} != {GATE_PLATFORM}")
    warm = arm_meta.get("warm_median_ms") if arm_meta else None
    if not isinstance(warm, (int, float)):
        reasons.append("warm median unmeasured")
    elif warm > GATE_WARM_MEDIAN_MAX_MS:
        reasons.append(f"warm median {warm / 1000:.2f} s > 5 s")
    if named_pct is None:
        reasons.append("named accuracy unmeasured")
    elif named_pct < threshold:
        reasons.append(f"named {named_pct:.1f}% < {threshold:.1f}% (baseline {baseline_pct:.1f}% − 5 pts)")
    return (not reasons), "; ".join(reasons) if reasons else "warm ≤ 5 s and named within 5 pts of baseline"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--results", type=Path,
                        default=MAIN_CHECKOUT / "ml" / "models" / "local-gguf" / "results")
    local_eval = LAB_DIR / "data" / "gui_eval"
    parser.add_argument("--eval-dir", type=Path,
                        default=local_eval if (local_eval / "cases.jsonl").exists()
                        else MAIN_CHECKOUT / "ml" / "data" / "gui_eval")
    arguments = parser.parse_args()

    cases = load_cases(arguments.eval_dir)
    raw_files = sorted(path for path in arguments.results.glob("*.jsonl")
                       if path.name != "run-meta.json")
    if not raw_files:
        print(f"No raw results in {arguments.results} — nothing to grade.", file=sys.stderr)
        return 1
    targets_cache: dict[str, list[dict]] = {}
    grades: dict[str, ArmGrade] = {}
    pending: list[str] = []
    for raw_file in raw_files:
        grade = grade_arm(raw_file, arguments.eval_dir, cases, targets_cache)
        if sum(grade.totals.values()) == len(cases):
            grades[grade.arm] = grade
        else:
            pending.append(grade.arm)  # incomplete arm: do not publish partial numbers
    for arm in ARM_ORDER:
        if arm not in grades and arm not in pending:
            pending.append(arm)
    ordered = [a for a in ARM_ORDER if a in grades] + sorted(set(grades) - set(ARM_ORDER))

    meta: dict = {}
    meta_file = arguments.results / "run-meta.json"
    if meta_file.exists():
        meta = json.loads(meta_file.read_text())
    platform, platform_derived = resolve_platform(meta)
    meta_arms: dict = meta_arm_entries(meta)

    non_negative_total = sum(1 for c in cases.values() if c.group != "negative")
    negative_total = sum(1 for c in cases.values() if c.group == "negative")
    print(f"# P1 local GGUF grading — {len(cases)} cases "
          f"({non_negative_total} non-negative, {negative_total} negative), "
          f"eval: {arguments.eval_dir}")
    if meta.get("llama_build"):
        derived_note = " (derived from host; run-meta has no platform key)" if platform_derived else ""
        print(f"llama.cpp build: {meta['llama_build']} · platform: {platform}{derived_note}")
    if meta.get("machine"):
        print(f"machine: {meta['machine']}")
    print()
    print("| arm | overall | named | svg | duplicate | unnamed | negative |")
    print("|---|---|---|---|---|---|---|")
    for arm in ordered:
        grade = grades[arm]
        overall_hits = sum(grade.hits.get(g, 0) for g in GROUPS)
        overall_total = sum(grade.totals.get(g, 0) for g in GROUPS)
        overall = f"{overall_hits}/{overall_total} ({overall_hits / overall_total * 100:.1f}%)" if overall_total else "—"
        print(f"| {arm} | {overall} | " + " | ".join(grade.cell(g) for g in GROUPS)
              + f" | {grade.cell('negative')} |")
    for arm in pending:
        print(f"| {arm} (pending) | — | — | — | — | — | — |")
    venus = BASELINE_VENUS2B_ZS
    print(f"| venus2b_zs (published) | {venus['overall'][0]}/{venus['overall'][1]} "
          f"({venus['overall'][0] / venus['overall'][1] * 100:.1f}%) | "
          + " | ".join(f"{venus[g][0]}/{venus[g][1]} ({venus[g][0] / venus[g][1] * 100:.1f}%)" for g in GROUPS)
          + " | — |")
    sonnet_hits, sonnet_total = BASELINE_SONNET_OVERALL
    print(f"| Sonnet (published) | {sonnet_hits}/{sonnet_total} "
          f"({sonnet_hits / sonnet_total * 100:.1f}%)† | {SONNET_NAMED_PCT:.0f}%* | "
          f"{SONNET_SVG_PCT:.0f}%* | — | — | — |")
    print()
    print("† Sonnet overall is over all 189 cases incl. negatives (published denominator); "
          "arm overall is the non-negative subset. * README §1 rounded percentages; "
          "exact per-group counts not published. venus2b_zs negative not published.")
    for arm in ordered:
        for warning in grades[arm].warnings:
            print(f"WARNING {arm}: {warning}")
    if pending:
        print(f"NOTE: pending arms (incomplete, need {len(cases)} cases each): {', '.join(pending)}")

    print()
    print("| arm | cold | warm median | warm p95 | peak RAM |")
    print("|---|---|---|---|---|")
    for arm in ordered:
        arm_meta = meta_arms.get(arm) if isinstance(meta_arms.get(arm), dict) else None
        rss = arm_meta.get("peak_rss_mb") if arm_meta else None
        rss_text = f"{rss:.0f} MB" if isinstance(rss, (int, float)) else "—"
        print(f"| {arm} | {fmt_ms(arm_meta.get('cold_ms') if arm_meta else None)} "
              f"| {fmt_ms(arm_meta.get('warm_median_ms') if arm_meta else None)} "
              f"| {fmt_ms(arm_meta.get('warm_p95_ms') if arm_meta else None)} | {rss_text} |")
    if not meta_file.exists():
        print("run-meta.json missing — latency unmeasured.")

    print()
    print("## Provenance (q4_k_m vs own_q4_k_m, tolerance ±20 per axis on 0–1000)")
    third_party_accepted = False
    if "q4_k_m" in grades and "own_q4_k_m" in grades:
        agree, total = provenance(grades["q4_k_m"], grades["own_q4_k_m"])
        pct = agree / total * 100 if total else 0.0
        third_party_accepted = total > 0 and pct >= PROVENANCE_MIN_AGREEMENT_PCT
        verdict = "ACCEPTED" if third_party_accepted else "REJECTED"
        print(f"agreement {agree}/{total} ({pct:.1f}%) vs threshold "
              f"{PROVENANCE_MIN_AGREEMENT_PCT:.0f}% → third-party {verdict}")
        if not third_party_accepted:
            print("Pin our own conversion; user must upload to Hugging Face (agents never upload).")
    else:
        print("q4_k_m and/or own_q4_k_m results missing — provenance NOT VERIFIED; "
              "third-party files cannot be accepted (Decision 4).")

    print()
    print("## Go/no-go — healing on by default")
    baseline_pct = NAMED_BASELINE[0] / NAMED_BASELINE[1] * 100
    print(f"rule: warm median ≤ 5 s on {GATE_PLATFORM} AND named ≥ {baseline_pct - GATE_NAMED_SLACK_PTS:.1f}% "
          f"(untuned-2B baseline {NAMED_BASELINE[0]}/{NAMED_BASELINE[1]} = {baseline_pct:.1f}%, minus 5 pts)")
    passing: dict[str, bool] = {}
    for arm in ordered:
        arm_meta = meta_arms.get(arm) if isinstance(meta_arms.get(arm), dict) else None
        passed, reason = gate_pass(arm_meta, platform, grades[arm].named_pct())
        passing[arm] = passed
        print(f"- {arm}: {'PASS' if passed else 'FAIL'} — {reason}")
    q4_pass = passing.get("q4_k_m", False) or passing.get("own_q4_k_m", False)
    q8_pass = passing.get("q8_0", False)
    if q4_pass:
        chosen = "Q4_K_M"
        source = "third-party (noctrex) pins" if (passing.get("q4_k_m") and third_party_accepted) \
            else "our own conversion (user must upload to Hugging Face)"
    elif q8_pass:
        chosen = "Q8_0"
        # The provenance check compares Q4 arms only; a Q8 choice needs a coordinator decision.
        source = "third-party Q8_0 — provenance check covers Q4 only; coordinator decision needed"
    else:
        chosen = "none"
        source = "n/a"
    if chosen == "none":
        print(f"VERDICT: NO-GO — healing ships opt-in (ai.localModel default off). "
              f"No arm passes the gate. Chosen quantization: none.")
    else:
        print(f"VERDICT: GO — healing on by default. Chosen quantization: {chosen}; source: {source}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
