import type { CommentReplyModel, PrCommentModel, PrHealedCheck, PrProblem, UsageSummary } from "@sentra/contracts";
import { CUSTOMER_TYPE_LABELS } from "@sentra/contracts";

/**
 * Markdown rendering of the one PR summary comment and of the `@sentra` reply comments.
 * Every string that comes from page content, model output or a PR comment is data: it is
 * escaped and can never become a command, a mention or a link of its own.
 */

/** Hidden marker that lets the CLI find its one summary comment. First line of every summary body. */
export const SUMMARY_MARKER = "<!-- sentra:pr-summary -->";

const MAX_BODY_CHARS = 60_000;
const MAX_ROUTES_PER_LIST = 30;
const MAX_HEALED_CHECKS_PER_LIST = 10;
const MAX_HEALED_KEY_CHARS = 80;
const MAX_HEALED_TARGET_CHARS = 120;
const ZERO_WIDTH_SPACE = "\u200b";
const FIX_HINT =
  "Fix with your own tool: run /sentra in Claude Code, or paste a problem into Codex or Cursor.";
const DISCLOSURE =
  "Sentra sends page text and failed-check details to Sentra Cloud and its AI provider (DeepSeek) when AI is on. Source code is not sent. Results are deleted after the retention period.";
const HELP_COMMANDS = [
  "`@sentra test`",
  "`@sentra test <flow> on <customer type>`",
  "`@sentra retest`",
  "`@sentra explain <problem>`",
  "`@sentra what did you test?`",
];
const REPLY_KINDS_WITH_USAGE: readonly CommentReplyModel["kind"][] = [
  "test-result",
  "explain",
  "explanation",
  "coverage",
  "help",
];

export interface RenderSummaryCommentInput {
  model: PrCommentModel;
}

export interface RenderReplyCommentInput {
  model: CommentReplyModel;
  usage: UsageSummary | null;
}

type TestedModel = Extract<PrCommentModel, { status: "tested" }>;
type OverQuotaModel = Extract<PrCommentModel, { status: "over-quota" }>;
type FailedModel = Extract<PrCommentModel, { status: "failed" }>;
type CoverageReply = Extract<CommentReplyModel, { kind: "coverage" }>;
type ExplanationReply = Extract<CommentReplyModel, { kind: "explanation" }>;

/** Escapes untrusted text so it stays text: no HTML, no code span, no mention. */
function escapeUntrusted(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\n+/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll("\\", "\\\\")
    .replaceAll("`", "\\`")
    .replaceAll("@", `@${ZERO_WIDTH_SPACE}`);
}

/** Puts an untrusted value in an inline code span that it cannot break out of. */
function inlineCode(value: string): string {
  const singleLine = value.replace(/\s+/g, " ").replaceAll("`", "'");
  return `\`${singleLine}\``;
}

/** Returns the URL only when it is an http(s) URL, so no other scheme reaches Markdown. */
function normalizeHttpUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Escapes a link destination for Markdown; only called with an http(s) URL. */
function markdownHref(url: string): string {
  return url.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function renderLink(label: string, raw: string | null): string | null {
  const url = raw === null ? null : normalizeHttpUrl(raw);
  return url === null ? null : `[${label}](${markdownHref(url)})`;
}

function countLabel(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/** Shortens untrusted text before it is escaped, so a hostile value cannot blow the line budget. */
function truncateUntrusted(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/**
 * A healed check is a pass with a warning, never a failure. The keys and targets come from the
 * tests and are untrusted: they are escaped like every other key in the comment and the list is
 * capped deterministically so the body stays inside its budget.
 */
function renderHealedLine(healed: readonly PrHealedCheck[]): string | null {
  if (healed.length === 0) {
    return null;
  }
  const visible = healed.slice(0, MAX_HEALED_CHECKS_PER_LIST);
  const tests = visible.map(
    (check) =>
      `${inlineCode(truncateUntrusted(check.scenarioKey, MAX_HEALED_KEY_CHARS))} (${inlineCode(truncateUntrusted(check.target, MAX_HEALED_TARGET_CHARS))})`,
  );
  const hidden = healed.length - visible.length;
  const more =
    hidden === 0 ? "" : ` ${hidden} more healed ${hidden === 1 ? "check is" : "checks are"} listed on the dashboard.`;
  const noun = healed.length === 1 ? "this test" : "these tests";
  return `${countLabel(healed.length, "check")} passed only after self-healing: update ${noun}: ${tests.join(", ")}.${more}`;
}

function renderUsageLine(usage: UsageSummary): string {
  if (usage.runsLimit === null) {
    return `${usage.runsUsed} runs used this month (${usage.plan}, fair use)`;
  }
  return `${usage.runsUsed} of ${usage.runsLimit} ${usage.plan} runs used this month`;
}

function renderFooter(): string {
  return `<sub>${DISCLOSURE}</sub>`;
}

function joinDocument(blocks: string[]): string {
  return blocks.filter((block) => block.length > 0).join("\n\n");
}

function renderHeadline(model: TestedModel): string {
  if (model.problemCount > 0) {
    return `### Sentra: Tested as ${countLabel(model.customerTypesTested, "customer type")}: ${countLabel(model.checks, "check")}, ${countLabel(model.problemCount, "problem")}`;
  }
  return "### Sentra: No problems found";
}

function renderProblem(problem: PrProblem, position: number): string {
  const label = CUSTOMER_TYPE_LABELS[problem.customerType];
  return [
    `${position}. **${escapeUntrusted(problem.title)}**`,
    `   As a ${label}: ${escapeUntrusted(problem.whatHappened)} Expected: ${escapeUntrusted(problem.expected)}`,
    `   ${inlineCode(problem.scenarioKey)}`,
  ].join("\n");
}

function renderTestedLinks(model: TestedModel): string | null {
  const links = [
    renderLink("Replay video", model.replayUrl),
    renderLink("Dashboard", model.dashboardUrl),
    renderLink("Report", model.reportUrl),
  ].filter((link): link is string => link !== null);
  return links.length > 0 ? links.join(" · ") : null;
}

function renderCommonTail(model: PrCommentModel): string[] {
  const blocks = [`Commit ${model.commitSha.slice(0, 7)}`];
  if (model.usage !== null) {
    blocks.push(renderUsageLine(model.usage));
  }
  blocks.push(FIX_HINT, renderFooter());
  return blocks;
}

interface AssembleTestedInput {
  model: TestedModel;
  keepProblems: number;
  includeMarker: boolean;
}

function assembleTestedSummary({ model, keepProblems, includeMarker }: AssembleTestedInput): string {
  const blocks: string[] = includeMarker ? [SUMMARY_MARKER] : [];
  blocks.push(renderHeadline(model));

  if (model.problemCount === 0) {
    blocks.push(
      `Tested as ${countLabel(model.customerTypesTested, "customer type")}: ${countLabel(model.checks, "check")}.`,
    );
    if (model.testedProfiles.length > 0) {
      blocks.push(`Customer types: ${model.testedProfiles.map((profile) => CUSTOMER_TYPE_LABELS[profile]).join(", ")}.`);
    }
  } else if (keepProblems > 0) {
    blocks.push(
      model.problems
        .slice(0, keepProblems)
        .map((problem, index) => renderProblem(problem, index + 1))
        .join("\n"),
    );
  }

  const dropped = Math.max(0, model.problemCount - keepProblems);
  if (model.problemCount > 0 && dropped > 0) {
    blocks.push(`…and ${dropped} more ${dropped === 1 ? "problem" : "problems"} on the dashboard.`);
  }

  const healedLine = renderHealedLine(model.healed ?? []);
  if (healedLine !== null) {
    blocks.push(healedLine);
  }

  if (model.resolvedSinceLastRun.length > 0) {
    blocks.push(`Fixed since the last run: ${model.resolvedSinceLastRun.map(inlineCode).join(", ")}`);
  }
  if (model.droppedProfiles.length > 0) {
    blocks.push(`Not tested on your plan: ${model.droppedProfiles.map((profile) => CUSTOMER_TYPE_LABELS[profile]).join(", ")}.`);
  }
  if (model.aiNote !== null) {
    blocks.push(`AI exploration skipped: ${escapeUntrusted(model.aiNote)}`);
  }

  const links = renderTestedLinks(model);
  if (links !== null) {
    blocks.push(links);
  }
  blocks.push(...renderCommonTail(model));
  return joinDocument(blocks);
}

function assembleOverQuotaSummary(model: OverQuotaModel, includeMarker: boolean): string {
  const blocks: string[] = includeMarker ? [SUMMARY_MARKER] : [];
  blocks.push("### Sentra did not test this push", escapeUntrusted(model.message));
  const upgradeUrl = normalizeHttpUrl(model.upgradeUrl);
  blocks.push(upgradeUrl === null ? `Upgrade: ${inlineCode(model.upgradeUrl)}` : `Upgrade: ${upgradeUrl}`);
  blocks.push(...renderCommonTail(model));
  return joinDocument(blocks);
}

function assembleFailedSummary(model: FailedModel, includeMarker: boolean): string {
  const blocks: string[] = includeMarker ? [SUMMARY_MARKER] : [];
  blocks.push("### Sentra could not finish", escapeUntrusted(model.reason));
  blocks.push(...renderCommonTail(model));
  return joinDocument(blocks);
}

function renderSummaryBody(model: PrCommentModel, includeMarker: boolean): string {
  switch (model.status) {
    case "tested": {
      let keepProblems = model.problems.length;
      for (;;) {
        const body = assembleTestedSummary({ model, keepProblems, includeMarker });
        if (body.length <= MAX_BODY_CHARS || keepProblems === 0) {
          return body;
        }
        keepProblems -= 1;
      }
    }
    case "over-quota":
      return assembleOverQuotaSummary(model, includeMarker);
    case "failed":
      return assembleFailedSummary(model, includeMarker);
  }
}

/** The one summary comment body: hidden marker first, then the report. */
export function renderSummaryComment({ model }: RenderSummaryCommentInput): string {
  return renderSummaryBody(model, true);
}

function renderMention(author: string): string {
  const login = author.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 39);
  return login.length > 0 ? `@${login}` : escapeUntrusted(author);
}

function renderSteps(steps: string[]): string {
  return ["Steps to reproduce:", "", ...steps.map((step, index) => `${index + 1}. ${escapeUntrusted(step)}`)].join(
    "\n",
  );
}

function renderExplanationReply(model: ExplanationReply): string[] {
  const blocks = [escapeUntrusted(model.explanation), renderSteps(model.reproSteps)];
  const dashboard = model.dashboardUrl === null ? null : renderLink("Dashboard", model.dashboardUrl);
  if (dashboard !== null) {
    blocks.push(dashboard);
  }
  return blocks;
}

function renderRouteList(title: string, routes: string[]): string {
  const visible = routes.slice(0, MAX_ROUTES_PER_LIST);
  const lines = [`${title} (${routes.length})`, ...visible.map((route) => `- ${inlineCode(route)}`)];
  const hidden = routes.length - visible.length;
  if (hidden > 0) {
    lines.push(`…and ${hidden} more`);
  }
  return lines.join("\n");
}

function renderCoverageReply(model: CoverageReply): string[] {
  const blocks = [
    renderRouteList("Tested pages", model.coverage.testedRoutes),
    renderRouteList("Not tested", model.coverage.untestedRoutes),
  ];
  if (model.coverage.testedScenarioIds.length > 0) {
    blocks.push(`Tested scenarios: ${model.coverage.testedScenarioIds.map(inlineCode).join(", ")}`);
  }
  const dashboard = model.dashboardUrl === null ? null : renderLink("Dashboard", model.dashboardUrl);
  if (dashboard !== null) {
    blocks.push(dashboard);
  }
  return blocks;
}

function renderReplyVariant(model: CommentReplyModel): string[] {
  switch (model.kind) {
    case "test-result":
      return [renderSummaryBody(model.result, false)];
    case "explain":
      return [`Looking up an explanation for ${inlineCode(model.problemRef)}.`];
    case "explanation":
      return renderExplanationReply(model);
    case "coverage":
      return renderCoverageReply(model);
    case "no-previous-run":
      return ["No Sentra run on this pull request yet. Comment `@sentra test` first."];
    case "help":
      return [escapeUntrusted(model.reason), HELP_COMMANDS.map((command) => `- ${command}`).join("\n")];
    case "not-allowed":
      return ["Only repository owners, members and collaborators can use `@sentra`."];
    case "fork-skipped":
      return ["Sentra does not run `@sentra` commands on pull requests from forks."];
  }
}

/** A reply to one `@sentra` comment: quoted command, mention of the author, then the answer. */
export function renderReplyComment({ model, usage }: RenderReplyCommentInput): string {
  const blocks: string[] = [`> ${escapeUntrusted(model.commandText)}`, renderMention(model.author)];
  blocks.push(...renderReplyVariant(model));
  if (usage !== null && REPLY_KINDS_WITH_USAGE.includes(model.kind)) {
    blocks.push(renderUsageLine(usage));
  }
  return joinDocument(blocks);
}
