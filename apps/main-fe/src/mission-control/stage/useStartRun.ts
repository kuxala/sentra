import { targetModeForUrl } from "@sentra/contracts";
import type { TargetMode } from "@sentra/contracts";
import { useCallback, useEffect, useState } from "react";
import { IS_HOSTED_RUN_PAGE, fetchLocalRunCapability, startLocalRun } from "../../api/client";

/** Form state of the start-run control. */
export type StartRunState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "started"; targetMode: TargetMode }
  | { kind: "error"; message: string };

export interface StartRunSubmission {
  url: string;
  ownershipConfirmed: boolean;
}

export interface StartRun {
  /** True only when the local API answered the capability probe. Hosted dashboards and Vite dev have no such endpoint. */
  available: boolean;
  state: StartRunState;
  submit: (submission: StartRunSubmission) => Promise<void>;
}

export const INVALID_URL_MESSAGE = "Enter a full http:// or https:// URL without a username or password.";
export const OWNERSHIP_REQUIRED_MESSAGE = "Confirm you own this site or have permission to test it.";

/** Trimmed URL when it is a usable http(s) target without embedded credentials, else null. */
export function validTargetUrl(value: string): string | null {
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username !== "" || url.password !== "") return null;
    return trimmed;
  } catch {
    return null;
  }
}

/** Target mode of the typed URL; null while it is not a valid target. */
export function targetModeForInput(value: string): TargetMode | null {
  const url = validTargetUrl(value);
  return url === null ? null : targetModeForUrl(url);
}

/** Probes whether this dashboard can start runs, and starts one report-only run by URL. */
export function useStartRun(): StartRun {
  const [available, setAvailable] = useState(false);
  const [state, setState] = useState<StartRunState>({ kind: "idle" });

  useEffect(() => {
    if (IS_HOSTED_RUN_PAGE) return;
    let cancelled = false;
    void fetchLocalRunCapability().then((result) => {
      if (!cancelled) setAvailable(result.kind === "ok" && result.data.canStartRuns);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = useCallback(async ({ url, ownershipConfirmed }: StartRunSubmission) => {
    const targetUrl = validTargetUrl(url);
    if (targetUrl === null) {
      setState({ kind: "error", message: INVALID_URL_MESSAGE });
      return;
    }
    if (targetModeForUrl(targetUrl) === "public" && !ownershipConfirmed) {
      setState({ kind: "error", message: OWNERSHIP_REQUIRED_MESSAGE });
      return;
    }
    setState({ kind: "submitting" });
    const result = await startLocalRun({ url: targetUrl, ownershipConfirmed });
    switch (result.kind) {
      case "ok":
        // The run list is polled every second, so the new run reaches the stage on its own.
        setState({ kind: "started", targetMode: result.data.targetMode });
        return;
      case "invalid":
        setState({ kind: "error", message: result.message });
        return;
      case "unreachable":
        setState({ kind: "error", message: `Could not reach the local Sentra API: ${result.reason}` });
        return;
    }
  }, []);

  return { available, state, submit };
}
