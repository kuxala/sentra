import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CommentReplyModel, PrCommentModel, PrHealedCheck, PrProblem, UsageSummary } from "@sentra/contracts";
import { PrCommentModelSchema } from "@sentra/contracts";
import { GithubClient } from "./github-client";
import { SUMMARY_MARKER, renderReplyComment, renderSummaryComment } from "./pr-comment-render";

type TestedModel = Extract<PrCommentModel, { status: "tested" }>;

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const ZERO_WIDTH_SPACE = "\u200b";

const freeUsage: UsageSummary = {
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

const cartProblem: PrProblem = {
  scenarioKey: "FN-CPN-DB",
  customerType: "desktop-baseline",
  title: "Checkout button loses the cart",
  whatHappened: "Clicking Checkout emptied the cart.",
  expected: "The cart keeps its items.",
};

const searchProblem: PrProblem = {
  scenarioKey: "FN-SEARCH-MB",
  customerType: "mobile-layout",
  title: "Search results stay empty",
  whatHappened: "Typing a term left the results list empty.",
  expected: "Matching products are listed.",
};

function testedModel(overrides: Partial<TestedModel> = {}): TestedModel {
  return {
    status: "tested",
    commitSha: COMMIT,
    trigger: "push",
    usage: freeUsage,
    customerTypesTested: 2,
    checks: 40,
    problemCount: 2,
    testedProfiles: ["desktop-baseline", "mobile-layout"],
    droppedProfiles: [],
    problems: [cartProblem, searchProblem],
    resolvedSinceLastRun: [],
    aiNote: null,
    dashboardUrl: "https://cloud.sentra.example/r/cabc",
    replayUrl: "https://cloud.sentra.example/a/cabc/replay/replay.mp4",
    reportUrl: "https://cloud.sentra.example/a/cabc/report/report.html",
    ...overrides,
  };
}

describe("renderSummaryComment", () => {
  it("starts with the marker and renders two problems with the exact headline and usage line", () => {
    const body = renderSummaryComment({ model: testedModel() });

    assert.ok(body.startsWith(`${SUMMARY_MARKER}\n\n`));
    assert.ok(body.includes("### Sentra: Tested as 2 customer types: 40 checks, 2 problems"));
    assert.ok(body.includes("1. **Checkout button loses the cart**"));
    assert.ok(
      body.includes(
        "   As a desktop shopper: Clicking Checkout emptied the cart. Expected: The cart keeps its items.",
      ),
    );
    assert.ok(body.includes("   `FN-CPN-DB`"));
    assert.ok(body.includes("2. **Search results stay empty**"));
    assert.ok(body.includes("As a phone user:"));
    assert.ok(body.includes("48 of 50 free runs used this month"));
    assert.ok(body.includes("Commit 0123456"));
    assert.ok(
      body.includes(
        "[Replay video](https://cloud.sentra.example/a/cabc/replay/replay.mp4) · [Dashboard](https://cloud.sentra.example/r/cabc) · [Report](https://cloud.sentra.example/a/cabc/report/report.html)",
      ),
    );
    assert.ok(
      body.includes("Fix with your own tool: run /sentra in Claude Code, or paste a problem into Codex or Cursor."),
    );
    assert.ok(body.includes("<sub>Sentra sends page text and failed-check details to Sentra Cloud"));
  });

  it("renders no problems found with the tested line and the labels", () => {
    const body = renderSummaryComment({ model: testedModel({ problemCount: 0, problems: [] }) });

    assert.ok(body.includes("### Sentra: No problems found"));
    assert.ok(body.includes("Tested as 2 customer types: 40 checks."));
    assert.ok(body.includes("Customer types: desktop shopper, phone user."));
    assert.ok(!body.includes("Customer types: desktop shopper, phone user, "));
  });

  it("uses singular forms when every count is one", () => {
    const body = renderSummaryComment({
      model: testedModel({
        customerTypesTested: 1,
        checks: 1,
        problemCount: 1,
        problems: [cartProblem],
        testedProfiles: ["desktop-baseline"],
      }),
    });

    assert.ok(body.includes("### Sentra: Tested as 1 customer type: 1 check, 1 problem"));
  });

  it("renders resolved keys, dropped profiles and the AI note", () => {
    const body = renderSummaryComment({
      model: testedModel({
        resolvedSinceLastRun: ["FN-OLD-DB", "FN-CART-DB"],
        droppedProfiles: ["slow-connection"],
        aiNote: 'model "deepseek" unavailable',
      }),
    });

    assert.ok(body.includes("Fixed since the last run: `FN-OLD-DB`, `FN-CART-DB`"));
    assert.ok(body.includes("Not tested on your plan: slow-connection user."));
    assert.ok(body.includes('AI exploration skipped: model "deepseek" unavailable'));
  });

  it("renders over quota with the message and the upgrade link", () => {
    const body = renderSummaryComment({
      model: {
        status: "over-quota",
        commitSha: COMMIT,
        trigger: "push",
        usage: null,
        quota: "runs",
        message: "Monthly run limit reached (50 of 50 free runs).",
        upgradeUrl: "https://sentra.example/upgrade",
      },
    });

    assert.ok(body.startsWith(`${SUMMARY_MARKER}\n\n### Sentra did not test this push`));
    assert.ok(body.includes("Monthly run limit reached (50 of 50 free runs)."));
    assert.ok(body.includes("Upgrade: https://sentra.example/upgrade"));
    assert.ok(!body.includes("runs used this month"));
  });

  it("renders a failed run with the reason", () => {
    const body = renderSummaryComment({
      model: {
        status: "failed",
        commitSha: COMMIT,
        trigger: "push",
        usage: null,
        reason: "The app did not start: port 5173 is in use.",
      },
    });

    assert.ok(body.includes("### Sentra could not finish"));
    assert.ok(body.includes("The app did not start: port 5173 is in use."));
    assert.ok(body.includes("Commit 0123456"));
  });

  it("renders the fair-use usage line when the plan has no run limit", () => {
    const body = renderSummaryComment({
      model: testedModel({ usage: { ...freeUsage, plan: "team", runsUsed: 12, runsLimit: null } }),
    });

    assert.ok(body.includes("12 runs used this month (team, fair use)"));
  });

  it("truncates a body over 60,000 characters by dropping problems from the end", () => {
    const problems: PrProblem[] = Array.from({ length: 400 }, (_, index) => ({
      scenarioKey: `FN-LONG-${index}`,
      customerType: "desktop-baseline",
      title: `Problem number ${index}`,
      whatHappened: "x".repeat(400),
      expected: "y".repeat(300),
    }));
    const body = renderSummaryComment({
      model: testedModel({ problems, problemCount: problems.length }),
    });

    assert.ok(body.length <= 60_000, `body length ${body.length}`);
    const match = body.match(/…and (\d+) more problems on the dashboard\./);
    assert.ok(match !== null);
    assert.ok(Number(match[1]) > 0);
    assert.ok(body.includes("400 problems"));
  });

  it("neutralizes mentions, HTML and code spans from page text", () => {
    const body = renderSummaryComment({
      model: testedModel({
        problemCount: 1,
        problems: [
          {
            ...cartProblem,
            // A backslash immediately before a backtick must not open a code span: the
            // backslash becomes `\\` and the backtick becomes `\``.
            whatHappened: "Cost \\`5, @everyone <script>alert(1)</script> `boom`",
          },
        ],
      }),
    });

    assert.ok(body.includes(`Cost ${["\\", "\\", "\\", "`"].join("")}5`));
    assert.ok(body.includes(`@${ZERO_WIDTH_SPACE}everyone`));
    assert.ok(!body.includes("@everyone"));
    assert.ok(!body.includes("<script>"));
    assert.ok(body.includes("&lt;script>"));
    assert.ok(!body.includes("`boom`"));
  });

  it("never links a URL whose scheme is not http or https", () => {
    const body = renderSummaryComment({
      model: testedModel({
        dashboardUrl: "javascript:alert(1)",
        replayUrl: "data:text/html,hi",
        reportUrl: null,
      }),
    });

    assert.ok(!body.includes("](javascript:"));
    assert.ok(!body.includes("](data:"));
    assert.ok(!body.includes("[Dashboard]"));
  });

  it("renders the healed line after the problems, as a warning and not a failure", () => {
    const body = renderSummaryComment({
      model: testedModel({
        healed: [
          { scenarioKey: "FN-CPN-DB", target: "add to cart" },
          { scenarioKey: "FN-SEARCH-MB", target: "search box" },
        ],
      }),
    });

    const line = "2 checks passed only after self-healing: update these tests: `FN-CPN-DB` (`add to cart`), `FN-SEARCH-MB` (`search box`).";
    assert.ok(body.includes(line));
    assert.ok(body.indexOf(line) > body.indexOf("2. **Search results stay empty**"));
    assert.ok(body.indexOf(line) < body.indexOf("Commit 0123456"));
    assert.ok(!line.includes("failed"));
    assert.ok(!body.match(/^\d+ checks passed[^\n]*$/m)?.[0].includes("failed"));
  });

  it("uses the singular form when one check healed", () => {
    const body = renderSummaryComment({
      model: testedModel({ healed: [{ scenarioKey: "FN-CPN-DB", target: "Checkout" }] }),
    });

    assert.ok(body.includes("1 check passed only after self-healing: update this test: `FN-CPN-DB` (`Checkout`)."));
  });

  it("omits the healed line when healed is absent or empty", () => {
    const absent = renderSummaryComment({ model: testedModel() });
    const empty = renderSummaryComment({ model: testedModel({ healed: [] }) });

    assert.ok(!absent.includes("self-healing"));
    assert.equal(absent, empty);
  });

  it("renders a payload without healed byte for byte as before", () => {
    const body = renderSummaryComment({
      model: testedModel({
        customerTypesTested: 1,
        checks: 1,
        problemCount: 1,
        problems: [cartProblem],
        testedProfiles: ["desktop-baseline"],
        replayUrl: null,
        reportUrl: null,
      }),
    });

    const fixture = [
      SUMMARY_MARKER,
      "### Sentra: Tested as 1 customer type: 1 check, 1 problem",
      "1. **Checkout button loses the cart**\n   As a desktop shopper: Clicking Checkout emptied the cart. Expected: The cart keeps its items.\n   `FN-CPN-DB`",
      "[Dashboard](https://cloud.sentra.example/r/cabc)",
      "Commit 0123456",
      "48 of 50 free runs used this month",
      "Fix with your own tool: run /sentra in Claude Code, or paste a problem into Codex or Cursor.",
      "<sub>Sentra sends page text and failed-check details to Sentra Cloud and its AI provider (DeepSeek) when AI is on. Source code is not sent. Results are deleted after the retention period.</sub>",
    ].join("\n\n");

    assert.equal(body, fixture);
  });

  it("parses old payloads without healed and new payloads with it", () => {
    const old = PrCommentModelSchema.safeParse(testedModel());
    const healed = PrCommentModelSchema.safeParse(
      testedModel({ healed: [{ scenarioKey: "FN-CPN-DB", target: "add to cart" }] }),
    );

    assert.ok(old.success);
    assert.equal(old.success && old.data.status === "tested" ? old.data.healed : undefined, undefined);
    assert.ok(healed.success);
    assert.equal(healed.success && healed.data.status === "tested" ? healed.data.healed?.length : null, 1);
  });

  it("escapes a hostile original target inside a code span", () => {
    const hostileTarget = "`add-to-cart`\n[click](javascript:alert(1)) @everyone <b>x</b>";
    const body = renderSummaryComment({
      model: testedModel({ healed: [{ scenarioKey: "FN-CPN-DB", target: hostileTarget }] }),
    });

    assert.ok(
      body.includes("`'add-to-cart' [click](javascript:alert(1)) @everyone <b>x</b>`"),
      "the target stays on one line, without a backtick it could break out of",
    );
    assert.ok(!body.includes("`add-to-cart`"));
    assert.ok(body.includes("(`'add-to-cart' [click](javascript:alert(1)) @everyone <b>x</b>`)"));
  });

  it("caps many healed checks deterministically and keeps the body inside the budget", () => {
    const healed: PrHealedCheck[] = Array.from({ length: 400 }, (_, index) => ({
      scenarioKey: `FN-HEAL-${index}`,
      target: "x".repeat(200),
    }));
    const body = renderSummaryComment({ model: testedModel({ healed }) });
    const again = renderSummaryComment({ model: testedModel({ healed }) });

    assert.equal(body, again);
    assert.ok(body.length <= 60_000, `body length ${body.length}`);
    assert.ok(body.includes("400 checks passed only after self-healing"));
    assert.ok(body.includes("390 more healed checks are listed on the dashboard."));
    assert.ok(body.includes("`FN-HEAL-0`"));
    assert.ok(!body.includes("FN-HEAL-399"));
  });
});

describe("renderReplyComment", () => {
  const baseReply = { commandText: "@sentra retest", author: "octocat" };

  it("test-result reuses the summary without the marker", () => {
    const body = renderReplyComment({
      model: { ...baseReply, kind: "test-result", result: testedModel() },
      usage: null,
    });

    assert.ok(body.startsWith(`> @${ZERO_WIDTH_SPACE}sentra retest\n\n@octocat\n\n### Sentra: Tested as 2 customer types`));
    assert.ok(!body.includes("sentra:pr-summary"));
    assert.ok(body.includes("48 of 50 free runs used this month"));
  });

  it("test-result appends the supplied usage line at the end", () => {
    const body = renderReplyComment({
      model: { ...baseReply, kind: "test-result", result: testedModel({ usage: null }) },
      usage: freeUsage,
    });

    assert.ok(body.endsWith("48 of 50 free runs used this month"));
  });

  it("explain shows the explanation with numbered steps and the dashboard link", () => {
    const body = renderReplyComment({
      model: {
        ...baseReply,
        kind: "explanation",
        explanation: "The cart is emptied because the store resets it on navigate.",
        reproSteps: ["Open /cart", "Click Checkout"],
        dashboardUrl: "https://cloud.sentra.example/r/cabc",
      },
      usage: freeUsage,
    });

    assert.ok(body.includes("Steps to reproduce:"));
    assert.ok(body.includes("1. Open /cart"));
    assert.ok(body.includes("2. Click Checkout"));
    assert.ok(body.includes("[Dashboard](https://cloud.sentra.example/r/cabc)"));
    assert.ok(body.endsWith("48 of 50 free runs used this month"));
  });

  it("explain renders the problem it is looking up", () => {
    const body = renderReplyComment({
      model: { ...baseReply, kind: "explain", problemRef: "FN-CPN-DB" },
      usage: null,
    });

    assert.ok(body.includes("Looking up an explanation for `FN-CPN-DB`."));
  });

  it("coverage caps each page list at 30 entries and lists the tested scenarios", () => {
    const testedRoutes = Array.from({ length: 35 }, (_, index) => `/route-${index}`);
    const body = renderReplyComment({
      model: {
        ...baseReply,
        kind: "coverage",
        coverage: {
          testedRoutes,
          untestedRoutes: ["/secret"],
          testedScenarioIds: ["FN-CPN-DB", "FN-SEARCH-MB"],
          discoveryTruncated: false,
        },
        dashboardUrl: "https://cloud.sentra.example/r/cabc",
      },
      usage: freeUsage,
    });

    assert.ok(body.includes("Tested pages (35)"));
    assert.ok(body.includes("- `/route-0`"));
    assert.ok(body.includes("…and 5 more"));
    assert.ok(!body.includes("/route-34"));
    assert.ok(body.includes("Not tested (1)"));
    assert.ok(body.includes("Tested scenarios: `FN-CPN-DB`, `FN-SEARCH-MB`"));
    assert.ok(body.includes("[Dashboard](https://cloud.sentra.example/r/cabc)"));
  });

  it("no-previous-run points at the test command", () => {
    const body = renderReplyComment({ model: { ...baseReply, kind: "no-previous-run" }, usage: null });

    assert.ok(body.includes("No Sentra run on this pull request yet. Comment `@sentra test` first."));
  });

  it("help shows the reason, the command list and the usage line", () => {
    const body = renderReplyComment({
      model: {
        ...baseReply,
        kind: "help",
        reason: 'I did not understand that command "make me a sandwich".',
      },
      usage: freeUsage,
    });

    assert.ok(body.includes('I did not understand that command "make me a sandwich".'));
    for (const command of [
      "`@sentra test`",
      "`@sentra test <flow> on <customer type>`",
      "`@sentra retest`",
      "`@sentra explain <problem>`",
      "`@sentra what did you test?`",
    ]) {
      assert.ok(body.includes(command), command);
    }
    assert.ok(body.endsWith("48 of 50 free runs used this month"));
  });

  it("not-allowed and fork-skipped render their key sentence", () => {
    const notAllowed = renderReplyComment({ model: { ...baseReply, kind: "not-allowed" }, usage: null });
    const forkSkipped = renderReplyComment({ model: { ...baseReply, kind: "fork-skipped" }, usage: null });

    assert.ok(notAllowed.includes("Only repository owners, members and collaborators can use `@sentra`."));
    assert.ok(forkSkipped.includes("Sentra does not run `@sentra` commands on pull requests from forks."));
  });

  it("omits the usage line when usage is null", () => {
    const body = renderReplyComment({
      model: { ...baseReply, kind: "help", reason: "No command found." },
      usage: null,
    });

    assert.ok(!body.includes("runs used this month"));
  });

  it("has no marker in any reply variant", () => {
    const models: CommentReplyModel[] = [
      { ...baseReply, kind: "test-result", result: testedModel() },
      { ...baseReply, kind: "explain", problemRef: "FN-CPN-DB" },
      {
        ...baseReply,
        kind: "explanation",
        explanation: "Because.",
        reproSteps: ["Open /"],
        dashboardUrl: null,
      },
      {
        ...baseReply,
        kind: "coverage",
        coverage: {
          testedRoutes: ["/"],
          untestedRoutes: [],
          testedScenarioIds: [],
          discoveryTruncated: false,
        },
        dashboardUrl: null,
      },
      { ...baseReply, kind: "no-previous-run" },
      { ...baseReply, kind: "help", reason: "No command found." },
      { ...baseReply, kind: "not-allowed" },
      { ...baseReply, kind: "fork-skipped" },
    ];

    for (const model of models) {
      assert.ok(!renderReplyComment({ model, usage: null }).includes("sentra:pr-summary"), model.kind);
    }
    assert.ok(renderSummaryComment({ model: testedModel() }).includes("sentra:pr-summary"));
  });
});

describe("GithubClient token safety", () => {
  const token = "ghp_SEC\nRET";

  it("never returns the token in a transport failure message", async () => {
    const client = new GithubClient({
      token,
      repository: "acme/shop",
      fetchImpl: async () => {
        throw new Error(`Headers.append: "Bearer ${token}" is an invalid header value.`);
      },
    });

    const result = await client.findSummaryComment({ prNumber: 7 });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, null);
      assert.equal(result.message, "network error: GitHub request failed");
      assert.ok(!result.message.includes("ghp_SEC"));
      assert.ok(!result.message.includes("RET"));
    }
  });

  it("redacts the token from an HTTP error body", async () => {
    const client = new GithubClient({
      token,
      repository: "acme/shop",
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: `Bad credentials for Bearer ${token}` }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
    });

    const result = await client.findSummaryComment({ prNumber: 7 });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 401);
      assert.ok(result.message.includes("[redacted]"));
      assert.ok(!result.message.includes("ghp_SEC"));
      assert.ok(!result.message.includes("RET"));
    }
  });
});
