#!/usr/bin/env tsx
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { RunnerCommandSchema, RunnerRequestSchema, RunnerResponseSchema } from "@sentra/contracts";
import type { RunnerCommand, RunnerRequest, RunnerResponse } from "@sentra/contracts";
import { getBuiltInProfile, listBuiltInProfiles } from "./browser/profiles";
import { daemonStateOf, postCommand, resolveDaemonPort, startDaemon } from "./composite/daemon-client";
import { runGoCommand } from "./composite/go-command";
import { runTestCommand } from "./composite/test-command";
import { readRepoConfig, runInitDefaults } from "./run/repo-config";

const USAGE = `sentra-runner <command> [--key value ...] [--json <object|@file|->]
  commands: ${RunnerCommandSchema.options.join(", ")}
  profiles [id]          print the frozen built-in browser profiles (local, no daemon)
  daemon start [--port N] [--foreground]
  session open ... --profile <built-in id>   expands to the frozen profile
  run recover            --repoPath defaults to the git top level of the working directory
  capacity calibrate ... [--recalibrate]   ignore the 24 h per-machine capacity cache
  run init ... [--extraOrigins http://localhost:3050-3054,http://localhost:4000] [--allowLocalWrites]
                         local only: reach other local origins / allow writes without a fixture (dev DB only)
                         defaults come from <repoPath>/.sentra/config.json; flags override it
                         [--readyPorts 3402,3050] fixed-port stack  [--preStartCheck '<cmd>'] must exit 0 before start
                         [--keepStackRunning] leave a stack this run started up after \`run end\`
  run summary --runId <id>   plain-text result + file:// report link
  test <files...> --app <url> --repo <path> [--name <n>] [--startCommand '<cmd>'] [--recalibrate]
                         run hand-written test files end to end (composite of daemon commands, prints the report path)
  daemon port: SENTRA_RUNNER_PORT, else PORT, else 5182
  exit code: 0 ok, 1 command answered ok:false, 2 usage or transport error`;

/** Flags that need no value: `--recalibrate` / `--allowLocalWrites` / `--keepStackRunning` mean true. */
const BOOLEAN_FLAGS: readonly string[] = ["recalibrate", "allowLocalWrites", "keepStackRunning"];

interface ParsedArgs {
  command: RunnerCommand;
  fields: Record<string, unknown>;
  foreground: boolean;
}

type ParseResult = { kind: "ok"; parsed: ParsedArgs } | { kind: "error"; message: string };

function matchCommand(words: string[]): { command: RunnerCommand; rest: string[] } | null {
  const sorted = [...RunnerCommandSchema.options].sort((a, b) => b.split(" ").length - a.split(" ").length);
  for (const command of sorted) {
    const parts = command.split(" ");
    if (parts.every((part, index) => words[index] === part)) {
      return { command, rest: words.slice(parts.length) };
    }
  }
  return null;
}

function coerceValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function readJsonSource(source: string): unknown {
  const text = source === "-" ? readFileSync(0, "utf8") : source.startsWith("@") ? readFileSync(source.slice(1), "utf8") : source;
  return JSON.parse(text);
}

function parseArgs(argv: string[]): ParseResult {
  const firstFlag = argv.findIndex((word) => word.startsWith("--"));
  const words = firstFlag === -1 ? argv : argv.slice(0, firstFlag);
  const matched = matchCommand(words);
  if (matched === null) {
    return { kind: "error", message: `unknown command: ${words.join(" ") || "(none)"}` };
  }
  const fields: Record<string, unknown> = {};
  let foreground = false;
  const flags = argv.slice(words.length);
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index] ?? "";
    if (!flag.startsWith("--")) {
      return { kind: "error", message: `unexpected argument: ${flag}` };
    }
    const [name = "", inlineValue] = flag.slice(2).split("=", 2) as [string, string | undefined];
    if (name === "foreground") {
      foreground = true;
      continue;
    }
    if (BOOLEAN_FLAGS.includes(name) && inlineValue === undefined) {
      fields[name] = true;
      continue;
    }
    const value = inlineValue ?? flags[(index += 1)];
    if (value === undefined) {
      return { kind: "error", message: `--${name} needs a value` };
    }
    if (name === "json") {
      const object: unknown = readJsonSource(value);
      if (object === null || typeof object !== "object" || Array.isArray(object)) {
        return { kind: "error", message: "--json must be an object" };
      }
      Object.assign(fields, object);
    } else {
      fields[name] = coerceValue(value);
    }
  }
  return { kind: "ok", parsed: { command: matched.command, fields, foreground } };
}

/** `--profile desktop-baseline` expands to the frozen built-in profile; any other value passes through. */
function expandProfileShorthand(fields: Record<string, unknown>): Record<string, unknown> {
  const profile = fields.profile;
  if (typeof profile !== "string") {
    return fields;
  }
  const builtIn = getBuiltInProfile(profile);
  return builtIn === undefined ? fields : { ...fields, profile: builtIn };
}

function splitList(value: unknown): unknown {
  return typeof value === "string" ? value.split(",").map((item) => item.trim()).filter((item) => item !== "") : value;
}

/**
 * `run init` shorthand: `--scope all`, `--scope flowA,flowB` or `--scope diff --base <ref>` / `--pr <n>`, `--agents functional,chaos`,
 * `--engines chromium`, and `--name` always a string. Full objects still work through `--json`.
 */
function expandRunInitShorthand({ command, fields }: { command: RunnerCommand; fields: Record<string, unknown> }): Record<string, unknown> {
  if (command !== "run init") {
    return fields;
  }
  const expanded: Record<string, unknown> = { ...fields };
  if (fields.scope === "diff" || (fields.scope === undefined && (fields.base !== undefined || fields.pr !== undefined))) {
    expanded.scope = {
      kind: "diff",
      ...(fields.base !== undefined ? { base: String(fields.base) } : {}),
      ...(fields.pr !== undefined ? { pr: fields.pr } : {}),
    };
    delete expanded.base;
    delete expanded.pr;
  } else if (typeof fields.scope === "string") {
    expanded.scope = fields.scope === "all" ? { kind: "all" } : { kind: "named", flowNames: splitList(fields.scope) };
  }
  if (fields.agents !== undefined) {
    expanded.agents = splitList(fields.agents);
  }
  if (fields.extraOrigins !== undefined) {
    expanded.extraOrigins = splitList(fields.extraOrigins);
  }
  if (fields.engines !== undefined) {
    expanded.engines = splitList(fields.engines);
  }
  if (typeof fields.readyPorts === "string") {
    expanded.readyPorts = fields.readyPorts.split(",").map((port) => Number(port.trim()));
  }
  if (typeof fields.readyPorts === "number") {
    expanded.readyPorts = [fields.readyPorts];
  }
  if (typeof fields.name === "number") {
    expanded.name = String(fields.name);
  }
  return expanded;
}

type RepoConfigMerge = { kind: "ok"; fields: Record<string, unknown> } | { kind: "error"; message: string };

/** `run init` reads `<repoPath>/.sentra/config.json` as defaults; flags and `--json` fields override it. */
function withRepoConfig({ command, fields }: { command: RunnerCommand; fields: Record<string, unknown> }): RepoConfigMerge {
  if (command !== "run init" || typeof fields.repoPath !== "string") {
    return { kind: "ok", fields };
  }
  const read = readRepoConfig({ repoPath: fields.repoPath });
  if (read.status === "missing") {
    return { kind: "ok", fields };
  }
  if (read.status === "invalid") {
    return { kind: "error", message: `invalid repo config ${read.message}` };
  }
  return { kind: "ok", fields: { ...runInitDefaults({ config: read.config }), ...fields } };
}

/** `run recover` without `--repoPath` cleans the repo the command is run from (git top level of the working directory). */
function defaultRecoverRepoPath({ command, fields }: { command: RunnerCommand; fields: Record<string, unknown> }): Record<string, unknown> {
  if (command !== "run recover" || fields.repoPath !== undefined) {
    return fields;
  }
  try {
    const toplevel = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: process.env.INIT_CWD ?? process.cwd(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return toplevel === "" ? fields : { ...fields, repoPath: toplevel };
  } catch {
    return fields;
  }
}

function envelope(response: RunnerResponse): string {
  return JSON.stringify(response, null, 2);
}

function daemonNotRunning(request: RunnerRequest, port: number): RunnerResponse {
  if (request.command === "daemon status") {
    return { command: "daemon status", ok: true, result: { running: false, port, activeRunId: null, openSessions: 0 } };
  }
  if (request.command === "daemon stop") {
    return { command: "daemon stop", ok: true, result: { stopped: false } };
  }
  return RunnerResponseSchema.parse({
    command: request.command,
    ok: false,
    error: { code: "daemon-not-running", message: `runner is not running on port ${port}; run: sentra-runner daemon start` },
  });
}

interface DispatchParams {
  port: number;
  request: RunnerRequest;
}

/** Any command but `daemon start`: a stale daemon is replaced first (idle) or the command is refused (it holds a run), so no answer comes from old code. */
async function dispatchToDaemon({ port, request }: DispatchParams): Promise<RunnerResponse> {
  const state = await daemonStateOf({ port });
  if (state.status === "absent") {
    return daemonNotRunning(request, port);
  }
  if (state.status === "stale" && request.command !== "daemon stop" && request.command !== "daemon status") {
    const started = await startDaemon({ port, foreground: false });
    if (!started.ok) {
      return RunnerResponseSchema.parse({ command: request.command, ok: false, error: started.error });
    }
  }
  return postCommand({ port, request });
}

async function run(argv: string[]): Promise<number> {
  if (argv[0] === "profiles") {
    const profiles = argv[1] === undefined ? listBuiltInProfiles() : getBuiltInProfile(argv[1]);
    if (profiles === undefined) {
      console.error(`unknown built-in profile: ${argv[1]}`);
      return 2;
    }
    console.log(JSON.stringify(profiles, null, 2));
    return 0;
  }
  if (argv[0] === "go") {
    return runGoCommand(argv.slice(1));
  }
  if (argv[0] === "test") {
    return runTestCommand(argv.slice(1));
  }
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    console.log(USAGE);
    return argv.length === 0 ? 2 : 0;
  }
  const result = parseArgs(argv);
  if (result.kind === "error") {
    console.error(`${result.message}\n${USAGE}`);
    return 2;
  }
  const { command, fields, foreground } = result.parsed;
  const merged = withRepoConfig({ command, fields: expandRunInitShorthand({ command, fields: defaultRecoverRepoPath({ command, fields }) }) });
  if (merged.kind === "error") {
    console.error(merged.message);
    return 2;
  }
  const request = RunnerRequestSchema.safeParse({ ...expandProfileShorthand(merged.fields), command });
  if (!request.success) {
    const issue = request.error.issues[0];
    console.error(`invalid ${command} request: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim());
    return 2;
  }
  const port = request.data.command === "daemon start" ? (request.data.port ?? resolveDaemonPort()) : resolveDaemonPort();
  const response = request.data.command === "daemon start" ? await startDaemon({ port, foreground }) : await dispatchToDaemon({ port, request: request.data });
  console.log(response.ok && response.command === "run summary" ? response.result.text : envelope(response));
  return response.ok ? 0 : 1;
}

// On macOS a piped stdout is asynchronous: process.exit right after console.log drops whatever is still queued past the
// 64 KiB pipe buffer. Exit only once both streams have flushed everything written before this point.
function exitAfterFlush(code: number): void {
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}

run(process.argv.slice(2)).then(exitAfterFlush, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  exitAfterFlush(2);
});
