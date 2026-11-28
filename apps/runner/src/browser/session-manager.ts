import { randomUUID } from "node:crypto";
import type { ExecutionSession, ExecutionSummary, OpenExecutionSessionParams } from "./execution-session";
import { openExecutionSession } from "./execution-session";
import type { BrowserPool } from "./pool";

export type OpenSessionParams = Omit<OpenExecutionSessionParams, "pool" | "sessionId">;

/** Observers for every session, whoever opened it (command handler or in-daemon P4/P7/P8 code). */
export interface SessionHooks {
  opened?(session: ExecutionSession): void;
  /** May be async; `close` waits for it so evidence is on disk before the caller continues. */
  closed?(params: { session: ExecutionSession; summary: ExecutionSummary }): void | Promise<void>;
}

/** Live sessions of this daemon. One daemon, one pool; sessions never share a context. */
export class SessionManager {
  private readonly sessions = new Map<string, ExecutionSession>();

  constructor(
    private readonly pool: BrowserPool,
    private readonly hooks: SessionHooks = {},
  ) {}

  async open(params: OpenSessionParams): Promise<ExecutionSession> {
    const sessionId = `S-${randomUUID().slice(0, 8)}`;
    const session = await openExecutionSession({ ...params, pool: this.pool, sessionId });
    this.sessions.set(sessionId, session);
    this.hooks.opened?.(session);
    return session;
  }

  get(sessionId: string): ExecutionSession | undefined {
    return this.sessions.get(sessionId);
  }

  count(): number {
    return this.sessions.size;
  }

  async close(sessionId: string): Promise<ExecutionSummary | null> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      return null;
    }
    this.sessions.delete(sessionId);
    const summary = await session.close();
    await this.hooks.closed?.({ session, summary });
    return summary;
  }

  /** Ids of the live sessions. */
  ids(): string[] {
    return [...this.sessions.keys()];
  }

  /** Closes every live session (restoring each one's conditions) and leaves the engine running. */
  async closeAll(): Promise<ExecutionSummary[]> {
    const summaries: ExecutionSummary[] = [];
    for (const sessionId of this.ids()) {
      const summary = await this.close(sessionId).catch(() => null);
      if (summary !== null) {
        summaries.push(summary);
      }
    }
    return summaries;
  }

  /** Closes every session this manager owns, then the engine. Nothing else is touched. */
  async shutdown(): Promise<void> {
    for (const sessionId of [...this.sessions.keys()]) {
      await this.close(sessionId).catch(() => undefined);
    }
    await this.pool.shutdown();
  }
}
