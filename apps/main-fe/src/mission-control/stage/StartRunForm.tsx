import type { FormEvent } from "react";
import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { Checkbox } from "../../components/ui/Checkbox";
import { Input } from "../../components/ui/Input";
import { OWNERSHIP_REQUIRED_MESSAGE, targetModeForInput, useStartRun } from "./useStartRun";

export interface StartRunFormProps {
  /** Tighter spacing and controls for the finished-run summary. */
  compact?: boolean;
}

/** Starts one report-only run of a URL. Renders nothing unless the local API answered the capability probe. */
export function StartRunForm({ compact = false }: StartRunFormProps) {
  const { available, state, submit } = useStartRun();
  const [url, setUrl] = useState("");
  const [ownershipConfirmed, setOwnershipConfirmed] = useState(false);

  if (!available) return null;

  const submitting = state.kind === "submitting";
  const requiresOwnership = targetModeForInput(url) === "public";
  const ownershipMissing = requiresOwnership && !ownershipConfirmed;
  const canSubmit = url.trim() !== "" && state.kind !== "submitting" && state.kind !== "started" && !ownershipMissing;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    void submit({ url, ownershipConfirmed });
  };

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Start a run"
      className={`mx-auto flex w-full flex-col text-left ${compact ? "max-w-sm gap-2" : "max-w-md gap-2.5"}`}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Input
          className="min-w-0 flex-1"
          label="App URL"
          mono
          size={compact ? "sm" : "md"}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://staging.example.com"
          disabled={submitting}
        />
        <Button
          type="submit"
          variant="primary"
          size={compact ? "sm" : "md"}
          loading={submitting}
          disabled={!canSubmit}
          className="w-full sm:w-auto"
        >
          Run
        </Button>
      </div>
      {requiresOwnership ? (
        <Checkbox
          checked={ownershipConfirmed}
          onChange={setOwnershipConfirmed}
          disabled={submitting}
          label="I own this site or have permission to test it"
          description="Public sites run report-only and read-only."
        />
      ) : null}
      <div role="status" aria-live="polite" className="min-h-4 font-sans text-sm">
        {state.kind === "error" ? <span className="text-danger">{state.message}</span> : null}
        {state.kind === "started" ? <span className="text-success">Run started — waiting for it to appear…</span> : null}
        {state.kind !== "error" && state.kind !== "started" && ownershipMissing ? (
          <span className="text-tertiary">{OWNERSHIP_REQUIRED_MESSAGE}</span>
        ) : null}
      </div>
    </form>
  );
}
