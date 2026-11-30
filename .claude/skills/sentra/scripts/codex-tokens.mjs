#!/usr/bin/env node
// Codex only: orchestrator and subagent token usage, read from the rollout files.
// Codex does not report child tokens to the parent; each child writes $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl
// whose session_meta has thread_source "subagent" and parent_thread_id, and whose last token_count event holds the total.
// Usage: node codex-tokens.mjs --since <ISO> [--until <ISO>] [--cwd <path>] [--parent <thread id>]
// Prints JSON {orchestrator, children} (was a bare children array before P9). Node built-ins only.
//   children     = one entry per subagent started at or after --since (and in --cwd when given), with the four-way split:
//                  inputTokens (uncached = input - cached), cacheCreationInputTokens (null: Codex has none), cacheReadInputTokens, outputTokens
//                  (cachedInputTokens kept for older readers)
//   orchestrator = role "orchestrator", the parent thread: --parent <id>, else the parent_thread_id of the children. Usage = last
//                  total_token_usage at or before --until minus the last one before --since (0 if none). null when no parent is found.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function flag(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const since = flag("since");
const cwd = flag("cwd");
const until = flag("until");
const parentFlag = flag("parent");
if (since === undefined || Number.isNaN(Date.parse(since)) || (until !== undefined && Number.isNaN(Date.parse(until)))) {
  console.error("usage: codex-tokens.mjs --since <ISO> [--until <ISO>] [--cwd <path>] [--parent <thread id>]");
  process.exit(2);
}
const sinceMs = Date.parse(since);
const untilMs = until === undefined ? Infinity : Date.parse(until);
const sessionsDir = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions");

function rolloutFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return rolloutFiles(path);
    return entry.name.startsWith("rollout-") && entry.name.endsWith(".jsonl") && statSync(path).mtimeMs >= sinceMs ? [path] : [];
  });
}

function splitOf({ input, cached, output }) {
  return { inputTokens: input - cached, cacheCreationInputTokens: null, cacheReadInputTokens: cached, outputTokens: output };
}

function totalsOf(usage) {
  return { input: usage?.input_tokens ?? 0, cached: usage?.cached_input_tokens ?? 0, output: usage?.output_tokens ?? 0 };
}

const spans = [];
const rollouts = [];
for (const file of rolloutFiles(sessionsDir)) {
  const lines = readFileSync(file, "utf8").split("\n").filter((line) => line !== "");
  const records = lines.flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  const meta = records.find((record) => record.type === "session_meta")?.payload;
  if (meta === undefined) continue;
  rollouts.push({ meta, records });
  if (meta.thread_source !== "subagent" || Date.parse(meta.timestamp) < sinceMs) continue;
  if (cwd !== undefined && meta.cwd !== cwd) continue;
  const usage = records.filter((record) => record.payload?.type === "token_count" && record.payload.info).at(-1)?.payload.info.total_token_usage;
  const model = records.find((record) => record.type === "turn_context")?.payload?.model ?? null;
  const spawn = meta.source?.subagent?.thread_spawn ?? {};
  const totals = totalsOf(usage);
  spans.push({
    threadId: meta.id,
    parentThreadId: meta.parent_thread_id ?? null,
    role: spawn.agent_role ?? meta.agent_role ?? meta.agent_path ?? null,
    nickname: meta.agent_nickname ?? null,
    model,
    startedAt: meta.timestamp,
    endedAt: records.at(-1)?.timestamp ?? null,
    inputTokens: usage === undefined ? null : totals.input - totals.cached,
    cachedInputTokens: usage?.cached_input_tokens ?? null,
    cacheCreationInputTokens: null,
    cacheReadInputTokens: usage?.cached_input_tokens ?? null,
    outputTokens: usage?.output_tokens ?? null,
  });
}
spans.sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt));

function parentThreadId() {
  if (parentFlag !== undefined) return parentFlag;
  const counts = new Map();
  for (const span of spans) if (span.parentThreadId !== null) counts.set(span.parentThreadId, (counts.get(span.parentThreadId) ?? 0) + 1);
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0];
}

function orchestratorSpan() {
  const id = parentThreadId();
  const parent = id === undefined ? undefined : rollouts.find((rollout) => rollout.meta.id === id);
  if (parent === undefined) return null;
  const counts = parent.records.filter((record) => record.payload?.type === "token_count" && record.payload.info?.total_token_usage);
  const stamped = (record) => Date.parse(record.timestamp);
  const last = counts.filter((record) => stamped(record) <= untilMs).at(-1);
  const before = counts.filter((record) => stamped(record) < sinceMs).at(-1);
  const end = totalsOf(last?.payload.info.total_token_usage);
  const start = totalsOf(before?.payload.info.total_token_usage);
  const inWindow = parent.records.filter((record) => stamped(record) >= sinceMs && stamped(record) <= untilMs);
  return {
    threadId: parent.meta.id,
    role: "orchestrator",
    model: parent.records.find((record) => record.type === "turn_context")?.payload?.model ?? null,
    startedAt: inWindow[0]?.timestamp ?? parent.meta.timestamp,
    endedAt: inWindow.at(-1)?.timestamp ?? null,
    ...splitOf({ input: end.input - start.input, cached: end.cached - start.cached, output: end.output - start.output }),
  };
}

console.log(JSON.stringify({ orchestrator: orchestratorSpan(), children: spans }, null, 2));
