#!/usr/bin/env tsx
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RunnerCommandSchema, RunnerRequestSchema, RunnerResponseSchema } from "@sentra/contracts";
import type { RunnerCommand, RunnerRequest, RunnerResponse } from "@sentra/contracts";
import { getBuiltInProfile, listBuiltInProfiles } from "./browser/profiles";
import type { HealthResponse } from "./server";

const DEFAULT_PORT = 5182;
const HOST = "127.0.0.1";
const START_TIMEOUT_MS = 15_000;

const USAGE = `sentra-runner <command> [--key value ...] [--json <object|@file|->]
  commands: ${RunnerCommandSchema.options.join(", ")}
  profiles [id]          print the frozen built-in browser profiles (local, no daemon)
  daemon start [--port N] [--foreground]
  session open ... --profile <built-in id>   expands to the frozen profile
  exit code: 0 ok, 1 command answered ok:false, 2 usage or transport error`;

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
 * `run init` shorthand: `--scope all` or `--scope flowA,flowB`, `--agents functional,chaos`,
 * `--engines chromium`, and `--name` always a string. Full objects still work through `--json`.
 */
function expandRunInitShorthand({ command, fields }: { command: RunnerCommand; fields: Record<string, unknown> }): Record<string, unknown> {
  if (command !== "run init") {
    return fields;
  }
  const expanded: Record<string, unknown> = { ...fields };
  if (typeof fields.scope === "string") {
    expanded.scope = fields.scope === "all" ? { kind: "all" } : { kind: "named", flowNames: splitList(fields.scope) };
  }
  if (fields.agents !== undefined) {
    expanded.agents = splitList(fields.agents);
  }
  if (fields.engines !== undefined) {
    expanded.engines = splitList(fields.engines);
  }
  if (typeof fields.name === "number") {
    expanded.name = String(fields.name);
  }
  return expanded;
}

async function fetchHealth(port: number): Promise<HealthResponse | null> {
  try {
    const response = await fetch(`http://${HOST}:${port}/health`, { signal: AbortSignal.timeout(1500) });
    return response.ok ? ((await response.json()) as HealthResponse) : null;
  } catch {
    return null;
  }
}

async function postCommand({ port, request }: { port: number; request: RunnerRequest }): Promise<RunnerResponse> {
  const response = await fetch(`http://${HOST}:${port}/command`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const body: unknown = await response.json();
  const parsed = RunnerResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error(`runner answered ${response.status}: ${JSON.stringify(body)}`);
  }
  return parsed.data;
}

function envelope(response: RunnerResponse): string {
  return JSON.stringify(response, null, 2);
}

async function startDaemon({ port, foreground }: { port: number; foreground: boolean }): Promise<RunnerResponse> {
  const running = await fetchHealth(port);
  if (running !== null) {
    return { command: "daemon start", ok: true, result: { port: running.port, pid: running.pid } };
  }
  if (foreground) {
    const { startRunnerServer } = await import("./server");
    const server = await startRunnerServer({ port });
    process.once("SIGINT", () => void server.shutdown());
    process.once("SIGTERM", () => void server.shutdown());
    console.error(`runner listening on http://${HOST}:${server.port} (pid ${server.pid}), Ctrl-C to stop`);
    await server.closed;
    process.exit(0);
  }
  const serverPath = fileURLToPath(new URL("./server.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), serverPath], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, PORT: String(port) },
  });
  child.unref();
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const health = await fetchHealth(port);
    if (health !== null) {
      return { command: "daemon start", ok: true, result: { port: health.port, pid: health.pid } };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return {
    command: "daemon start",
    ok: false,
    error: { code: "daemon-start-timeout", message: `runner did not answer on port ${port} within ${START_TIMEOUT_MS} ms` },
  };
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
  const request = RunnerRequestSchema.safeParse({ ...expandProfileShorthand(expandRunInitShorthand({ command, fields })), command });
  if (!request.success) {
    const issue = request.error.issues[0];
    console.error(`invalid ${command} request: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim());
    return 2;
  }
  const port = request.data.command === "daemon start" ? (request.data.port ?? defaultPort()) : defaultPort();
  const response =
    request.data.command === "daemon start"
      ? await startDaemon({ port, foreground })
      : (await fetchHealth(port)) === null
        ? daemonNotRunning(request.data, port)
        : await postCommand({ port, request: request.data });
  console.log(envelope(response));
  return response.ok ? 0 : 1;
}

function defaultPort(): number {
  return Number(process.env.PORT ?? DEFAULT_PORT);
}

run(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  },
);
