import type { ConditionTrigger, RelativeRequestMatch } from "@sentra/contracts";

export interface ObservedRequest {
  method: string;
  relativePath: string;
}

interface Watcher {
  trigger: ConditionTrigger;
  callback: () => void;
  fired: boolean;
}

function requestKey({ method, relativePath }: { method: string; relativePath: string }): string {
  return `${method.toUpperCase()} ${relativePath}`;
}

/**
 * Arms conditions from recorded triggers: completed step indexes and request occurrences.
 * Request counts start when the hub is created (after the execution's setup), never at process start.
 * `pending-request` fires when the matching occurrence starts, which is when it is pending.
 */
export class TriggerHub {
  private readonly watchers: Watcher[] = [];
  private readonly requestCounts = new Map<string, number>();
  private completedStepIndex = -1;

  /** Calls `callback` once when the trigger is satisfied; immediately if it already is. */
  onTrigger({ trigger, callback }: { trigger: ConditionTrigger; callback: () => void }): void {
    const watcher: Watcher = { trigger, callback, fired: false };
    this.watchers.push(watcher);
    this.evaluate(watcher);
  }

  stepCompleted(stepIndex: number): void {
    this.completedStepIndex = Math.max(this.completedStepIndex, stepIndex);
    this.evaluateAll();
  }

  requestObserved(request: ObservedRequest): void {
    const key = requestKey(request);
    this.requestCounts.set(key, (this.requestCounts.get(key) ?? 0) + 1);
    this.evaluateAll();
  }

  private evaluateAll(): void {
    for (const watcher of this.watchers) {
      this.evaluate(watcher);
    }
  }

  private evaluate(watcher: Watcher): void {
    if (watcher.fired || !this.isSatisfied(watcher.trigger)) {
      return;
    }
    watcher.fired = true;
    watcher.callback();
  }

  private isSatisfied(trigger: ConditionTrigger): boolean {
    if (trigger.kind === "after-step") {
      return this.completedStepIndex >= trigger.stepIndex;
    }
    return this.occurrencesOf(trigger.match) >= trigger.match.occurrence;
  }

  private occurrencesOf(match: RelativeRequestMatch): number {
    return this.requestCounts.get(requestKey(match)) ?? 0;
  }
}
