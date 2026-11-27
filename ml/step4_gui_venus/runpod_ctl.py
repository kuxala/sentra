"""
STEP 4b — Drive the RunPod GPU job from the Mac: create pod, upload, run, watch, download, delete.

Safety:
  - a watchdog on the pod deletes the pod after HARD_STOP_HOURS even if this Mac/session goes away
  - `delete` is called right after results are downloaded
  - the pod's hourly rate is checked against MAX_RATE_USD before anything runs

Commands:
  create | upload | start | status | download | delete | all
Run:
  ./.venv-vlm/bin/python -I step4_gui_venus/runpod_ctl.py all
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import time
import urllib.request
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent.parent
STEP_DIR = Path(__file__).resolve().parent
DATA_DIR = LAB_DIR / "data" / "venus_pod"
STATE_FILE = LAB_DIR / "runs" / "runpod_pod.json"
RESULTS_DIR = LAB_DIR / "runs" / "venus_pod_results"
SSH_KEY = Path.home() / ".ssh" / "runpod_reprobot"
API = "https://api.runpod.io/v2"

GPU_ID = "NVIDIA L40S"
IMAGE = "runpod/pytorch:1.0.2-cu1281-torch280-ubuntu2404"
DISK_GB = 160
MAX_RATE_USD = 1.30   # refuse to run if RunPod charges more than this per hour for the pod
HARD_STOP_HOURS = 4.0  # watchdog on the pod deletes it after this long (~$4.40 at $1.09/h)


def api_key() -> str:
    for line in (LAB_DIR / ".env").read_text().splitlines():
        if line.startswith("RUNPOD_API_KEY="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("RUNPOD_API_KEY missing in .env")


def call(method: str, path: str, body: dict | None = None) -> dict:
    request = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Authorization": f"Bearer {api_key()}", "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=60) as response:
        text = response.read().decode()
    return json.loads(text) if text else {}


def state() -> dict:
    return json.loads(STATE_FILE.read_text())


def ssh_target() -> tuple[str, int]:
    pod = call("GET", f"/pods/{state()['id']}")
    direct = (pod.get("ssh") or {}).get("direct") or {}
    if not direct.get("host"):
        raise RuntimeError(f"no direct ssh yet (status={pod.get('status')})")
    return direct["host"], int(direct["port"])


def ssh(command: str, check: bool = True, capture: bool = False) -> subprocess.CompletedProcess:
    host, port = ssh_target()
    return subprocess.run(["ssh", "-i", str(SSH_KEY), "-p", str(port), "-o", "StrictHostKeyChecking=no",
                           "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "ServerAliveInterval=30",
                           f"root@{host}", command], check=check, capture_output=capture, text=True)


def rsync(source: str, destination: str) -> None:
    host, port = ssh_target()
    shell = f"ssh -i {SSH_KEY} -p {port} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR"
    subprocess.run(["rsync", "-az", "-e", shell, source.replace("POD:", f"root@{host}:"), destination.replace("POD:", f"root@{host}:")], check=True)


def create() -> None:
    body = {
        "name": "reprobot-ui-venus", "image": IMAGE, "disk": DISK_GB, "ports": ["22/tcp"], "cloud": "SECURE",
        "gpu": {"id": GPU_ID, "count": 1, "minCudaVersion": "12.8"},
        "env": {"PUBLIC_KEY": (SSH_KEY.with_suffix(".pub")).read_text().strip()},
    }
    pod = call("POST", "/pods", body)
    STATE_FILE.parent.mkdir(exist_ok=True)
    STATE_FILE.write_text(json.dumps({"id": pod["id"], "created": time.time()}, indent=1))
    rate = float(pod.get("cost") or 0)
    print(f"created pod {pod['id']} status={pod.get('status')} rate=${rate}/h")
    if rate > MAX_RATE_USD:
        delete()
        raise SystemExit(f"rate ${rate}/h above cap ${MAX_RATE_USD}/h — deleted")
    for _ in range(60):  # up to ~10 min to boot
        try:
            ssh("echo ready", capture=True)
            print("ssh ready")
            break
        except (RuntimeError, subprocess.CalledProcessError):
            time.sleep(10)
    else:
        raise SystemExit("pod never became reachable over ssh")
    install_watchdog()


def install_watchdog() -> None:
    """Pod deletes itself after HARD_STOP_HOURS, independent of this Mac."""
    seconds = int(HARD_STOP_HOURS * 3600)
    script = (f"umask 077; printf '%s' '{api_key()}' > /root/.stopkey; "
              f"nohup bash -c 'sleep {seconds}; curl -s -X DELETE -H \"Authorization: Bearer $(cat /root/.stopkey)\" "
              f"{API}/pods/{state()['id']}' >/dev/null 2>&1 &")
    ssh(script)
    print(f"watchdog armed: pod self-deletes after {HARD_STOP_HOURS} h")


def upload() -> None:
    ssh("mkdir -p /workspace/data && (command -v rsync >/dev/null || (apt-get update -qq && apt-get install -y -qq rsync >/dev/null))")
    rsync(str(DATA_DIR) + "/", "POD:/workspace/data/")
    rsync(str(STEP_DIR / "pod_eval.py"), "POD:/workspace/pod_eval.py")
    rsync(str(STEP_DIR / "pod_job.sh"), "POD:/workspace/pod_job.sh")
    print("uploaded data and scripts")


def start(skip_setup: bool = False) -> None:
    # setsid + </dev/null so the ssh session can close while the job keeps running on the pod
    ssh(("export SKIP_SETUP=1; " if skip_setup else "") + "cd /workspace && chmod +x pod_job.sh && SKIP_SETUP=${SKIP_SETUP:-0} setsid nohup ./pod_job.sh >> job.log 2>&1 < /dev/null &")
    print("job started")


def status() -> str:
    pod = call("GET", f"/pods/{state()['id']}")
    tail = ssh("tail -n 3 /workspace/job.log; ls /workspace/JOB_DONE 2>/dev/null; "
               "pgrep -f '[p]od_job.sh' >/dev/null && echo JOB_RUNNING || echo JOB_STOPPED; "
               "grep '^===' /workspace/job.log | tail -1",
               check=False, capture=True).stdout
    hours = (time.time() - state()["created"]) / 3600
    print(f"[{pod.get('status')}] {hours:.2f} h elapsed, ~${hours * float(pod.get('cost') or 0):.2f} so far\n{tail}")
    return tail


def download() -> None:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    rsync("POD:/workspace/results/", str(RESULTS_DIR) + "/")
    rsync("POD:/workspace/job.log", str(RESULTS_DIR / "job.log"))
    merged = ssh("cat /workspace/results/merged_path_2B.txt 2>/dev/null", check=False, capture=True).stdout.strip()
    if merged:
        rsync(f"POD:/workspace/{merged}/", str(LAB_DIR / "models" / "venus2b_ft_merged") + "/")
    print(f"downloaded to {RESULTS_DIR}")


def delete() -> None:
    call("DELETE", f"/pods/{state()['id']}")
    print(f"deleted pod {state()['id']}")


def run_all() -> None:
    """On success: download and delete. On failure: download what exists and leave the pod up for
    debugging; the on-pod watchdog still deletes it after HARD_STOP_HOURS."""
    create()
    upload()
    start()
    while True:
        time.sleep(120)
        tail = status()
        if "JOB_DONE" in tail or "JOB_STOPPED" in tail:
            break
    download()
    if "JOB_DONE" in tail:
        delete()
    else:
        print("JOB FAILED — pod left running for debugging (watchdog still armed); see runs/venus_pod_results/job.log")


def watch() -> None:
    """Wait for the running job, then download and delete (or keep the pod if the job failed)."""
    while True:
        tail = status()
        if "JOB_DONE" in tail or "JOB_STOPPED" in tail:
            break
        time.sleep(120)
    download()
    if "JOB_DONE" in tail:
        delete()
    else:
        print("JOB FAILED — pod left running for debugging (watchdog still armed)")


def resume() -> None:
    """Re-upload scripts, restart the job on the existing pod, then watch/download/delete like `all`."""
    upload()
    ssh("pkill -f '[p]od_job.sh' || true; rm -f /workspace/JOB_DONE")
    start()
    while True:
        time.sleep(120)
        tail = status()
        if "JOB_DONE" in tail or "JOB_STOPPED" in tail:
            break
    download()
    if "JOB_DONE" in tail:
        delete()
    else:
        print("JOB FAILED — pod left running for debugging (watchdog still armed)")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["create", "upload", "start", "status", "download", "delete", "all", "resume", "watch"])
    command = parser.parse_args().command
    {"create": create, "upload": upload, "start": start, "status": status, "download": download,
     "delete": delete, "all": run_all, "resume": resume, "watch": watch}[command]()


if __name__ == "__main__":
    main()
