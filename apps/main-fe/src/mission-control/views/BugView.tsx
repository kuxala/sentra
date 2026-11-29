import type { ReactNode } from "react";
import { AgentChip } from "../../components/ui/AgentChip";
import { Button } from "../../components/ui/Button";
import { CodeDiff } from "../../components/ui/CodeDiff";
import { Icon } from "../../components/ui/Icon";
import { SeverityBadge } from "../../components/ui/SeverityBadge";
import { AgentScreen } from "../screens/AgentScreen";
import { SimScreen } from "../screens/SimScreen";
import { clock, findAgent, findFinding, stageOf } from "../sim";
import type { Finding } from "../types";

export interface BugViewProps {
  t: number;
  findingId: string;
  simulated: boolean;
  onAgent: (agentId: string) => void;
}

interface SectionProps {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}

interface LifecycleLineProps {
  finding: Finding;
  stage: number;
  time: number;
}

const STAGE_LABELS = ["Discovered", "Reproduced", "Fix proposed", "Retested", "Verified"];
const VERIFIED_STAGE = 4;

const FIX_SUMMARY: Record<string, string> = {
  "BUG-12": "Wrap applyCoupon in a per-cart lock, reject a second coupon with 409 and clamp the total at $0.00.",
  "SEC-03": "Apply requireAdmin to every route under /admin instead of the index route only.",
};

/** A report section: label on the left, content on the right; stacks on narrow screens. */
function Section({ title, aside, children }: SectionProps) {
  return (
    <section className="grid gap-3 border-t border-subtle py-7 md:grid-cols-[148px_minmax(0,1fr)] md:gap-8">
      <div className="flex items-baseline justify-between gap-2 md:flex-col md:justify-start">
        <h2 className="m-0 text-sm font-medium text-tertiary">{title}</h2>
        {aside}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** Where the finding is in its lifecycle, as one line of text. */
function LifecycleLine({ finding, stage, time }: LifecycleLineProps) {
  return (
    <ol className="m-0 flex list-none flex-wrap items-center gap-x-2 gap-y-1 p-0 text-sm">
      {STAGE_LABELS.map((label, index) => {
        const at = finding.stages[index];
        const reached = index <= stage && at !== undefined && at <= time;
        const current = index === stage;
        return (
          <li key={label} className="inline-flex items-center gap-2">
            {index > 0 ? <span className={reached ? "text-tertiary" : "text-disabled"}>—</span> : null}
            <span className={current ? "font-medium text-primary" : reached ? "text-secondary" : "text-disabled"}>{label}</span>
            {reached && at !== undefined ? <span className="font-mono text-2xs text-tertiary">{clock(at)}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function looksLikeRequest(step: string): boolean {
  return /^(GET|POST|PATCH|PUT|DELETE)\b/.test(step);
}

/** One finding as a plain report: what broke, the evidence, how to reproduce it, the fix and its verification. */
export function BugView({ t, findingId, simulated, onAgent }: BugViewProps) {
  const finding = findFinding(findingId);
  const stage = Math.max(0, stageOf(finding, t));
  const agent = findAgent(finding.agentId);
  const evidenceTime = agent.start + (agent.dur / agent.actions.length) * 3.2;
  const verified = stage >= VERIFIED_STAGE;
  const fixReady = finding.diff !== undefined && stage >= 2;
  const checks = finding.checks && stage >= 3 ? finding.checks : null;

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <article className="mx-auto flex max-w-[920px] flex-col px-6 pt-10 pb-20">
        <header className="flex flex-col gap-4 pb-8">
          <div className="flex items-center gap-2.5">
            <SeverityBadge level={finding.sev} untriaged={finding.untriaged} />
            <span className="font-mono text-sm text-tertiary">{finding.id}</span>
            <span className="flex-1" />
            <span
              className={`inline-flex items-center gap-1.5 text-sm font-medium ${verified ? "text-success" : "text-secondary"}`}
            >
              <Icon name={verified ? "shield-check" : "circle-check"} size={13} />
              {verified ? "Fix verified" : STAGE_LABELS[stage]}
            </span>
          </div>
          <h1 className="m-0 text-2xl leading-tight font-semibold tracking-tight text-primary">{finding.title}</h1>
          <p className="m-0 max-w-[68ch] text-md leading-relaxed text-secondary">{finding.desc}</p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-tertiary">
            <span className="font-mono text-primary">{finding.location}</span>
            <span>·</span>
            Found by
            <button
              type="button"
              onClick={() => onAgent(finding.agentId)}
              className="cursor-pointer rounded-xs focus-visible:shadow-focus"
            >
              <AgentChip agent={finding.agent} id={finding.agentId} size="sm" />
            </button>
            at {clock(finding.stages[0] ?? 0)}
          </div>
          <LifecycleLine finding={finding} stage={stage} time={t} />
        </header>

        <Section title="Result">
          <dl className="m-0 grid grid-cols-[80px_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-md">
            <dt className="text-tertiary">Expected</dt>
            <dd className="m-0 text-primary">{finding.expected}</dd>
            <dt className="text-tertiary">Actual</dt>
            <dd className="m-0 font-medium text-danger">{finding.actual}</dd>
          </dl>
        </Section>

        <Section title="Evidence" aside={<span className="font-mono text-2xs text-tertiary">{clock(finding.stages[0] ?? 0)}</span>}>
          <div className="flex flex-col gap-3">
            <AgentScreen
              agent={agent.key}
              id={agent.id}
              name="Recording"
              aspect="16 / 8"
              url={agent.url}
              platform={agent.platform}
              status="done"
              action={agent.actions[Math.min(3, agent.actions.length - 1)]}
              elapsed={null}
            >
              <SimScreen agent={{ ...agent, screenshotUrl: finding.screenshotUrl ?? agent.screenshotUrl }} time={evidenceTime} />
            </AgentScreen>
            {simulated ? (
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="ghost" icon="play">
                  Replay · 0:14
                </Button>
                <Button size="sm" variant="ghost" icon="file-down">
                  req_0x3f.har
                </Button>
                <Button size="sm" variant="ghost" icon="scroll-text">
                  Console log
                </Button>
              </div>
            ) : null}
          </div>
        </Section>

        <Section
          title="Reproduce"
          aside={simulated && stage >= 1 ? <span className="text-xs text-life-reproduced">20/20 runs</span> : null}
        >
          <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
            {finding.steps.map((step, index) => {
              const healing = (finding.healedSteps ?? []).find((healed) => healed.stepIndex === index)?.healing;
              return (
                <li key={step} className="grid grid-cols-[24px_minmax(0,1fr)] text-md">
                  <span className="font-mono text-xs leading-[22px] text-tertiary">{index + 1}.</span>
                  <span className={`leading-[22px] text-primary ${looksLikeRequest(step) ? "font-mono text-sm" : ""}`}>{step}</span>
                  {healing ? (
                    <span className="col-start-2 mt-1 flex flex-wrap items-baseline gap-1.5 text-xs text-warning">
                      <Icon name="sparkle" size={12} />
                      <span>
                        Healed by vision: update your test (
                        <span className="font-mono text-secondary">{healing.originalTarget}</span> not found)
                      </span>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </Section>

        <Section title="Fix">
          {fixReady && finding.diff ? (
            <div className="flex flex-col gap-3">
              {simulated && FIX_SUMMARY[finding.id] ? <p className="m-0 text-md leading-relaxed text-secondary">{FIX_SUMMARY[finding.id]}</p> : null}
              <CodeDiff file={finding.file} lines={finding.diff} />
              <div className="flex flex-wrap items-center gap-2">
                {simulated ? (
                  <Button size="sm" variant={verified ? "primary" : "secondary"} icon="git-pull-request" disabled={!verified}>
                    {verified ? "Open pull request" : "Pull request after verification"}
                  </Button>
                ) : null}
                {simulated ? (
                  <Button size="sm" variant="ghost" icon="copy">
                    Copy patch
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <p className="m-0 text-md text-tertiary">
              {stage < 1 ? "Waiting for the bug to be reproduced." : "No fix proposed for this finding yet."}
            </p>
          )}
        </Section>

        <Section title="Verification">
          {checks ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {checks.map((check, index) => {
                const passed = verified || index < 2;
                return (
                  <li key={check.name} className="flex items-center gap-3 border-b border-subtle py-2.5 text-md last:border-b-0">
                    {passed ? (
                      <Icon name="circle-check" size={14} className="text-success" />
                    ) : (
                      <span className="size-3.5 animate-spin-mc rounded-full border-[1.5px] border-info border-r-transparent" />
                    )}
                    <span className="flex-1 text-primary">{check.name}</span>
                    <span className="font-mono text-xs text-tertiary">{check.agentId}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="m-0 text-md text-tertiary">Starts once a fix is proposed.</p>
          )}
        </Section>
      </article>
    </div>
  );
}
