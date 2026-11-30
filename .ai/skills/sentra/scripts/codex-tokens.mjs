#!/usr/bin/env node
// Codex only: subagent spans and token usage, read from the subagents' own rollout files.
// Codex does not report child tokens to the parent; each child writes $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl
// whose session_meta has thread_source "subagent" and parent_thread_id, and whose last token_count event holds the total.
// Usage: node codex-tokens.mjs --since <ISO> [--cwd <path>]
// Prints a JSON array, one entry per subagent started at or after --since (and in --cwd when given). Node built-ins only.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function flag(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const since = flag("since");
const cwd = flag("cwd");
if (since === undefined || Number.isNaN(Date.parse(since))) {
  console.error("usage: codex-tokens.mjs --since <ISO> [--cwd <path>]");
  process.exit(2);
}
const sinceMs = Date.parse(since);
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

const spans = [];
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
  if (meta === undefined || meta.thread_source !== "subagent" || Date.parse(meta.timestamp) < sinceMs) continue;
  if (cwd !== undefined && meta.cwd !== cwd) continue;
  const usage = records.filter((record) => record.payload?.type === "token_count" && record.payload.info).at(-1)?.payload.info.total_token_usage;
  const model = records.find((record) => record.type === "turn_context")?.payload?.model ?? null;
  const spawn = meta.source?.subagent?.thread_spawn ?? {};
  spans.push({
    threadId: meta.id,
    parentThreadId: meta.parent_thread_id ?? null,
    role: spawn.agent_role ?? meta.agent_role ?? meta.agent_path ?? null,
    nickname: meta.agent_nickname ?? null,
    model,
    startedAt: meta.timestamp,
    endedAt: records.at(-1)?.timestamp ?? null,
    inputTokens: usage?.input_tokens ?? null,
    cachedInputTokens: usage?.cached_input_tokens ?? null,
    outputTokens: usage?.output_tokens ?? null,
  });
}
spans.sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt));
console.log(JSON.stringify(spans, null, 2));
