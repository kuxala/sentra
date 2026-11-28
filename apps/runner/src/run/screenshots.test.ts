import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { runPathsFor } from "./run-folder";
import { resolveScreenshotLocation, writeScreenshotExclusive } from "./screenshots";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const paths = runPathsFor({ repoPath: "/repo", runId: "2026-11-28-demo" });

describe("screenshot location", () => {
  it("scenario evidence goes to the agent folder with key, purpose, attempt and step in the name", () => {
    const resolved = resolveScreenshotLocation({ paths, scenarioKey: "FN-01-DB", purpose: "test", attemptId: "FN-01-DB-a1", stepIndex: 3, bugId: undefined });
    assert.ok(resolved.ok);
    assert.equal(resolved.location.directory, paths.functionalDir);
    assert.equal(resolved.location.baseName, "FN-01-DB-test-FN-01-DB-a1-step003");
  });

  it("verification and repro evidence never share the initial folder", () => {
    const verify = resolveScreenshotLocation({ paths, scenarioKey: "FN-01-DB", purpose: "verify", attemptId: "V-1", stepIndex: 0, bugId: "SN-1" });
    const repro = resolveScreenshotLocation({ paths, scenarioKey: "FN-01-DB", purpose: "repro", attemptId: "R-1", stepIndex: 0, bugId: "SN-1" });
    assert.ok(verify.ok && repro.ok);
    assert.equal(verify.location.directory, paths.verifyDir);
    assert.equal(repro.location.directory, paths.reproDir);
  });

  it("crawl evidence lives under map/ named by page id, never a made-up scenario key", () => {
    const resolved = resolveScreenshotLocation({ paths, scenarioKey: null, purpose: "map", attemptId: "page-home", stepIndex: 0, bugId: undefined });
    assert.ok(resolved.ok);
    assert.equal(resolved.location.directory, paths.mapDir);
    assert.ok(resolved.location.baseName.startsWith("page-home-map"));
  });

  it("rejects a scenario key without an agent prefix and a keyless test step", () => {
    assert.equal(resolveScreenshotLocation({ paths, scenarioKey: "XX-01", purpose: "test", attemptId: "a", stepIndex: 0, bugId: undefined }).ok, false);
    assert.equal(resolveScreenshotLocation({ paths, scenarioKey: null, purpose: "test", attemptId: "a", stepIndex: 0, bugId: undefined }).ok, false);
  });
});

describe("exclusive write", () => {
  it("never overwrites an existing file", async () => {
    const directory = mkdtempSync(join(tmpdir(), "shots-"));
    folders.push(directory);
    const location = { directory, baseName: "FN-01-DB-test-a1-step000" };
    const first = await writeScreenshotExclusive({ location, data: Buffer.from("first") });
    const second = await writeScreenshotExclusive({ location, data: Buffer.from("second") });
    assert.notEqual(first, second);
    assert.equal(readFileSync(first, "utf8"), "first");
    assert.equal(readFileSync(second, "utf8"), "second");
    assert.equal(dirname(second), directory);
    assert.ok(basename(second).includes("-dup1"));
  });
});
