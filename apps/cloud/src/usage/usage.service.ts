import type {
  GithubIdentity,
  PlanLimits,
  PlanTier,
  PlansConfig,
  QuotaKind,
  UsageCounter,
  UsagePeriod,
  UsageSummary,
} from "@sentra/contracts";
import type { UsageRepository } from "./usage.repository";

export interface UsageServiceParams {
  repository: UsageRepository;
  plans: PlansConfig;
  now: () => Date;
}

export interface PeriodOfParams {
  date: Date;
}

export interface OwnerIdParams {
  ownerId: string;
}

export interface IdentityParams {
  identity: GithubIdentity;
}

export interface ChargeAiParams {
  identity: GithubIdentity;
  inputTokens: number;
  outputTokens: number;
}

export type RunQuotaKind = Extract<QuotaKind, "runs" | "private-repos">;
export type AiQuotaKind = Extract<QuotaKind, "ai-calls" | "ai-tokens">;

export type StartRunResult =
  | { status: "granted"; limits: PlanLimits; usage: UsageSummary }
  | { status: "over-quota"; quota: RunQuotaKind; message: string; usage: UsageSummary };

export type AiBudgetResult =
  | { status: "allowed" }
  | { status: "over-quota"; quota: AiQuotaKind; message: string; usage: UsageSummary };

interface RunExclusiveParams<Result> {
  ownerId: string;
  task: () => Result;
}

interface CounterForParams {
  ownerId: string;
  period: UsagePeriod;
  ownerLogin: string;
}

interface SummaryFromParams {
  plan: PlanTier;
  period: UsagePeriod;
  counter: UsageCounter;
}

/**
 * Per-owner quota decisions and counter mutation. Every mutation for one owner runs through a
 * promise chain, so concurrent requests cannot read the same counter and overwrite each other.
 */
export class UsageService {
  private readonly repository: UsageRepository;
  private readonly plans: PlansConfig;
  private readonly now: () => Date;
  private readonly ownerQueues = new Map<string, Promise<void>>();

  constructor({ repository, plans, now }: UsageServiceParams) {
    this.repository = repository;
    this.plans = plans;
    this.now = now;
  }

  periodOf({ date }: PeriodOfParams): UsagePeriod {
    const month = String(date.getUTCMonth() + 1).padStart(2, "0");
    return `${date.getUTCFullYear()}-${month}`;
  }

  planFor({ ownerId }: OwnerIdParams): PlanTier {
    return this.repository.readPlanAssignments()[ownerId] ?? "free";
  }

  async summary({ identity }: IdentityParams): Promise<UsageSummary> {
    const ownerId = identity.repositoryOwnerId;
    const plan = this.planFor({ ownerId });
    const period = this.periodOf({ date: this.now() });
    const counter = this.counterFor({ ownerId, period, ownerLogin: identity.repositoryOwner });
    return this.summaryFrom({ plan, period, counter });
  }

  startRun({ identity }: IdentityParams): Promise<StartRunResult> {
    const ownerId = identity.repositoryOwnerId;
    return this.runExclusive({
      ownerId,
      task: (): StartRunResult => {
        const plan = this.planFor({ ownerId });
        const limits = this.plans.tiers[plan];
        const period = this.periodOf({ date: this.now() });
        const counter = this.counterFor({ ownerId, period, ownerLogin: identity.repositoryOwner });
        const tracksPrivateRepository =
          identity.repositoryVisibility === "private" || identity.repositoryVisibility === "internal";
        const alreadyTracked = counter.privateRepositoryIds.includes(identity.repositoryId);

        if (
          tracksPrivateRepository &&
          !alreadyTracked &&
          limits.privateRepos !== null &&
          counter.privateRepositoryIds.length >= limits.privateRepos
        ) {
          return {
            status: "over-quota",
            quota: "private-repos",
            message: `Private repository limit reached (${counter.privateRepositoryIds.length} of ${limits.privateRepos} on ${plan}).`,
            usage: this.summaryFrom({ plan, period, counter }),
          };
        }

        if (limits.runsPerMonth !== null && counter.runs >= limits.runsPerMonth) {
          return {
            status: "over-quota",
            quota: "runs",
            message: `Monthly run limit reached (${counter.runs} of ${limits.runsPerMonth} ${plan} runs).`,
            usage: this.summaryFrom({ plan, period, counter }),
          };
        }

        const nextCounter: UsageCounter = {
          ...counter,
          ownerLogin: identity.repositoryOwner,
          runs: counter.runs + 1,
          privateRepositoryIds:
            tracksPrivateRepository && !alreadyTracked
              ? [...counter.privateRepositoryIds, identity.repositoryId]
              : counter.privateRepositoryIds,
        };
        this.repository.writeCounter({ counter: nextCounter });
        return { status: "granted", limits, usage: this.summaryFrom({ plan, period, counter: nextCounter }) };
      },
    });
  }

  async checkAiBudget({ identity }: IdentityParams): Promise<AiBudgetResult> {
    const ownerId = identity.repositoryOwnerId;
    const plan = this.planFor({ ownerId });
    const limits = this.plans.tiers[plan];
    const period = this.periodOf({ date: this.now() });
    const counter = this.counterFor({ ownerId, period, ownerLogin: identity.repositoryOwner });
    const usage = this.summaryFrom({ plan, period, counter });

    if (limits.aiCallsPerMonth !== null && counter.aiCalls >= limits.aiCallsPerMonth) {
      return { status: "over-quota", quota: "ai-calls", message: `Monthly AI budget used up on ${plan}.`, usage };
    }
    const tokensUsed = counter.aiInputTokens + counter.aiOutputTokens;
    if (limits.aiTokensPerMonth !== null && tokensUsed >= limits.aiTokensPerMonth) {
      return { status: "over-quota", quota: "ai-tokens", message: `Monthly AI budget used up on ${plan}.`, usage };
    }
    return { status: "allowed" };
  }

  chargeAi({ identity, inputTokens, outputTokens }: ChargeAiParams): Promise<void> {
    return this.runExclusive({
      ownerId: identity.repositoryOwnerId,
      task: (): void => {
        const period = this.periodOf({ date: this.now() });
        const counter = this.counterFor({
          ownerId: identity.repositoryOwnerId,
          period,
          ownerLogin: identity.repositoryOwner,
        });
        this.repository.writeCounter({
          counter: {
            ...counter,
            ownerLogin: identity.repositoryOwner,
            aiCalls: counter.aiCalls + 1,
            aiInputTokens: counter.aiInputTokens + inputTokens,
            aiOutputTokens: counter.aiOutputTokens + outputTokens,
          },
        });
      },
    });
  }

  private counterFor({ ownerId, period, ownerLogin }: CounterForParams): UsageCounter {
    return (
      this.repository.readCounter({ ownerId, period }) ?? {
        ownerId,
        ownerLogin,
        period,
        runs: 0,
        aiCalls: 0,
        aiInputTokens: 0,
        aiOutputTokens: 0,
        privateRepositoryIds: [],
      }
    );
  }

  private summaryFrom({ plan, period, counter }: SummaryFromParams): UsageSummary {
    const limits = this.plans.tiers[plan];
    return {
      plan,
      period,
      runsUsed: counter.runs,
      runsLimit: limits.runsPerMonth,
      aiCallsUsed: counter.aiCalls,
      aiCallsLimit: limits.aiCallsPerMonth,
      aiTokensUsed: counter.aiInputTokens + counter.aiOutputTokens,
      aiTokensLimit: limits.aiTokensPerMonth,
      privateReposUsed: counter.privateRepositoryIds.length,
      privateReposLimit: limits.privateRepos,
      upgradeUrl: this.plans.upgradeUrl,
    };
  }

  private runExclusive<Result>({ ownerId, task }: RunExclusiveParams<Result>): Promise<Result> {
    const previous = this.ownerQueues.get(ownerId) ?? Promise.resolve();
    const result = previous.then(() => task());
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.ownerQueues.set(ownerId, settled);
    void settled.then(() => {
      if (this.ownerQueues.get(ownerId) === settled) {
        this.ownerQueues.delete(ownerId);
      }
    });
    return result;
  }
}
