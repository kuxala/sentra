import { findFreePort, startCommandProcess, substitutePort, waitForApp } from "./app-health";
import { stopJournaledProcess } from "./resources";
import type { ResourceJournal } from "./resources";

/** A run-owned disposable instance of the app (own port, own in-memory state), one per fixture-backed execution. */
export interface FixtureInstanceHandle {
  baseUrl: string;
  port: number;
  processId: string;
  instanceId: string;
}

export interface StartFixtureInstanceParams {
  journal: ResourceJournal;
  repoPath: string;
  startCommand: string;
  stateSeed: string;
  attemptId: string;
  startupTimeoutMs: number;
  signal: AbortSignal;
  now: () => Date;
}

export type StartFixtureInstanceResult = { ok: true; handle: FixtureInstanceHandle } | { ok: false; reason: string };

/**
 * Starts the run's start command on a free port as a journaled, run-owned process. Journal entries are written
 * before the instance is used so a crash is recoverable. Never touches the developer's own server.
 */
export async function startFixtureInstance(params: StartFixtureInstanceParams): Promise<StartFixtureInstanceResult> {
  const { journal, attemptId } = params;
  const port = await findFreePort();
  const processId = `fixture-${attemptId}`;
  const instanceId = `fixture-instance-${attemptId}`;
  journal.reservePort({ port, processId: null });
  const started = startCommandProcess({ command: substitutePort({ command: params.startCommand, port }), cwd: params.repoPath, port });
  if (!started.started) {
    journal.releasePort({ port });
    return { ok: false, reason: started.reason };
  }
  journal.addProcess({
    process: {
      id: processId,
      pid: started.process.identity.pid,
      processGroupId: started.process.identity.processGroupId,
      startedAt: started.process.identity.startedAt,
      kind: "fixture",
      command: started.process.command,
    },
  });
  journal.attachPortProcess({ port, processId });
  journal.fixtureInstanceCreated({
    entry: { id: instanceId, attemptId, stateSeed: params.stateSeed, processId, port, createdAt: params.now().toISOString(), releasedAt: null },
  });
  const handle: FixtureInstanceHandle = { baseUrl: `http://127.0.0.1:${port}/`, port, processId, instanceId };
  const answered = await waitForApp({ url: handle.baseUrl, timeoutMs: params.startupTimeoutMs, signal: params.signal, started: started.process });
  if (!answered.answered) {
    const reason = `${answered.detail}; last output:\n${started.process.tail.text()}`;
    await releaseFixtureInstance({ journal, handle, now: params.now });
    return { ok: false, reason };
  }
  return { ok: true, handle };
}

export async function releaseFixtureInstance({
  journal,
  handle,
  now,
}: {
  journal: ResourceJournal;
  handle: FixtureInstanceHandle;
  now: () => Date;
}): Promise<void> {
  await stopJournaledProcess({ journal, processId: handle.processId });
  journal.fixtureInstanceReleased({ id: handle.instanceId, at: now().toISOString() });
  journal.releasePort({ port: handle.port });
}
