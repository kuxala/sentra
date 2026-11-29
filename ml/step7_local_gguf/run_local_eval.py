"""
P1-A — Run the GUI eval cases against a local llama.cpp llama-server (GGUF + mmproj).

Starts llama-server on 127.0.0.1 (free port, context 4096), waits for /health, then sends
each of the 189 eval cases as a base64 data-URI screenshot plus the UI-Venus grounding
prompt (index.md Decision 5, identical wording to step4_gui_venus/build_venus_data.py).
Temperature 0, max_tokens 24, one vision request at a time. Records raw output, the first
[x,y] parsed from it (untrusted text — regex only, nothing executes), pixel point, wall
time and a cold flag (first request after server start). Stops the server at the end and
on failure. Samples llama-server RSS with ps while it runs.

Grading is NOT done here (slice P1-B owns grade.py). Accuracy numbers never appear in
this script's output.

Usage (stdlib only, any python3 >= 3.10):
  python3 run_local_eval.py --arm q4_k_m --build b12843 \
      --server-bin <dir>/llama-server \
      --model <dir>/UI-Venus-1.5-2B-Q4_K_M.gguf \
      --mmproj <dir>/mmproj-F16.gguf

Outputs (git-ignored): <models>/local-gguf/results/<arm>.jsonl and run-meta.json
(arm entries merged; server artifacts read from results/servers.json if present).
"""
from __future__ import annotations

import argparse
import base64
import json
import platform
import re
import signal
import socket
import statistics
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

MAIN_CHECKOUT = Path("/Users/user/dev/personal/sentra")
DEFAULT_DATA_DIR = MAIN_CHECKOUT / "ml" / "data" / "gui_eval"
DEFAULT_OUT_DIR = MAIN_CHECKOUT / "ml" / "models" / "local-gguf" / "results"

# Exact prompt that produced the published venus2b_zs numbers (build_venus_data.USER_PROMPT).
USER_PROMPT = (
    "Output the center point of the position corresponding to the following instruction: \n"
    "{instruction}. \n\n"
    "The output should just be the coordinates of a point, in the format [x,y]. "
    "Additionally, if the task is infeasible (e.g., the task is not related to the image), "
    "the output should be [-1,-1]."
)
# Same first-[x,y] pattern as step4_gui_venus/grade_pod_results.py. Model output is
# untrusted text: this regex is the only thing ever done with it.
POINT_PATTERN = re.compile(r"\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]")

HEALTH_TIMEOUT_S = 300
REQUEST_TIMEOUT_S = 120


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_for_health(base_url: str, process: subprocess.Popen, deadline_s: float) -> float:
    started = time.monotonic()
    while time.monotonic() - started < deadline_s:
        if process.poll() is not None:
            raise RuntimeError(f"llama-server exited during startup with code {process.returncode}")
        try:
            with urllib.request.urlopen(base_url + "/health", timeout=5) as response:
                if response.status == 200:
                    return time.monotonic() - started
        except (urllib.error.URLError, OSError):
            pass
        time.sleep(0.5)
    raise RuntimeError(f"llama-server did not become healthy within {deadline_s}s")


class RssSampler:
    """Peak RSS of llama-server in MB, sampled with ps while the eval runs."""

    def __init__(self, pid: int) -> None:
        self.pid = pid
        self.peak_kb = 0
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                output = subprocess.run(["ps", "-o", "rss=", "-p", str(self.pid)],
                                        capture_output=True, text=True, timeout=5).stdout.strip()
                if output:
                    self.peak_kb = max(self.peak_kb, int(output))
            except (subprocess.SubprocessError, ValueError):
                pass
            self._stop.wait(0.5)

    def __enter__(self) -> "RssSampler":
        self._thread.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self._stop.set()
        self._thread.join(timeout=6)

    @property
    def peak_mb(self) -> float:
        return round(self.peak_kb / 1024, 1)


def stop_server(process: subprocess.Popen) -> None:
    if process.poll() is None:
        process.send_signal(signal.SIGTERM)
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=10)


def data_url(path: Path) -> str:
    return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode()


def chat_request(base_url: str, image_url: str, prompt: str) -> str:
    body = json.dumps({
        "messages": [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": image_url}},
            {"type": "text", "text": prompt},
        ]}],
        "temperature": 0,
        "max_tokens": 24,
        "stream": False,
    }).encode()
    request = urllib.request.Request(base_url + "/v1/chat/completions", data=body,
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_S) as response:
        payload = json.loads(response.read())
    return payload["choices"][0]["message"]["content"]


def parse_point(raw_output: str, image_size: list[int]) -> tuple[list[float] | None, list[float] | None]:
    """First [x,y] only. Negative coordinates ([-1,-1] = not found) grade as no point,
    matching grade_pod_results.py. Returns (0-1000 point, pixel point), each or None."""
    match = POINT_PATTERN.search(raw_output)
    if not match:
        return None, None
    x, y = float(match.group(1)), float(match.group(2))
    if x < 0 or y < 0:
        return None, None
    return [x, y], [round(x / 1000 * image_size[0], 1), round(y / 1000 * image_size[1], 1)]


def percentile(sorted_values: list[int], fraction: float) -> float:
    position = fraction * (len(sorted_values) - 1)
    lower = int(position)
    upper = min(lower + 1, len(sorted_values) - 1)
    return sorted_values[lower] + (sorted_values[upper] - sorted_values[lower]) * (position - lower)


def sha256_of(path: Path) -> str:
    import hashlib
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        for chunk in iter(lambda: file.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def merge_meta(out_dir: Path, build: str, arm_entry: dict, arm_note: str) -> None:
    meta_path = out_dir / "run-meta.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    meta["machine"] = f"Apple M3, 16 GB, macOS {platform.mac_ver()[0]}"
    meta["llama_build"] = build
    servers_path = out_dir / "servers.json"
    if servers_path.exists():
        meta["servers"] = json.loads(servers_path.read_text())
    arms = [arm for arm in meta.get("arms", []) if arm["arm"] != arm_entry["arm"]]
    meta["arms"] = arms + [arm_entry]
    notes = [note for note in meta.get("notes", []) if not note.startswith(f"{arm_entry['arm']}:")]
    meta["notes"] = notes + [arm_note]
    meta_path.write_text(json.dumps(meta, indent=2) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arm", required=True, choices=["q4_k_m", "q8_0", "own_q4_k_m"])
    parser.add_argument("--build", required=True, help="llama.cpp release tag, e.g. b12843")
    parser.add_argument("--server-bin", required=True, type=Path)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--mmproj", required=True, type=Path)
    parser.add_argument("--model-url", default="", help="source URL recorded in run-meta.json")
    parser.add_argument("--mmproj-url", default="", help="source URL recorded in run-meta.json")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    arguments = parser.parse_args()

    cases = [json.loads(line) for line in open(arguments.data_dir / "cases.jsonl")]
    print(f"{arguments.arm}: {len(cases)} cases, server {arguments.server_bin}", flush=True)
    arguments.out_dir.mkdir(parents=True, exist_ok=True)

    port = free_port()
    base_url = f"http://127.0.0.1:{port}"
    log_path = arguments.out_dir / f"{arguments.arm}.server.log"
    rows: list[dict] = []
    with open(log_path, "w") as server_log:
        process = subprocess.Popen(
            [str(arguments.server_bin), "-m", str(arguments.model), "--mmproj", str(arguments.mmproj),
             "--host", "127.0.0.1", "--port", str(port), "-c", "4096", "-ngl", "99", "-np", "1", "--jinja"],
            stdout=server_log, stderr=subprocess.STDOUT)
        try:
            startup_s = wait_for_health(base_url, process, HEALTH_TIMEOUT_S)
            print(f"{arguments.arm}: healthy after {startup_s:.1f}s (model load), port {port}", flush=True)
            with RssSampler(process.pid) as sampler, open(arguments.out_dir / f"{arguments.arm}.jsonl", "w") as result_file:
                for index, case in enumerate(cases):
                    image_path = arguments.data_dir / "pages" / case["page_id"] / "screenshot.png"
                    prompt = USER_PROMPT.format(instruction=case["instruction"].rstrip("."))
                    started = time.monotonic()
                    error = None
                    try:
                        raw_output = chat_request(base_url, data_url(image_path), prompt)
                    except (urllib.error.URLError, OSError, KeyError, ValueError) as exc:
                        raw_output, error = "", f"{type(exc).__name__}: {exc}"
                    wall_ms = int((time.monotonic() - started) * 1000)
                    point, point_px = parse_point(raw_output, case["image_size"])
                    row = {"case_id": case["case_id"], "arm": arguments.arm, "group": case["group"],
                           "raw_output": raw_output, "point": point, "point_px": point_px,
                           "wall_ms": wall_ms, "cold": index == 0}
                    if error:
                        row["error"] = error
                    rows.append(row)
                    result_file.write(json.dumps(row) + "\n")
                    result_file.flush()
                    if (index + 1) % 25 == 0 or index == 0:
                        print(f"{arguments.arm}: {index + 1}/{len(cases)} last={wall_ms}ms", flush=True)
                    if process.poll() is not None:
                        raise RuntimeError(f"llama-server died mid-run (code {process.returncode}); see {log_path}")
                peak_rss_mb = sampler.peak_mb
        finally:
            stop_server(process)

    failures = [row for row in rows if "error" in row]
    if len(rows) != len(cases):
        raise RuntimeError(f"only {len(rows)}/{len(cases)} rows written")
    cold_ms = rows[0]["wall_ms"]
    warm = sorted(row["wall_ms"] for row in rows[1:])
    arm_entry = {
        "arm": arguments.arm,
        "files": [
            {"purpose": "model", "path": str(arguments.model), "url": arguments.model_url,
             "bytes": arguments.model.stat().st_size, "sha256": sha256_of(arguments.model)},
            {"purpose": "projector", "path": str(arguments.mmproj), "url": arguments.mmproj_url,
             "bytes": arguments.mmproj.stat().st_size, "sha256": sha256_of(arguments.mmproj)},
        ],
        "cold_ms": cold_ms,
        "warm_median_ms": int(statistics.median(warm)),
        "warm_p95_ms": int(percentile(warm, 0.95)),
        "peak_rss_mb": peak_rss_mb,
        "cases": len(rows),
    }
    arm_note = (f"{arguments.arm}: server startup (spawn->health, model load) {startup_s:.1f}s; "
                f"cold_ms is the first request after health; {len(failures)} request errors; "
                f"negative-group rows kept in raw output ({sum(r['group'] == 'negative' for r in rows)} rows)")
    merge_meta(arguments.out_dir, arguments.build, arm_entry, arm_note)
    print(f"{arguments.arm}: done. cold={cold_ms}ms warm_median={arm_entry['warm_median_ms']}ms "
          f"warm_p95={arm_entry['warm_p95_ms']}ms peak_rss={peak_rss_mb}MB errors={len(failures)}", flush=True)
    if failures:
        print(f"{arguments.arm}: WARNING {len(failures)} failed requests recorded with error field", flush=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
