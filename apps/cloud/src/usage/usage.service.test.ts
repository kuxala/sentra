import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, before, beforeEach, describe, it } from "node:test";
import { PlansConfigSchema, UsageCounterSchema } from "@sentra/contracts";
import type { GithubIdentity, PlanTier, PlansConfig } from "@sentra/contracts";
import { UsageRepository } from "./usage.repository";
import { UsageService } from "./usage.service";
import type { AiBudgetResult, StartRunResult } from "./usage.service";

const OWNER_ID = "42";
const PERIOD = "2026-11";
const PLANS_URL = new URL("../../config/plans.json", import.meta.url);

let plans: PlansConfig;
let dataDir: string;
let repository: UsageRepository;
let clock: Date;

before(async () => {
  const text = await readFile(PLANS_URL, "utf8");
  plans = PlansConfigSchema.parse(JSON.parse(text));
});

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "sentra-cloud-usage-"));
  repository = new UsageRepository({ dataDir });
  clock = new Date("2026-11-15T12:00:00.000Z");
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

function createService(): UsageService {
  return new UsageService({ repository, plans, now: () => clock });
}

function identity(overrides: Partial<GithubIdentity> = {}): GithubIdentity {
  return {
    repository: "sentra/app",
    repositoryId: "1001",
    repositoryOwner: "sentra",
    repositoryOwnerId: OWNER_ID,
    repositoryVisibility: "public",
    ref: "refs/heads/main",
    sha: "a".repeat(40),
    eventName: "push",
    workflowRunId: "9001",
    actor: "sentra-user",
    ...overrides,
  };
}

function limitOf(value: number | null): number {
  if (value === null) throw new Error("expected a fixed plan limit");
  return value;
}

function expectGranted(result: StartRunResult): Extract<StartRunResult, { status: "granted" }> {
  if (result.status !== "granted") throw new Error(`expected granted, got ${result.status}: ${result.message}`);
  return result;
}

function expectOverQuota(result: StartRunResult): Extract<StartRunResult, { status: "over-quota" }> {
  if (result.status !== "over-quota") throw new Error("expected over-quota");
  return result;
}

function expectBlocked(result: AiBudgetResult): Extract<AiBudgetResult, { status: "over-quota" }> {
  if (result.status !== "over-quota") throw new Error("expected an AI budget block");
  return result;
}

async function assignPlan({ ownerId, tier }: { ownerId: string; tier: PlanTier }): Promise<void> {
  await writeFile(join(dataDir, "accounts.json"), JSON.stringify({ [ownerId]: tier }), "utf8");
}

describe("UsageService run quota", () => {
  it("grants the 50th free run and refuses the 51st", async () => {
    const service = createService();
    const runLimit = limitOf(plans.tiers.free.runsPerMonth);
    assert.equal(runLimit, 50);

    for (let index = 0; index < runLimit; index += 1) {
      expectGranted(await service.startRun({ identity: identity() }));
    }

    const refused = expectOverQuota(await service.startRun({ identity: identity() }));
    assert.equal(refused.quota, "runs");
    assert.equal(refused.message, "Monthly run limit reached (50 of 50 free runs).");
    assert.equal(refused.usage.runsUsed, 50);
    assert.equal(refused.usage.plan, "free");
  });

  it("resets the count in a new UTC month", async () => {
    const service = createService();
    const runLimit = limitOf(plans.tiers.free.runsPerMonth);
    for (let index = 0; index < runLimit; index += 1) {
      expectGranted(await service.startRun({ identity: identity() }));
    }
    expectOverQuota(await service.startRun({ identity: identity() }));

    clock = new Date("2026-12-01T00:00:00.000Z");
    const granted = expectGranted(await service.startRun({ identity: identity() }));

    assert.equal(granted.usage.period, "2026-12");
    assert.equal(granted.usage.runsUsed, 1);
    assert.equal(repository.readCounter({ ownerId: OWNER_ID, period: PERIOD })?.runs, runLimit);
    assert.equal(repository.readCounter({ ownerId: OWNER_ID, period: "2026-12" })?.runs, 1);
  });

  it("raises the run limit for an owner assigned to pro", async () => {
    await assignPlan({ ownerId: OWNER_ID, tier: "pro" });
    const service = createService();
    const freeLimit = limitOf(plans.tiers.free.runsPerMonth);

    for (let index = 0; index < freeLimit + 1; index += 1) {
      expectGranted(await service.startRun({ identity: identity() }));
    }
    const summary = await service.summary({ identity: identity() });

    assert.equal(summary.plan, "pro");
    assert.equal(summary.runsLimit, limitOf(plans.tiers.pro.runsPerMonth));
    assert.equal(summary.runsUsed, freeLimit + 1);
  });

  it("serializes 20 concurrent starts so exactly 20 runs reach disk", async () => {
    const service = createService();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => service.startRun({ identity: identity() })),
    );

    assert.equal(results.filter((result) => result.status === "granted").length, 20);
    const onDisk = UsageCounterSchema.parse(
      JSON.parse(await readFile(join(dataDir, "usage", OWNER_ID, `${PERIOD}.json`), "utf8")),
    );
    assert.equal(onDisk.runs, 20);
    assert.equal(onDisk.ownerLogin, "sentra");
  });
});

describe("UsageService private repositories", () => {
  it("refuses a second private repository beyond the allowance but accepts the first again", async () => {
    const service = createService();
    const privateLimit = limitOf(plans.tiers.free.privateRepos);
    assert.equal(privateLimit, 1);

    const first = expectGranted(
      await service.startRun({ identity: identity({ repositoryId: "2001", repositoryVisibility: "private" }) }),
    );
    assert.equal(first.usage.privateReposUsed, 1);

    const second = expectOverQuota(
      await service.startRun({ identity: identity({ repositoryId: "2002", repositoryVisibility: "private" }) }),
    );
    assert.equal(second.quota, "private-repos");
    assert.equal(second.message, "Private repository limit reached (1 of 1 on free).");
    assert.equal(second.usage.privateReposUsed, 1);
    assert.equal(second.usage.runsUsed, 1);

    const repeat = expectGranted(
      await service.startRun({ identity: identity({ repositoryId: "2001", repositoryVisibility: "private" }) }),
    );
    assert.equal(repeat.usage.privateReposUsed, 1);
    assert.equal(repeat.usage.runsUsed, 2);
  });

  it("counts internal repositories as private", async () => {
    const service = createService();
    expectGranted(await service.startRun({ identity: identity({ repositoryId: "2101", repositoryVisibility: "internal" }) }));

    const blocked = expectOverQuota(
      await service.startRun({ identity: identity({ repositoryId: "2102", repositoryVisibility: "internal" }) }),
    );
    assert.equal(blocked.quota, "private-repos");
  });

  it("never counts a public repository toward the private allowance", async () => {
    const service = createService();
    const privateLimit = limitOf(plans.tiers.free.privateRepos);
    assert.equal(privateLimit, 1);

    expectGranted(await service.startRun({ identity: identity({ repositoryId: "2201" }) }));
    expectGranted(await service.startRun({ identity: identity({ repositoryId: "2202" }) }));

    const summary = await service.summary({ identity: identity({ repositoryId: "2202" }) });
    assert.equal(summary.privateReposUsed, 0);
    const counter = repository.readCounter({ ownerId: OWNER_ID, period: PERIOD });
    assert.deepEqual(counter?.privateRepositoryIds, []);
  });
});

describe("UsageService fair use", () => {
  it("never blocks team runs, private repositories or AI on null limits", async () => {
    await assignPlan({ ownerId: OWNER_ID, tier: "team" });
    const service = createService();
    const freeLimit = limitOf(plans.tiers.free.runsPerMonth);

    for (let index = 0; index < freeLimit + 5; index += 1) {
      expectGranted(await service.startRun({ identity: identity() }));
    }
    for (const repositoryId of ["3001", "3002", "3003"]) {
      expectGranted(await service.startRun({ identity: identity({ repositoryId, repositoryVisibility: "private" }) }));
    }
    await service.chargeAi({ identity: identity(), inputTokens: 40_000_000, outputTokens: 0 });
    const budget = await service.checkAiBudget({ identity: identity() });
    assert.equal(budget.status, "allowed");

    const summary = await service.summary({ identity: identity() });
    assert.equal(summary.plan, "team");
    assert.equal(summary.runsLimit, null);
    assert.equal(summary.privateReposLimit, null);
    assert.equal(summary.aiCallsLimit, null);
    assert.equal(summary.aiTokensLimit, null);
  });
});

describe("UsageService AI budget", () => {
  it("blocks at the AI call limit", async () => {
    const service = createService();
    const callsLimit = limitOf(plans.tiers.free.aiCallsPerMonth);
    assert.equal(callsLimit, 300);

    for (let index = 0; index < callsLimit - 1; index += 1) {
      await service.chargeAi({ identity: identity(), inputTokens: 0, outputTokens: 0 });
    }
    assert.equal((await service.checkAiBudget({ identity: identity() })).status, "allowed");

    await service.chargeAi({ identity: identity(), inputTokens: 0, outputTokens: 0 });
    const blocked = expectBlocked(await service.checkAiBudget({ identity: identity() }));
    assert.equal(blocked.quota, "ai-calls");
    assert.equal(blocked.message, "Monthly AI budget used up on free.");
    assert.equal(blocked.usage.aiCallsUsed, callsLimit);
  });

  it("blocks at the AI token limit on pro", async () => {
    await assignPlan({ ownerId: OWNER_ID, tier: "pro" });
    const service = createService();
    const tokenLimit = limitOf(plans.tiers.pro.aiTokensPerMonth);
    assert.equal(tokenLimit, 25_000_000);

    await service.chargeAi({ identity: identity(), inputTokens: tokenLimit - 1, outputTokens: 0 });
    assert.equal((await service.checkAiBudget({ identity: identity() })).status, "allowed");

    await service.chargeAi({ identity: identity(), inputTokens: 1, outputTokens: 0 });
    const blocked = expectBlocked(await service.checkAiBudget({ identity: identity() }));
    assert.equal(blocked.quota, "ai-tokens");
    assert.equal(blocked.message, "Monthly AI budget used up on pro.");
    assert.equal(blocked.usage.aiTokensUsed, tokenLimit);
  });

  it("counts output tokens toward the AI budget", async () => {
    await assignPlan({ ownerId: OWNER_ID, tier: "pro" });
    const service = createService();
    const tokenLimit = limitOf(plans.tiers.pro.aiTokensPerMonth);

    await service.chargeAi({ identity: identity(), inputTokens: 0, outputTokens: tokenLimit });
    const blocked = expectBlocked(await service.checkAiBudget({ identity: identity() }));
    assert.equal(blocked.quota, "ai-tokens");
    assert.equal(blocked.usage.aiTokensUsed, tokenLimit);
    assert.equal(blocked.usage.aiCallsUsed, 1);
  });
});
