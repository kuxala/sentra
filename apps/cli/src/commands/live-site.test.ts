import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  OWNERSHIP_QUESTION,
  checkFirstLoad,
  pageTitle,
  resolveOwnership,
} from "./live-site";

/**
 * The public-target checks without a terminal or a network: `confirm` is a fake and `checkFirstLoad`
 * takes the `fetch` it should use, so every case is the decision alone.
 */

function fetchReturning({ body, status }: { body: string; status: number }): typeof fetch {
  return async (): Promise<Response> => new Response(body, { status });
}

describe("ownership confirmation", () => {
  it("asks for --yes when the terminal is not interactive", async () => {
    let asked = false;
    const result = await resolveOwnership({
      isInteractive: false,
      yes: false,
      confirm: async () => {
        asked = true;
        return "y";
      },
    });
    assert.equal(asked, false);
    assert.equal(result.kind, "needs-yes");
    if (result.kind !== "needs-yes") {
      return;
    }
    assert.ok(result.message.includes(OWNERSHIP_QUESTION), "the message repeats the question");
    assert.match(result.message, /--yes/);
  });

  it("confirms --yes without prompting", async () => {
    const result = await resolveOwnership({
      isInteractive: true,
      yes: true,
      confirm: async () => {
        throw new Error("must not prompt when --yes is given");
      },
    });
    assert.deepEqual(result, { kind: "confirmed" });
  });

  it("accepts y and YES once at an interactive terminal", async () => {
    for (const answer of ["y", "YES"]) {
      const result = await resolveOwnership({ isInteractive: true, yes: false, confirm: async () => answer });
      assert.deepEqual(result, { kind: "confirmed" }, `answer ${answer}`);
    }
  });

  it("declines anything else", async () => {
    for (const answer of ["n", ""]) {
      const result = await resolveOwnership({ isInteractive: true, yes: false, confirm: async () => answer });
      assert.deepEqual(result, { kind: "declined" }, `answer ${answer}`);
    }
  });
});

describe("pageTitle", () => {
  it("reads the trimmed title", () => {
    assert.equal(pageTitle("<html><head><title>\n  Demo shop  \n</title></head></html>"), "Demo shop");
  });

  it("is empty without a title", () => {
    assert.equal(pageTitle("<html><body>no title here</body></html>"), "");
  });
});

describe("checkFirstLoad", () => {
  it("blocks a 403", async () => {
    const result = await checkFirstLoad({ appUrl: "https://example.com/", fetchImpl: fetchReturning({ body: "", status: 403 }) });
    assert.deepEqual(result, { kind: "blocked" });
  });

  it("blocks a 429", async () => {
    const result = await checkFirstLoad({ appUrl: "https://example.com/", fetchImpl: fetchReturning({ body: "", status: 429 }) });
    assert.deepEqual(result, { kind: "blocked" });
  });

  it("blocks a bot-wall title behind a 200", async () => {
    const result = await checkFirstLoad({
      appUrl: "https://example.com/",
      fetchImpl: fetchReturning({ body: "<title>Just a moment...</title>", status: 200 }),
    });
    assert.deepEqual(result, { kind: "blocked" });
  });

  it("reports the status and title of a normal page", async () => {
    const result = await checkFirstLoad({
      appUrl: "https://example.com/",
      fetchImpl: fetchReturning({ body: "<title>Demo shop</title>", status: 200 }),
    });
    assert.deepEqual(result, { kind: "ok", status: 200, title: "Demo shop" });
  });

  it("reports an unreachable site instead of throwing", async () => {
    const result = await checkFirstLoad({
      appUrl: "https://example.com/",
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    assert.deepEqual(result, { kind: "unreachable", reason: "ECONNREFUSED" });
  });
});
