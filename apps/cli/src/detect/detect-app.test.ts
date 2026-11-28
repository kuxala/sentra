import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { CliConfigSchema, DetectResultSchema } from "@sentra/contracts";
import type { CliConfig, DetectResult, DetectedApp } from "@sentra/contracts";
import { detectApp } from "./detect-app";

type NotFoundResult = Extract<DetectResult, { kind: "not-found" }>;

interface FixtureContext {
  result: DetectResult;
  repoPath: string;
}

interface FixtureParams {
  files: Record<string, string>;
  config?: CliConfig;
  check: (context: FixtureContext) => void;
}

interface PackageJsonFixture {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  workspaces?: string[];
}

const createdRepos: string[] = [];

function packageJsonText({
  scripts,
  dependencies,
  devDependencies,
  workspaces,
}: PackageJsonFixture): string {
  return JSON.stringify(
    { name: "fixture", private: true, scripts, dependencies, devDependencies, workspaces },
    null,
    2,
  );
}

function fixture({ files, config, check }: FixtureParams): void {
  const repoPath = mkdtempSync(join(tmpdir(), "sentra-detect-"));
  createdRepos.push(repoPath);
  for (const [name, text] of Object.entries(files)) {
    const path = join(repoPath, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  check({
    result: detectApp({ repoPath, config: config ?? CliConfigSchema.parse({}) }),
    repoPath,
  });
}

afterEach(() => {
  for (const repoPath of createdRepos.splice(0)) {
    rmSync(repoPath, { recursive: true, force: true });
  }
});

function expectDetected(result: DetectResult): DetectedApp {
  const parsed = DetectResultSchema.parse(result);
  assert.ok(parsed.kind === "detected", `expected detected, got ${JSON.stringify(parsed)}`);
  assert.doesNotMatch(
    parsed.app.startCommandTemplate,
    /[;&|<>$()`\r\n]/,
    "start command must carry no shell metacharacters",
  );
  return parsed.app;
}

function expectNotFound(result: DetectResult): NotFoundResult {
  const parsed = DetectResultSchema.parse(result);
  assert.ok(parsed.kind === "not-found", `expected not-found, got ${JSON.stringify(parsed)}`);
  return parsed;
}

describe("detectApp", () => {
  it("builds the npm template for a Vite app", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "vite" },
          devDependencies: { vite: "^7.0.0" },
        }),
        "package-lock.json": "{}",
      },
      check: ({ result }) => {
        assert.deepEqual(expectDetected(result), {
          appDir: ".",
          packageManager: "npm",
          scriptName: "dev",
          framework: "vite",
          portBinding: "flag",
          startCommandTemplate: "npm run dev -- --port {port} --strictPort",
          source: "detected",
          warnings: [],
        });
      },
    });
  });

  it("builds the pnpm template for a Next app", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "next dev" },
          dependencies: { next: "^15.0.0" },
        }),
        "pnpm-lock.yaml": "",
      },
      check: ({ result }) => {
        const app = expectDetected(result);
        assert.deepEqual(app, {
          appDir: ".",
          packageManager: "pnpm",
          scriptName: "dev",
          framework: "next",
          portBinding: "flag",
          startCommandTemplate: "pnpm run dev -p {port}",
          source: "detected",
          warnings: [],
        });
      },
    });
  });

  it("keeps the env binding for a CRA start script", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { start: "react-scripts start" },
          dependencies: { "react-scripts": "5.0.1" },
        }),
      },
      check: ({ result }) => {
        assert.deepEqual(expectDetected(result), {
          appDir: ".",
          packageManager: "npm",
          scriptName: "start",
          framework: "cra",
          portBinding: "env",
          startCommandTemplate: "npm run start",
          source: "detected",
          warnings: [],
        });
      },
    });
  });

  it("treats the demo-shop node server as unknown with env binding", () => {
    fixture({
      files: {
        "package.json": packageJsonText({ scripts: { start: "node server.mjs" } }),
      },
      check: ({ result }) => {
        assert.deepEqual(expectDetected(result), {
          appDir: ".",
          packageManager: "npm",
          scriptName: "start",
          framework: "unknown",
          portBinding: "env",
          startCommandTemplate: "npm run start",
          source: "detected",
          warnings: [],
        });
      },
    });
  });

  it("drops the framework args and warns when the script sets its own port", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "vite --port 3000" },
          devDependencies: { vite: "^7.0.0" },
        }),
      },
      check: ({ result }) => {
        const app = expectDetected(result);
        assert.equal(app.framework, "vite");
        assert.equal(app.portBinding, "env");
        assert.equal(app.startCommandTemplate, "npm run dev");
        assert.deepEqual(app.warnings, [
          "the dev script sets its own port; set startCommand in sentra.config.json if Sentra cannot reach the app",
        ]);
      },
    });
  });

  it("skips cross-env and env assignments when reading the framework token", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "cross-env NODE_ENV=dev vite" },
          devDependencies: { vite: "^7.0.0" },
        }),
      },
      check: ({ result }) => {
        const app = expectDetected(result);
        assert.equal(app.framework, "vite");
        assert.equal(app.startCommandTemplate, "npm run dev -- --port {port} --strictPort");
      },
    });
  });

  it("uses the config startCommand when it is set", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "vite" },
          devDependencies: { vite: "^7.0.0" },
        }),
      },
      config: CliConfigSchema.parse({ startCommand: "node server.mjs --port {port}" }),
      check: ({ result }) => {
        assert.deepEqual(expectDetected(result), {
          appDir: ".",
          packageManager: "npm",
          scriptName: "custom",
          framework: "unknown",
          portBinding: "flag",
          startCommandTemplate: "node server.mjs --port {port}",
          source: "config",
          warnings: [],
        });
      },
    });
  });

  it("reports a missing dev and start script with the startCommand hint", () => {
    fixture({
      files: { "package.json": packageJsonText({}) },
      check: ({ result }) => {
        const notFound = expectNotFound(result);
        assert.equal(notFound.reason, "no dev or start script");
        assert.equal(
          notFound.hint,
          "add startCommand (with {port}) to sentra.config.json",
        );
      },
    });
  });

  it("reads the bun lockfile", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "vite" },
          devDependencies: { vite: "^7.0.0" },
        }),
        "bun.lockb": "",
      },
      check: ({ result }) => {
        const app = expectDetected(result);
        assert.equal(app.packageManager, "bun");
        assert.equal(app.startCommandTemplate, "bun run dev --port {port} --strictPort");
      },
    });
  });

  it("hints at appDir for a workspace root without scripts", () => {
    fixture({
      files: { "package.json": packageJsonText({ workspaces: ["apps/*"] }) },
      check: ({ result }) => {
        const notFound = expectNotFound(result);
        assert.equal(notFound.reason, "no dev or start script");
        assert.equal(notFound.hint, "set appDir to your app's folder in sentra.config.json");
      },
    });
  });

  it("reports a missing package.json with the appDir hint", () => {
    fixture({
      files: {},
      check: ({ result, repoPath }) => {
        const notFound = expectNotFound(result);
        assert.equal(notFound.reason, `no package.json in ${repoPath}`);
        assert.equal(notFound.hint, "set appDir in sentra.config.json");
      },
    });
  });

  it("reports invalid JSON with the parse message", () => {
    fixture({
      files: { "package.json": '{ "scripts": ' },
      check: ({ result }) => {
        const notFound = expectNotFound(result);
        assert.match(notFound.reason, /^invalid package\.json: /);
        assert.equal(notFound.hint, "fix package.json, or set startCommand in sentra.config.json");
      },
    });
  });

  it("falls back to the framework dependencies when the script token is unknown", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "node server.mjs" },
          devDependencies: { next: "^15.0.0" },
        }),
      },
      check: ({ result }) => {
        const app = expectDetected(result);
        assert.equal(app.framework, "next");
        assert.equal(app.startCommandTemplate, "npm run dev -- -p {port}");
      },
    });
  });

  it("skips the npx prefix when reading the framework token", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "npx vite --host 127.0.0.1" },
          devDependencies: { vite: "^7.0.0" },
        }),
      },
      check: ({ result }) => {
        const app = expectDetected(result);
        assert.equal(app.framework, "vite");
        assert.equal(app.startCommandTemplate, "npm run dev -- --port {port} --strictPort");
      },
    });
  });

  it("prefers the dev script over start", () => {
    fixture({
      files: {
        "package.json": packageJsonText({
          scripts: { dev: "vite", start: "vite preview" },
          devDependencies: { vite: "^7.0.0" },
        }),
      },
      check: ({ result }) => {
        const app = expectDetected(result);
        assert.equal(app.scriptName, "dev");
        assert.equal(app.startCommandTemplate, "npm run dev -- --port {port} --strictPort");
      },
    });
  });

  it("uses a root lockfile when appDir points at a workspace folder", () => {
    fixture({
      files: {
        "package.json": packageJsonText({ workspaces: ["apps/*"] }),
        "pnpm-lock.yaml": "",
        "apps/web/package.json": packageJsonText({
          scripts: { dev: "astro dev" },
          devDependencies: { astro: "^5.0.0" },
        }),
      },
      config: CliConfigSchema.parse({ appDir: "apps/web" }),
      check: ({ result }) => {
        const app = expectDetected(result);
        assert.equal(app.appDir, "apps/web");
        assert.equal(app.packageManager, "pnpm");
        assert.equal(app.framework, "astro");
        assert.equal(app.startCommandTemplate, "pnpm run dev --port {port}");
      },
    });
  });
});
