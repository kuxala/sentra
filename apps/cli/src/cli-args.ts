import type { LocalRunArgs } from "./commands/local-run";

/**
 * argv of the `sentra` binary, parsed without a dependency: the same `--name value` and
 * `--name=value` forms as the runner's test command. `runner` passes every later word through.
 */

const LOCAL_VALUE_FLAGS: readonly string[] = ["url"];
const LOCAL_BOOLEAN_FLAGS: readonly string[] = ["once", "headed", "no-open", "recalibrate"];

export type Command =
  | { kind: "local"; args: LocalRunArgs }
  | { kind: "ci" }
  | { kind: "gate" }
  | { kind: "init-github"; force: boolean }
  | { kind: "init-claude"; force: boolean }
  | { kind: "runner"; args: readonly string[] }
  | { kind: "version" }
  | { kind: "help" };

export type ParseResult = { kind: "ok"; command: Command } | { kind: "error"; message: string };

type ParseLocalResult = { kind: "ok"; args: LocalRunArgs } | { kind: "error"; message: string };

interface ParseLocalParams {
  argv: readonly string[];
}

interface ParseInitParams {
  argv: readonly string[];
}

function parseLocalArgs({ argv }: ParseLocalParams): ParseLocalResult {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index] ?? "";
    if (!word.startsWith("--")) {
      return { kind: "error", message: `unknown argument: ${word}` };
    }
    const [name = "", inlineValue] = word.slice(2).split("=", 2) as [string, string | undefined];
    if (LOCAL_BOOLEAN_FLAGS.includes(name) && inlineValue === undefined) {
      flags.set(name, "true");
      continue;
    }
    if (!LOCAL_VALUE_FLAGS.includes(name)) {
      return { kind: "error", message: `unknown option: --${name}` };
    }
    const value = inlineValue ?? argv[(index += 1)];
    if (value === undefined) {
      return { kind: "error", message: `--${name} needs a value` };
    }
    flags.set(name, value);
  }
  return {
    kind: "ok",
    args: {
      url: flags.get("url") ?? null,
      once: flags.has("once"),
      headed: flags.has("headed"),
      open: !flags.has("no-open"),
      recalibrate: flags.has("recalibrate"),
    },
  };
}

function parseInitArgs({ argv }: ParseInitParams): ParseResult {
  const [target = ""] = argv;
  if (target !== "github" && target !== "claude") {
    return { kind: "error", message: "init needs a target: `github` or `claude`" };
  }
  const rest = argv.slice(1);
  const unknown = rest.filter((word) => word !== "--force");
  if (unknown.length > 0) {
    return { kind: "error", message: `unknown option for init ${target}: ${unknown.join(", ")}` };
  }
  const force = rest.length > 0;
  return { kind: "ok", command: target === "github" ? { kind: "init-github", force } : { kind: "init-claude", force } };
}

export interface ParseInvocationParams {
  argv: readonly string[];
}

export function parseInvocation({ argv }: ParseInvocationParams): ParseResult {
  const [first = ""] = argv;
  if (first === "") {
    return {
      kind: "ok",
      command: { kind: "local", args: { url: null, once: false, headed: false, open: true, recalibrate: false } },
    };
  }
  if (first === "--version") {
    return argv.length === 1
      ? { kind: "ok", command: { kind: "version" } }
      : { kind: "error", message: "--version takes no arguments" };
  }
  if (first === "--help") {
    return argv.length === 1
      ? { kind: "ok", command: { kind: "help" } }
      : { kind: "error", message: "--help takes no arguments" };
  }
  if (first.startsWith("--")) {
    const parsed = parseLocalArgs({ argv });
    return parsed.kind === "ok" ? { kind: "ok", command: { kind: "local", args: parsed.args } } : parsed;
  }
  if (first === "ci" || first === "gate") {
    if (argv.length > 1) {
      return { kind: "error", message: `${first} takes no arguments` };
    }
    return { kind: "ok", command: { kind: first } };
  }
  if (first === "init") {
    return parseInitArgs({ argv: argv.slice(1) });
  }
  if (first === "runner") {
    return { kind: "ok", command: { kind: "runner", args: argv.slice(1) } };
  }
  return { kind: "error", message: `unknown command: ${first}` };
}
