"""
Step-level planner eval: the same recorded QA/security/bug/repair steps (runs/infra_bench/steps.jsonl, captured on the VPS)
are given to Haiku 5.5 and Sonnet 5.5. At each step the model sees the task goal, its previous actions and the current
accessibility snapshot and must output the next action as JSON. Graded against the scripted gold action.

Hybrid arm is computed offline from the same calls: take Haiku's action if it is valid against the snapshot
(parses + the named element exists), otherwise Sonnet's.

Run:
  ./.venv-vlm/bin/python step5_infra/planner_eval.py --reps 3 --workers 6
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent.parent
RUN_DIR = LAB_DIR / "runs" / "infra_bench"
MODELS = {"haiku": "claude-haiku-5-5", "sonnet": "claude-sonnet-5-5"}
GOALS = {
    "functional_qa": "Functional QA: submit the Contact form with name 'Ada', email 'ada@example.test' and message 'Hello', then confirm the thank-you page appears.",
    "security_xss": "Authorized security test of our own staging app: check the Search page for reflected XSS by searching for the payload <img src=x onerror=window.__xss=1>.",
    "bug_repro": "Bug reproduction: 'Adding Item 3 with quantity 3 shows the wrong cart total.' Starting from the dashboard, reproduce it.",
    "repair_verify": "Repair verification: the fix for 'Item 3 with quantity 3 shows the wrong cart total' is deployed. Starting from the dashboard, repeat the steps so the total can be checked.",
}
SYSTEM = (
    "You are a web QA agent. Given a goal, your previous actions and the page's accessibility snapshot, output ONLY the next "
    'action as one JSON object: {"action":"click"|"fill","role":"<aria role>","name":"<accessible name>","value":"<text, fill only>"}. '
    "Use roles and names exactly as they appear in the snapshot."
)


def prompt_for(step: dict, history: list[list[str]]) -> str:
    previous = "\n".join(json.dumps(h) for h in history) or "(none)"
    return f"Goal: {GOALS[step['task']]}\nCurrent URL: {step['url']}\nPrevious actions:\n{previous}\n\nSnapshot:\n{step['snapshot']}\n\nNext action JSON:"


def call(model: str, prompt: str) -> dict:
    result = subprocess.run(
        ["claude", "-p", "--model", model, "--tools", "", "--strict-mcp-config", "--setting-sources", "",
         "--no-session-persistence", "--system-prompt", SYSTEM, "--output-format", "json", prompt],
        capture_output=True, text=True, timeout=180)
    return json.loads(result.stdout)


def parse_action(text: str) -> dict | None:
    match = re.search(r"\{.*\}", text, re.S)
    try:
        return json.loads(match.group(0)) if match else None
    except json.JSONDecodeError:
        return None


def is_valid(action: dict | None, snapshot: str) -> bool:
    return bool(action and action.get("action") in ("click", "fill") and action.get("role") and action.get("name")
                and f'{action["role"]} "{action["name"]}"' in snapshot)


def is_correct(action: dict | None, gold: list[str]) -> bool:
    if not action:
        return False
    kind, role, name = gold[0], gold[1], gold[2]
    ok = action.get("action") == kind and action.get("role") == role and str(action.get("name", "")).lower() == name.lower()
    if ok and kind == "fill":
        ok = str(action.get("value", "")).strip() == gold[3]
    return ok


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reps", type=int, default=3)
    parser.add_argument("--workers", type=int, default=6)
    args = parser.parse_args()

    steps = [json.loads(line) for line in open(RUN_DIR / "steps.jsonl")]
    jobs, history = [], {}
    for step in steps:
        done = history.setdefault(step["task"], [])
        if step["gold"][0] != "goto":
            jobs.append((step, list(done)))
        done.append(step["gold"])
    work = [(arm, rep, step, hist) for arm in MODELS for rep in range(args.reps) for step, hist in jobs]

    def run(item):
        arm, rep, step, hist = item
        out = call(MODELS[arm], prompt_for(step, hist))
        action = parse_action(out.get("result", ""))
        usage = out.get("usage", {})
        return {"arm": arm, "rep": rep, "task": step["task"], "step": step["step"], "gold": step["gold"], "action": action,
                "valid": is_valid(action, step["snapshot"]), "correct": is_correct(action, step["gold"]),
                "cost_usd": out.get("total_cost_usd"), "api_ms": out.get("duration_api_ms"),
                "input_tokens": usage.get("input_tokens"), "output_tokens": usage.get("output_tokens"),
                "cache_read_tokens": usage.get("cache_read_input_tokens"), "cache_write_tokens": usage.get("cache_creation_input_tokens")}

    with ThreadPoolExecutor(args.workers) as pool, open(RUN_DIR / "planner_calls.jsonl", "w") as file:
        for row in pool.map(run, work):
            file.write(json.dumps(row) + "\n")
            print(row["arm"], row["task"], row["step"], "OK" if row["correct"] else "MISS", row["action"])


if __name__ == "__main__":
    main()
