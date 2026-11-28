import type { RunStorage } from "./run-storage";

export interface RetentionSweeperOptions {
  storage: RunStorage;
  intervalMs: number;
  now: () => Date;
  log: (message: string) => void;
}

export interface RetentionSweeper {
  stop: () => void;
}

interface ErrorMessageParams {
  error: unknown;
}

/**
 * Deletes runs whose `expiresAt` has passed: once immediately, then every `intervalMs`.
 * A failure on one run is logged and the sweep continues. The timer is unref'd, so it never
 * keeps a process alive on its own.
 */
export function startRetentionSweeper({ storage, intervalMs, now, log }: RetentionSweeperOptions): RetentionSweeper {
  let sweeping = false;

  const sweep = async (): Promise<void> => {
    if (sweeping) {
      return;
    }
    sweeping = true;
    try {
      const expired = await storage.listExpired({ now: now() });
      let deleted = 0;
      for (const cloudRunId of expired) {
        try {
          await storage.deleteRun({ cloudRunId });
          deleted += 1;
        } catch (error) {
          log(`[retention] failed to delete ${cloudRunId}: ${errorMessage({ error })}`);
        }
      }
      if (deleted > 0) {
        log(`[retention] deleted ${deleted} expired run(s)`);
      }
    } catch (error) {
      log(`[retention] sweep failed: ${errorMessage({ error })}`);
    } finally {
      sweeping = false;
    }
  };

  void sweep();
  const timer = setInterval(() => {
    void sweep();
  }, intervalMs);
  timer.unref();

  return {
    stop: () => {
      clearInterval(timer);
    },
  };
}

function errorMessage({ error }: ErrorMessageParams): string {
  return error instanceof Error ? error.message : String(error);
}
