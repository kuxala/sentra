#!/usr/bin/env node
// Claude Code only: orchestrator + subagent token usage, read from the session transcripts.
// Layout: ~/.claude/projects/<project>/<session>.jsonl (main) and <session>/subagents/agent-<id>.jsonl + agent-<id>.meta.json
// (meta has description, model, toolUseId). The same assistant message (message.id) appears on several lines: usage counts once.
// Usage: node claude-tokens.mjs [--session <id>] [--agent <agentId> | --find <text>] [--since <ISO>] [--until <ISO>]
//   --session  defaults to $CLAUDE_CODE_SESSION_ID
//   orchestrator = the main session transcript, or --agent <id>'s subagent transcript, or --find <text> = the transcript
//                  (main or subagent) whose first user message contains the text
//   children     = subagent transcripts whose meta.toolUseId is a tool_use id in the orchestrator transcript
//   --since/--until filter on each line's timestamp
// Prints JSON {orchestrator, children, totals}. Split fields: inputTokens (uncached), cacheCreationInputTokens, cacheReadInputTokens, outputTokens.
// Node built-ins only.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function flag(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

function usageError(message) {
  console.error(`${message}\nusage: claude-tokens.mjs [--session <id>] [--agent <agentId> | --find <text>] [--since <ISO>] [--until <ISO>]`);
  process.exit(2);
}

const session = flag("session") ?? process.env.CLAUDE_CODE_SESSION_ID;
const agent = flag("agent");
const find = flag("find");
const since = flag("since");
const until = flag("until");
if (session === undefined) usageError("missing --session (or $CLAUDE_CODE_SESSION_ID)");
if (agent !== undefined && find !== undefined) usageError("--agent and --find are exclusive");
for (const [name, value] of [["since", since], ["until", until]]) {
  if (value !== undefined && Number.isNaN(Date.parse(value))) usageError(`--${name} must be an ISO timestamp`);
}
const sinceMs = since === undefined ? -Infinity : Date.parse(since);
const untilMs = until === undefined ? Infinity : Date.parse(until);

const projectsDir = join(homedir(), ".claude", "projects");
const sessionDir = readdirSync(projectsDir)
  .map((name) => join(projectsDir, name))
  .find((dir) => existsSync(join(dir, `${session}.jsonl`)) || existsSync(join(dir, session)));
if (sessionDir === undefined) usageError(`session ${session} not found under ${projectsDir}`);
const mainPath = join(sessionDir, `${session}.jsonl`);
const subagentsDir = join(sessionDir, session, "subagents");

function readRecords(path) {
  return readFileSync(path, "utf8").split("\n").flatMap((line) => {
    if (line === "") return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

function firstUserText(records) {
  const message = records.find((record) => record.type === "user")?.message?.content;
  if (typeof message === "string") return message;
  return Array.isArray(message) ? message.map((part) => part?.text ?? "").join("\n") : "";
}

const subagentFiles = existsSync(subagentsDir)
  ? readdirSync(subagentsDir).filter((name) => name.endsWith(".jsonl")).map((name) => ({ agentId: name.replace(/^agent-/, "").replace(/\.jsonl$/, ""), path: join(subagentsDir, name) }))
  : [];

let orchestratorPath = mainPath;
if (agent !== undefined) {
  orchestratorPath = join(subagentsDir, `agent-${agent}.jsonl`);
  if (!existsSync(orchestratorPath)) usageError(`subagent transcript not found: ${orchestratorPath}`);
} else if (find !== undefined) {
  const candidates = [mainPath, ...subagentFiles.map((file) => file.path)].filter((path) => existsSync(path));
  const match = candidates.find((path) => firstUserText(readRecords(path)).includes(find));
  if (match === undefined) usageError(`no transcript in session ${session} has a first user message containing "${find}"`);
  orchestratorPath = match;
}

/** Sum usage once per message.id (max per field: streamed duplicates only grow), within the window. */
function measure(path) {
  const byMessage = new Map();
  const toolUseIds = new Set();
  const models = new Map();
  let startedAt = null;
  let endedAt = null;
  for (const record of readRecords(path)) {
    const time = Date.parse(record.timestamp);
    if (Number.isNaN(time) || time < sinceMs || time > untilMs) continue;
    startedAt ??= record.timestamp;
    endedAt = record.timestamp;
    const message = record.message;
    if (record.type !== "assistant" || message === undefined) continue;
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part?.type === "tool_use" && typeof part.id === "string") toolUseIds.add(part.id);
    }
    if (message.usage === undefined) continue;
    if (typeof message.model === "string" && message.model !== "<synthetic>") models.set(message.model, (models.get(message.model) ?? 0) + 1);
    const key = message.id ?? record.uuid;
    const previous = byMessage.get(key) ?? { inputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, outputTokens: 0 };
    byMessage.set(key, {
      inputTokens: Math.max(previous.inputTokens, message.usage.input_tokens ?? 0),
      cacheCreationInputTokens: Math.max(previous.cacheCreationInputTokens, message.usage.cache_creation_input_tokens ?? 0),
      cacheReadInputTokens: Math.max(previous.cacheReadInputTokens, message.usage.cache_read_input_tokens ?? 0),
      outputTokens: Math.max(previous.outputTokens, message.usage.output_tokens ?? 0),
    });
  }
  const split = sumSplits([...byMessage.values()]);
  const model = [...models.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
  return { model, startedAt, endedAt, ...split, toolUseIds };
}

function sumSplits(splits) {
  return splits.reduce(
    (total, split) => ({
      inputTokens: total.inputTokens + split.inputTokens,
      cacheCreationInputTokens: total.cacheCreationInputTokens + split.cacheCreationInputTokens,
      cacheReadInputTokens: total.cacheReadInputTokens + split.cacheReadInputTokens,
      outputTokens: total.outputTokens + split.outputTokens,
    }),
    { inputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, outputTokens: 0 },
  );
}

const { toolUseIds, ...orchestratorMeasure } = measure(orchestratorPath);
const children = [];
for (const file of subagentFiles) {
  if (file.path === orchestratorPath) continue;
  const metaPath = file.path.replace(/\.jsonl$/, ".meta.json");
  let meta = {};
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch {
    continue;
  }
  if (!toolUseIds.has(meta.toolUseId)) continue;
  const { toolUseIds: ignored, ...child } = measure(file.path);
  if (child.startedAt === null) continue;
  children.push({ agentId: file.agentId, description: meta.description ?? null, ...child, model: child.model ?? meta.model ?? null });
}
children.sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt));

const orchestrator = { transcript: orchestratorPath, ...orchestratorMeasure };
const subagents = sumSplits(children);
const splitOf = ({ inputTokens, cacheCreationInputTokens, cacheReadInputTokens, outputTokens }) => ({ inputTokens, cacheCreationInputTokens, cacheReadInputTokens, outputTokens });
console.log(JSON.stringify({
  orchestrator,
  children,
  totals: { orchestrator: splitOf(orchestrator), subagents, all: sumSplits([splitOf(orchestrator), subagents]) },
}, null, 2));
