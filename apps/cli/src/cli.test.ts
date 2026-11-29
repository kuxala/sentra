import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LocalRunArgs } from "./commands/local-run";
import { USAGE, parseInvocation } from "./cli-args";

/**
 * The parser is pure, so it is tested without a run: which flags a local run accepts, how `model`
 * subcommands dispatch, and what the help text promises.
 */

interface LocalInvocation {
  args: LocalRunArgs;
  noAi: boolean;
}

const DEFAULT_ARGS: LocalRunArgs = {
  url: null,
  once: false,
  headed: false,
  open: true,
  recalibrate: false,
  yes: false,
  allowWrites: false,
};

function localOf({ argv }: { argv: readonly string[] }): LocalInvocation {
  const parsed = parseInvocation({ argv });
  if (parsed.kind !== "ok" || parsed.command.kind !== "local") {
    throw new Error(`expected a local run, got ${JSON.stringify(parsed)}`);
  }
  return { args: parsed.command.args, noAi: parsed.command.noAi };
}

function errorOf({ argv }: { argv: readonly string[] }): string {
  const parsed = parseInvocation({ argv });
  if (parsed.kind !== "error") {
    throw new Error(`expected an error, got ${JSON.stringify(parsed)}`);
  }
  return parsed.message;
}

function modelOf({ argv }: { argv: readonly string[] }): string {
  const parsed = parseInvocation({ argv });
  if (parsed.kind !== "ok" || parsed.command.kind !== "model") {
    throw new Error(`expected a model command, got ${JSON.stringify(parsed)}`);
  }
  return parsed.command.command.kind;
}

describe("local run flags", () => {
  it("defaults to a plain local run with the vision model allowed", () => {
    assert.deepEqual(localOf({ argv: [] }), { args: DEFAULT_ARGS, noAi: false });
  });

  it("accepts --no-ai on its own", () => {
    assert.deepEqual(localOf({ argv: ["--no-ai"] }), { args: DEFAULT_ARGS, noAi: true });
  });

  it("accepts --no-ai next to other flags, in any order", () => {
    const invocation = localOf({ argv: ["--no-ai", "--once", "--url", "http://localhost:3000"] });
    assert.equal(invocation.noAi, true);
    assert.deepEqual(invocation.args, { ...DEFAULT_ARGS, once: true, url: "http://localhost:3000" });
  });

  it("rejects --no-ai with a value", () => {
    assert.equal(errorOf({ argv: ["--no-ai=1"] }), "unknown option: --no-ai");
  });

  it("parses --yes and --allow-writes next to a live-site URL", () => {
    const invocation = localOf({ argv: ["--url", "https://example.com", "--yes", "--allow-writes"] });
    assert.deepEqual(invocation.args, {
      ...DEFAULT_ARGS,
      url: "https://example.com",
      yes: true,
      allowWrites: true,
    });
  });

  it("keeps --yes and --allow-writes false by default", () => {
    const invocation = localOf({ argv: ["--url", "https://example.com"] });
    assert.equal(invocation.args.yes, false);
    assert.equal(invocation.args.allowWrites, false);
  });

  it("tells ci users to set ai.localModel instead", () => {
    assert.match(errorOf({ argv: ["ci", "--no-ai"] }), /ai.*localModel.*off/);
    assert.match(errorOf({ argv: ["gate", "--no-ai"] }), /ai.*localModel.*off/);
  });
});

describe("model commands", () => {
  it("dispatches install, status and remove", () => {
    assert.equal(modelOf({ argv: ["model", "install"] }), "install");
    assert.equal(modelOf({ argv: ["model", "status"] }), "status");
    assert.equal(modelOf({ argv: ["model", "remove"] }), "remove");
  });

  it("asks for a target when none is given", () => {
    assert.match(errorOf({ argv: ["model"] }), /model needs a target: install, status, remove/);
  });

  it("rejects an unknown subcommand", () => {
    assert.equal(errorOf({ argv: ["model", "download"] }), "unknown model command: download");
  });

  it("rejects extra arguments", () => {
    assert.equal(errorOf({ argv: ["model", "install", "--force"] }), "model install takes no arguments");
  });
});

describe("help text", () => {
  it("mentions the model commands and --no-ai", () => {
    for (const line of ["model install", "model status", "model remove", "--no-ai"]) {
      assert.ok(USAGE.includes(line), `help text is missing ${line}`);
    }
  });

  it("mentions --yes and --allow-writes", () => {
    for (const line of ["--yes", "--allow-writes"]) {
      assert.ok(USAGE.includes(line), `help text is missing ${line}`);
    }
  });

  it("describes --url as testing an app or a deployed URL", () => {
    assert.match(USAGE, /--url <url>\s+Test an app or a deployed URL; start nothing/);
  });

  it("promises no download on --no-ai", () => {
    assert.match(USAGE, /--no-ai\s+Do not download or start the vision model/);
  });
});
