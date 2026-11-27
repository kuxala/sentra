// Deterministic QA agents (replay mode: scripted steps, no LLM) used to measure infra cost.
// Every step takes an accessibility snapshot (what an LLM/vision agent would observe) and, depending on CAPTURE,
// a screenshot per step + a 2 fps "live stream", or a continuous video.
// Env: MODE=contexts|processes  AGENTS=n  HEADED=0|1  CAPTURE=none|stream|video  ITER=n  BASE=url  OUT=dir  ID_OFFSET=n  DUMP=0|1
const pw = require("playwright");
const fs = require("fs");
const path = require("path");

const { MODE = "contexts", AGENTS = "1", HEADED = "0", CAPTURE = "stream", ITER = "2", BASE = "http://testapp:8099", OUT = "/out", ID_OFFSET = "0", DUMP = "0" } = process.env;
const PAYLOAD = "<img src=x onerror=window.__xss=1>";

// Each task: steps (gold actions an agent must take) + a verdict check. "expect" is the correct verdict.
const TASKS = [
  { name: "functional_qa", build: "fixed", steps: [
    ["goto", "/"], ["click", "link", "Contact"], ["fill", "textbox", "Name", "Ada"], ["fill", "textbox", "Email", "ada@example.test"],
    ["fill", "textbox", "Message", "Hello"], ["click", "button", "Send"]],
    check: async (page) => (await page.locator("#ok").textContent()).includes("Ada"), expect: true },
  { name: "security_xss", build: "buggy", steps: [
    ["goto", "/search"], ["fill", "textbox", "Search", PAYLOAD], ["click", "button", "Go"]],
    check: async (page) => (await page.evaluate(() => window.__xss === 1)), expect: true },
  { name: "bug_repro", build: "buggy", steps: [
    ["goto", "/"], ["click", "link", "Products"], ["click", "link", "Item 3"], ["fill", "spinbutton", "Quantity", "3"], ["click", "button", "Add to cart"]],
    check: async (page) => Number(await page.locator("#total").textContent()) !== 19 * 3, expect: true },
  { name: "repair_verify", build: "fixed", steps: [
    ["goto", "/"], ["click", "link", "Products"], ["click", "link", "Item 3"], ["fill", "spinbutton", "Quantity", "3"], ["click", "button", "Add to cart"]],
    check: async (page) => Number(await page.locator("#total").textContent()) === 19 * 3, expect: true },
];

const launchOptions = { headless: HEADED !== "1", args: ["--disable-dev-shm-usage"] };
const shotDir = path.join(OUT, "shots");
fs.mkdirSync(shotDir, { recursive: true });

async function runTask(browser, agentId, iteration, task, log) {
  const t0 = Date.now();
  const contextOptions = { viewport: { width: 1280, height: 800 } };
  if (CAPTURE === "video") contextOptions.recordVideo = { dir: path.join(OUT, "video"), size: { width: 1280, height: 800 } };
  const context = await browser.newContext(contextOptions);
  const contextMs = Date.now() - t0;
  const page = await context.newPage();
  let streaming = CAPTURE === "stream", frames = 0;
  const stream = (async () => {
    while (streaming) {
      await page.screenshot({ type: "jpeg", quality: 60 }).then(() => frames++).catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
    }
  })();
  let ok = false, error = null, snapshotBytes = 0;
  const dump = [];
  try {
    for (const [index, step] of task.steps.entries()) {
      const snapshot = await page.locator("body").ariaSnapshot().catch(() => "");
      snapshotBytes += snapshot.length;
      if (DUMP === "1") dump.push({ task: task.name, step: index, url: page.url(), snapshot, gold: step });
      const [action, role, name, value] = step;
      if (action === "goto") await page.goto(BASE + role + (role.includes("?") ? "&" : "?") + "build=" + task.build);
      else if (action === "click") await page.getByRole(role, { name, exact: true }).click();
      else if (action === "fill") await page.getByRole(role, { name, exact: true }).fill(value);
      if (CAPTURE === "stream") await page.screenshot({ path: path.join(shotDir, `a${agentId}-i${iteration}-${task.name}-${index}.jpg`), type: "jpeg", quality: 70 });
    }
    ok = (await task.check(page)) === task.expect;
  } catch (e) { error = e.message.split("\n")[0]; }
  streaming = false; await stream;
  await context.close();
  if (DUMP === "1") fs.appendFileSync(path.join(OUT, "steps.jsonl"), dump.map((d) => JSON.stringify(d)).join("\n") + "\n");
  log({ agent: agentId, iteration, task: task.name, ok, error, ms: Date.now() - t0, context_ms: contextMs, steps: task.steps.length, frames, snapshot_bytes: snapshotBytes });
}

async function agent(agentId, sharedBrowser) {
  const logFile = path.join(OUT, `agent-${agentId}.jsonl`);
  const log = (row) => fs.appendFileSync(logFile, JSON.stringify({ mode: MODE, headed: HEADED, capture: CAPTURE, ...row }) + "\n");
  let browser = sharedBrowser, launchMs = 0;
  if (!browser) { const t = Date.now(); browser = await pw.chromium.launch(launchOptions); launchMs = Date.now() - t; }
  log({ agent: agentId, event: "start", launch_ms: launchMs, ts: Date.now() });
  for (let iteration = 0; iteration < Number(ITER); iteration++) {
    for (const task of TASKS) await runTask(browser, agentId, iteration, task, log).catch((e) => log({ agent: agentId, iteration, task: task.name, ok: false, error: e.message }));
  }
  if (!sharedBrowser) await browser.close();
}

(async () => {
  const count = Number(AGENTS), offset = Number(ID_OFFSET);
  let shared = null, sharedLaunch = 0;
  if (MODE === "contexts") { const t = Date.now(); shared = await pw.chromium.launch(launchOptions); sharedLaunch = Date.now() - t; }
  fs.appendFileSync(path.join(OUT, "launch.jsonl"), JSON.stringify({ mode: MODE, shared_launch_ms: sharedLaunch, agents: count }) + "\n");
  await Promise.all(Array.from({ length: count }, (_, i) => agent(offset + i, shared)));
  if (shared) await shared.close();
  console.log("AGENTS DONE");
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
