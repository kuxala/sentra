#!/usr/bin/env node
// Walkthrough helpers for /sentra. Node built-ins only, no model, no network. Docs live in <repo>/.sentra/walkthroughs/.
//   node walkthroughs.mjs status <repo> [--routes <routes.json>]
//        -> {dir, exists, routeCount, mode: "single"|"staged", entries:[{file, status: "fresh"|"stale"|"missing", changed:[paths]}]}
//           brief.md, index.md and every doc listed in index.md. A stale or missing brief/index makes every present doc stale.
//   node walkthroughs.mjs stamp <repo> <file>...     (names relative to <repo>/.sentra/walkthroughs)
//        -> hashes each front matter `covered:` path with `git hash-object`, writes manifest.json {file, coveredFiles:[{path, blob|null}], commit, stampedAt}
//   node walkthroughs.mjs compile <repo> <run folder>
//        -> writes <run>/tests/<key>.json per runner step and <run>/walkthroughs.json, prints {ok:true, tests, manual, skipped, docs}
// Doc format: `---` front matter (code, title, order, covered list), then steps:
//   ### <n>. <title> — `<key>`   then **Do:** / **Expect:** lines and one ```sentra fenced JSON block (hand test, or {"manual":"<key>","reason":"..."}).
// Errors print JSON {ok:false, code, file, step, message} and exit 1. Usage errors exit 2.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const STAGED_ROUTE_THRESHOLD = 10;
const SCENARIO_KEY_PATTERN = /^(FN|CH|VS)-(?:[A-Z][A-Z0-9]{0,3}-)*[A-Z][A-Za-z0-9]*$/;
const STEP_HEADING = /^###\s+(\d+)\.\s+(.+?)\s+[—–-]\s+`([^`]+)`\s*$/;

class WalkthroughError extends Error {
  constructor({ code, file = null, step = null, message }) {
    super(message);
    this.details = { ok: false, code, file, step, message };
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJsonAtomic(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

function git(repo, args) {
  try {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

const hashPath = (repo, path) => git(repo, ["hash-object", "--", path]);

/** Front matter: scalars `key: value` and the `covered:` block list (`  - path`). */
function parseDoc(file, text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (match === null) throw new WalkthroughError({ code: "missing-front-matter", file, message: "doc has no --- front matter block" });
  const data = { covered: [] };
  let inCovered = false;
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.+?)\s*$/.exec(line);
    if (inCovered && item !== null) {
      data.covered.push(item[1].replace(/^["'`]|["'`]$/g, ""));
      continue;
    }
    const scalar = /^([A-Za-z]+):\s*(.*?)\s*$/.exec(line);
    if (scalar === null) continue;
    inCovered = scalar[1] === "covered";
    if (!inCovered) data[scalar[1]] = scalar[2].replace(/^["']|["']$/g, "");
  }
  return { data, body: match[2] };
}

function dirOf(repo) {
  return join(resolve(repo), ".sentra", "walkthroughs");
}

function readManifest(dir) {
  try {
    return readJson(join(dir, "manifest.json"));
  } catch {
    return { files: [] };
  }
}

function listedDocs(dir) {
  const indexPath = join(dir, "index.md");
  if (existsSync(indexPath)) {
    const seen = [];
    for (const match of readFileSync(indexPath, "utf8").matchAll(/(\d{2}-[A-Za-z0-9._-]*\.md)/g)) if (!seen.includes(match[1])) seen.push(match[1]);
    return seen;
  }
  return existsSync(dir) ? readdirSync(dir).filter((name) => /^\d{2}-.*\.md$/.test(name)).sort() : [];
}

function entryStatus(repo, dir, file, manifest) {
  if (!existsSync(join(dir, file))) return { file, status: "missing", changed: [] };
  const stamped = manifest.files.find((entry) => entry.file === file);
  if (stamped === undefined) return { file, status: "stale", changed: [], reason: "not stamped" };
  const changed = stamped.coveredFiles.filter(({ path, blob }) => hashPath(repo, path) !== blob).map(({ path }) => path);
  return { file, status: changed.length === 0 ? "fresh" : "stale", changed };
}

function status(repo, routesPath) {
  const dir = dirOf(repo);
  const manifest = readManifest(dir);
  const routeCount = routesPath === undefined ? null : (readJson(routesPath).routes ?? []).length;
  const mode = routeCount !== null && routeCount > STAGED_ROUTE_THRESHOLD ? "staged" : "single";
  const exists = existsSync(dir);
  const base = ["brief.md", "index.md"].map((file) => entryStatus(repo, dir, file, manifest));
  const baseBroken = base.some((entry) => entry.status !== "fresh");
  const docs = (exists ? listedDocs(dir) : []).map((file) => {
    const entry = entryStatus(repo, dir, file, manifest);
    return baseBroken && entry.status === "fresh" ? { ...entry, status: "stale", reason: "brief or index is not fresh" } : entry;
  });
  console.log(JSON.stringify({ dir, exists, routeCount, mode, entries: [...base, ...docs] }, null, 2));
}

function stamp(repo, files) {
  const dir = dirOf(repo);
  const manifest = readManifest(dir);
  const commit = git(repo, ["rev-parse", "HEAD"]);
  const stampedAt = new Date().toISOString();
  for (const file of files) {
    const { data } = parseDoc(file, readFileSync(join(dir, file), "utf8"));
    const coveredFiles = data.covered.map((path) => ({ path, blob: hashPath(repo, path) }));
    manifest.files = [...manifest.files.filter((entry) => entry.file !== file), { file, coveredFiles, commit, stampedAt }];
  }
  writeJsonAtomic(join(dir, "manifest.json"), manifest);
  console.log(JSON.stringify({ ok: true, stamped: files, commit, stampedAt }));
}

function parseSteps({ file, body, code }) {
  const lines = body.split(/\r?\n/);
  const starts = lines.flatMap((line, index) => (STEP_HEADING.test(line) ? [index] : []));
  return starts.map((start, position) => {
    const [, number, title, key] = STEP_HEADING.exec(lines[start]);
    const step = Number(number);
    const segment = lines.slice(start + 1, starts[position + 1] ?? lines.length).join("\n");
    const fail = (errorCode, message) => new WalkthroughError({ code: errorCode, file, step, message: `${key}: ${message}` });
    if (!SCENARIO_KEY_PATTERN.test(key) || !key.startsWith("FN-")) throw fail("bad-key", "heading key must be an FN- scenario key matching the key pattern");
    const block = /```sentra[^\n]*\n([\s\S]*?)\n```/.exec(segment);
    if (block === null) throw fail("missing-block", "no ```sentra fenced block");
    let parsed;
    try {
      parsed = JSON.parse(block[1]);
    } catch (error) {
      throw fail("bad-json", `sentra block is not valid JSON (${error.message})`);
    }
    const line = (label) => new RegExp(`^\\*\\*${label}:\\*\\*\\s*(.*)$`, "m").exec(segment)?.[1].trim() ?? "";
    const base = { scenarioId: key, docFile: file, docCode: code, step, title, do: line("Do"), expect: line("Expect") };
    if (typeof parsed.manual === "string") {
      if (parsed.manual !== key) throw fail("key-mismatch", `manual block key ${parsed.manual} differs from heading key`);
      if (typeof parsed.reason !== "string" || parsed.reason === "") throw fail("missing-reason", "manual block needs a non-empty reason");
      return { ...base, kind: "manual", reason: parsed.reason };
    }
    if (parsed.name !== key) throw fail("key-mismatch", `hand test name ${JSON.stringify(parsed.name)} differs from heading key`);
    const { destructive, ...test } = parsed;
    return destructive === true ? { ...base, kind: "destructive", test } : { ...base, kind: "runner", test };
  });
}

function compile(repo, runFolder) {
  const dir = dirOf(repo);
  const run = readJson(join(runFolder, "run.json"));
  const targetMode = run.config.targetMode ?? "local";
  const runStart = Date.parse(run.config.startedAt);
  const manifest = readManifest(dir);
  const docs = listedDocs(dir).map((file) => {
    const stamped = manifest.files.find((entry) => entry.file === file);
    if (stamped === undefined) throw new WalkthroughError({ code: "not-stamped", file, message: `${file} is not in manifest.json; run stamp first` });
    const { data, body } = parseDoc(file, readFileSync(join(dir, file), "utf8"));
    const order = Number(data.order);
    if (!Number.isInteger(order)) throw new WalkthroughError({ code: "missing-front-matter", file, message: "front matter `order` must be an integer" });
    if (!data.code) throw new WalkthroughError({ code: "missing-front-matter", file, message: "front matter `code` is required" });
    const state = Date.parse(stamped.stampedAt) >= runStart ? "written" : "reused";
    return { file, code: data.code, title: data.title ?? file, order, state, body };
  });
  docs.sort((left, right) => left.order - right.order || left.file.localeCompare(right.file));
  const seen = new Map();
  const steps = [];
  const tests = [];
  for (const doc of docs) {
    for (const parsed of parseSteps({ file: doc.file, body: doc.body, code: doc.code })) {
      if (seen.has(parsed.scenarioId)) {
        throw new WalkthroughError({ code: "duplicate-key", file: doc.file, step: parsed.step, message: `${parsed.scenarioId} is already used by ${seen.get(parsed.scenarioId)}` });
      }
      seen.set(parsed.scenarioId, doc.file);
      const { test, kind, ...rest } = parsed;
      if (kind === "manual") {
        steps.push({ ...rest, kind, reason: parsed.reason });
      } else if (kind === "destructive" && targetMode === "public") {
        steps.push({ ...rest, kind: "destructive-skipped", reason: "destructive step skipped on a public target" });
      } else {
        tests.push(test);
        steps.push({ ...rest, kind: "runner", reason: null });
      }
    }
  }
  mkdirSync(join(runFolder, "tests"), { recursive: true });
  for (const test of tests) writeJsonAtomic(join(runFolder, "tests", `${test.name}.json`), test);
  const publicDocs = docs.map(({ file, code, title, order, state }) => ({ file, code, title, order, state }));
  writeJsonAtomic(join(runFolder, "walkthroughs.json"), { walkthroughDir: dir, targetMode, docs: publicDocs, steps });
  console.log(JSON.stringify({
    ok: true,
    tests: tests.length,
    manual: steps.filter((step) => step.kind === "manual").length,
    skipped: steps.filter((step) => step.kind === "destructive-skipped").length,
    docs: publicDocs,
  }));
}

const [command, repo, ...rest] = process.argv.slice(2);
try {
  if (command === "status" && repo !== undefined) {
    const routesIndex = rest.indexOf("--routes");
    status(repo, routesIndex === -1 ? undefined : rest[routesIndex + 1]);
  } else if (command === "stamp" && repo !== undefined && rest.length > 0) {
    stamp(repo, rest);
  } else if (command === "compile" && repo !== undefined && rest.length === 1) {
    compile(repo, rest[0]);
  } else {
    console.error("usage: walkthroughs.mjs status <repo> [--routes <routes.json>] | stamp <repo> <file>... | compile <repo> <run folder>");
    process.exit(2);
  }
} catch (error) {
  if (!(error instanceof WalkthroughError)) throw error;
  console.log(JSON.stringify(error.details));
  process.exit(1);
}
