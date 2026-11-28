import type { SessionManager } from "../browser/session-manager";
import type { CommandHandler } from "./registry";

/** What the running daemon knows about itself. */
export interface DaemonControl {
  port: number;
  pid: number;
  /** P3 supplies the active run id; null until a run is initialised. */
  activeRunId(): string | null;
  /** Schedules shutdown after the current response is sent. */
  requestShutdown(): void;
}

export function createDaemonStartHandler(daemon: DaemonControl): CommandHandler<"daemon start"> {
  return async () => ({ ok: true, result: { port: daemon.port, pid: daemon.pid } });
}

export function createDaemonStopHandler(daemon: DaemonControl): CommandHandler<"daemon stop"> {
  return async () => {
    daemon.requestShutdown();
    return { ok: true, result: { stopped: true } };
  };
}

export function createDaemonStatusHandler({
  daemon,
  sessions,
}: {
  daemon: DaemonControl;
  sessions: SessionManager;
}): CommandHandler<"daemon status"> {
  return async () => ({
    ok: true,
    result: {
      running: true,
      port: daemon.port,
      activeRunId: daemon.activeRunId(),
      openSessions: sessions.count(),
    },
  });
}
