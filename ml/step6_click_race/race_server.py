"""
Event bus + small HTTP server for race.py (standard library only, runs in background threads).

  GET  /events        server-sent events, one contract event per `data:` message; a late client gets the backlog first
  GET  /shots/<file>  saved step screenshots (JPEG)
  POST /start         starts a race round (the round waits for the model and browsers to be ready); 409 while one runs.
                      Each round clears the backlog, so a client that connects after the POST sees only the new round.
CORS is open (`*`) for local use. Every published event is also appended to events.jsonl.
"""
from __future__ import annotations

import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable

KEEPALIVE_S = 15
SHOT_NAME = re.compile(r"^[\w.-]+\.jpg$")


class EventBus:
    def __init__(self, events_path: Path) -> None:
        self._lines: list[str] = []
        self._condition = threading.Condition()
        self._file = open(events_path, "w")
        self.closed = False
        self.generation = 0  # bumped by new_round; a stream on an older generation starts over from index 0

    def new_round(self, events_path: Path) -> None:
        """Drops the previous round's backlog and writes the next round's events to `events_path`."""
        with self._condition:
            self._file.close()
            self._file = open(events_path, "w")
            self._lines = []
            self.generation += 1
            self._condition.notify_all()

    def publish(self, event: dict) -> None:
        line = json.dumps(event, separators=(",", ":"))
        with self._condition:
            self._lines.append(line)
            self._file.write(line + "\n")
            self._file.flush()
            self._condition.notify_all()

    def wait_from(self, index: int, generation: int, timeout_s: float) -> tuple[list[str], int]:
        """Events from `index` on and the bus generation they belong to. Blocks until there is at least one event,
        the generation changes (then the lines are the new round's from index 0), the bus closes, or the timeout passes."""
        with self._condition:
            self._condition.wait_for(
                lambda: len(self._lines) > index or self.generation != generation or self.closed, timeout_s)
            if self.generation != generation:
                return self._lines[:], self.generation
            return self._lines[index:], generation

    def close(self) -> None:
        with self._condition:
            self.closed = True
            self._file.close()
            self._condition.notify_all()


class RaceServer:
    def __init__(self, port: int, bus: EventBus, shots_dir: Path) -> None:
        self.bus = bus
        self.shots_dir = shots_dir
        self.start_requested = threading.Event()
        self.running = False  # set by race.py while a round runs; /start is refused then
        self.rounds = 0
        self.round_events_path: Callable[[int], Path] = lambda number: Path(f"events-{number}.jsonl")
        self._start_lock = threading.Lock()
        self.ready = False  # set by race.py once the model is loaded and the browsers are open
        self._httpd = ThreadingHTTPServer(("127.0.0.1", port), _make_handler(self))
        self._httpd.daemon_threads = True
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self.bus.close()
        self._httpd.shutdown()
        self._httpd.server_close()


def _make_handler(server: RaceServer) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:  # keep the race log readable
            pass

        def _cors(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

        def _json(self, status: int, body: dict) -> None:
            payload = json.dumps(body).encode()
            self.send_response(status)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_POST(self) -> None:
            if self.path.split("?")[0] != "/start":
                self._json(404, {"error": "not found"})
            else:
                with server._start_lock:
                    if server.start_requested.is_set() or server.running:
                        self._json(409, {"error": "race already running"})
                        return
                    server.rounds += 1
                    if server.rounds > 1:  # round 1 writes to the file the bus was opened with
                        server.bus.new_round(server.round_events_path(server.rounds))
                    server.start_requested.set()
                self._json(202, {"started": True, "round": server.rounds, "ready": server.ready})

        def do_GET(self) -> None:
            route = self.path.split("?")[0]
            if route == "/events":
                self._events()
            elif route.startswith("/shots/") and SHOT_NAME.match(route[len("/shots/"):]):
                self._shot(server.shots_dir / route[len("/shots/"):])
            else:
                self._json(404, {"error": "not found"})

        def _shot(self, file: Path) -> None:
            if not file.is_file():
                self._json(404, {"error": "no such screenshot"})
                return
            payload = file.read_bytes()
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "max-age=3600")
            self.end_headers()
            self.wfile.write(payload)

        def _events(self) -> None:
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            sent = 0
            generation = server.bus.generation
            try:
                while not server.bus.closed:
                    lines, latest = server.bus.wait_from(sent, generation, KEEPALIVE_S)
                    if latest != generation:
                        generation, sent = latest, 0
                    chunk = "".join(f"data: {line}\n\n" for line in lines) if lines else ": keepalive\n\n"
                    self.wfile.write(chunk.encode())
                    self.wfile.flush()
                    sent += len(lines)
            except (BrokenPipeError, ConnectionResetError):
                pass

    return Handler
