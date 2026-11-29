import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { PrHealedCheck, RunGrant, UsageSummary } from "@sentra/contracts";
import { PrCommentModelSchema } from "@sentra/contracts";
import { GithubClient } from "../github/github-client";
import { renderSummaryComment } from "../github/pr-comment-render";
import { testedCommentModel } from "./ci-run";
import type { CiContext } from "./ci-run";

/**
 * The PR comment model of a finished run, with healed steps read from a fake run folder. No cloud,
 * no app and no runner: `steps.jsonl` is the only input the healing wiring needs.
 */

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const RUN_FOLDER_PREFIX = "sentra-ci-run-";

const usage: UsageSummary = {
  plan: "free",
  period: "2026-11",
  runsUsed: 48,
  runsLimit: 50,
  aiCallsUsed: 12,
  aiCallsLimit: 300,
  aiTokensUsed: 4000,
  aiTokensLimit: 1_500_000,
  privateReposUsed: 1,
  privateReposLimit: 1,
  upgradeUrl: "https://sentra.example/upgrade",
};

const grant: RunGrant = {
  status: "granted",
  cloudRunId: "c0123456789abcdef01234567",
  grantedProfiles: ["desktop-baseline"],
  droppedProfiles: [],
  grantedSlots: 4,
  ai: { allowed: false, reason: "AI not requested" },
  usage,
  expiresAt: "2026-11-29T12:00:00.000Z",
  dashboardUrl: "https://cloud.sentra.example/r/c0123456789abcdef01234567",
  uploadLimits: { maxFileBytes: 1_000_000, maxTotalBytes: 10_000_000, maxFiles: 100 },
};

const context: CiContext = {
  repoRoot: "/repo",
  prNumber: 7,
  headSha: COMMIT,
  trigger: "push",
  idempotencyKey: "1-1-push",
  github: new GithubClient({ token: "dry-run", repository: "owner/repo" }),
};

const analysis = {
  profileIds: ["desktop-baseline" as const],
  checkCount: 4,
  failures: [],
};

const folders: string[] = [];

function fakeRunFolder({ steps }: { steps: readonly unknown[] | null }): string {
  const folder = mkdtempSync(join(tmpdir(), RUN_FOLDER_PREFIX));
  folders.push(folder);
  if (steps !== null) {
    writeFileSync(join(folder, "steps.jsonl"), steps.map((step) => `${JSON.stringify(step)}\n`).join(""), "utf8");
  }
  return folder;
}

function model({ runFolder }: { runFolder: string }) {
  return testedCommentModel({
    context,
    grant,
    analysis,
    problems: [],
    resolvedSinceLastRun: [],
    aiNote: null,
    urls: {
      dashboardUrl: grant.dashboardUrl,
      replayUrl: null,
      reportUrl: null,
    },
    runFolder,
  });
}

const step = {
  runId: "local-101010",
  sessionId: "sess-1",
  agent: "functional",
  engine: "chromium",
  profile: { id: "desktop-baseline", revision: 1, resolvedHash: "hash" },
  scenarioId: "FN-CART",
  executionKey: "FN-CART-DB",
  conditions: [],
  conditionEventIds: [],
  errors: [],
  scenarioKey: "FN-CART-DB",
  purpose: "test",
  attemptId: "FN-CART-DB-a1",
  targetInstance: "dev",
  currentUrl: "http://localhost:5173/cart",
  transportUrl: "http://localhost:5173/cart",
  navigationSucceeded: true,
  stepIndex: 1,
  timestamp: "2026-11-29T10:00:00.000Z",
  actionKind: "click",
  instruction: "Click checkout",
  target: { by: "described", value: "the checkout button" },
  viewport: { width: 1440, height: 900 },
  clickPoint: null,
  modelLabel: null,
  expectationMet: null,
  screenshot: { status: "captured", path: "step1.png" },
  durationMs: 12,
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
  inRepro: false,
  errorText: null,
};

function healedStep({ scenarioKey, target }: PrHealedCheck) {
  return {
    ...step,
    scenarioKey,
    executionKey: scenarioKey,
    healing: {
      outcome: "healed",
      trigger: "click-on",
      originalTarget: target,
      instruction: "",
      clickPoint: { x: 10, y: 20 },
      modelLabel: "ui-venus",
      durationMs: 40,
      note: null,
    },
  };
}

function unavailableStep({ target }: { target: string }) {
  return {
    ...step,
    healing: {
      outcome: "unavailable",
      trigger: "click-on",
      originalTarget: target,
      instruction: "",
      clickPoint: null,
      modelLabel: "none",
      durationMs: 0,
      note: "not installed",
    },
  };
}

after(() => {
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("testedCommentModel healed entries", () => {
  it("lists only steps whose healing outcome is healed", () => {
    const runFolder = fakeRunFolder({
      steps: [
        healedStep({ scenarioKey: "FN-CART-DB", target: "the checkout button" }),
        healedStep({ scenarioKey: "FN-CART-DB", target: "the checkout button" }),
        healedStep({ scenarioKey: "FN-SEARCH-MB", target: "the search field" }),
        unavailableStep({ target: "the coupon field" }),
        { ...step, healing: undefined },
      ],
    });

    const built = model({ runFolder });

    assert.equal(built.status, "tested");
    assert.deepEqual(built.healed, [
      { scenarioKey: "FN-CART-DB", target: "the checkout button" },
      { scenarioKey: "FN-SEARCH-MB", target: "the search field" },
    ]);
    assert.ok(PrCommentModelSchema.safeParse(built).success);
    assert.ok(
      renderSummaryComment({ model: built }).includes(
        "2 checks passed only after self-healing: update these tests: `FN-CART-DB` (`the checkout button`), `FN-SEARCH-MB` (`the search field`).",
      ),
    );
  });

  it("leaves the field absent and the body unchanged when nothing was healed or the log is missing", () => {
    const plain = model({ runFolder: fakeRunFolder({ steps: null }) });
    const onlyUnavailable = model({
      runFolder: fakeRunFolder({ steps: [unavailableStep({ target: "the coupon field" })] }),
    });

    assert.ok(!("healed" in plain));
    assert.ok(!("healed" in onlyUnavailable));
    assert.ok(PrCommentModelSchema.safeParse(plain).success);
    assert.equal(
      renderSummaryComment({ model: onlyUnavailable }),
      renderSummaryComment({ model: plain }),
      "a run with no healed step renders exactly as before",
    );
    assert.doesNotMatch(renderSummaryComment({ model: plain }), /self-healing/);
  });
});
