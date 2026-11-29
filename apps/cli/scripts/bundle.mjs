#!/usr/bin/env node
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * Bundle the CLI into one self-contained `dist/cli.mjs` for npm, with the dashboard, the
 * qa-run-report skill and the runner's repro helpers next to it. `playwright` stays external: it is
 * a runtime dependency pinned in `apps/cli/package.json`.
 *
 * `dist/runner.mjs` is the runner's own CLI (`apps/runner/src/cli.ts`), bundled as a second entry so
 * `sentra runner <command words>` runs it unchanged. The `/sentra` Claude Code skill is copied raw
 * from `.ai/skills/sentra` into `dist/assets/.ai/skills/sentra`, and the checkout files it names
 * (repro contract, contracts schema) into `dist/assets/skill-files/<repo path>`; `sentra init claude`
 * rewrites runner invocations and paths when it writes them (`src/init/claude-skill-rewrite.ts`).
 *
 * Every path is derived from this script's URL, so `npm run bundle -w sentra-qa` works from any cwd.
 */

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_DIR = dirname(SCRIPT_DIR);
const REPO_ROOT = dirname(dirname(CLI_DIR));
const DIST_DIR = join(CLI_DIR, "dist");
const ENTRY = join(CLI_DIR, "src", "cli.ts");
const DASHBOARD_DIR = join(REPO_ROOT, "apps", "main-fe", "dist");
const REPORT_SKILL_DIR = join(REPO_ROOT, ".ai", "skills", "qa-run-report");
const SENTRA_SKILL_DIR = join(REPO_ROOT, ".ai", "skills", "sentra");
const REPRO_DIR = join(REPO_ROOT, "apps", "runner", "src", "repro");
/** Checkout files the `/sentra` skill names; keep in sync with `REFERENCE_FILES` in `src/init/claude-skill-rewrite.ts`. */
const SKILL_REFERENCE_FILES = [
  "apps/runner/src/repro/README.md",
  "apps/runner/src/repro/template.mjs",
  "apps/runner/src/repro/context.ts",
  "packages/contracts/src/run.ts",
];
const OUTPUT = join(DIST_DIR, "cli.mjs");
const RUNNER_ENTRY = join(REPO_ROOT, "apps", "runner", "src", "cli.ts");
const RUNNER_OUTPUT = join(DIST_DIR, "runner.mjs");

/** Playwright is a runtime dependency; the others are its optional or native side packages. */
const EXTERNAL = ["playwright", "playwright-core", "chromium-bidi", "fsevents"];

/**
 * An ESM bundle of CommonJS dependencies still calls `require`, so it needs one of its own. This is
 * the banner esbuild documents for bundle + format: esm + platform: node. The import is renamed so
 * it cannot collide with a `createRequire` the bundled code imports itself.
 */
const BANNER = {
  js: 'import { createRequire as __sentraCreateRequire } from "node:module";\nconst require = __sentraCreateRequire(import.meta.url);',
};

/**
 * The CLI's real entry, imported behind one side-effect import so `@sentra/local-vision` is always
 * resolved into the bundle, even on a build where the CLI does not call it yet. The package has no
 * native deps, so nothing may stay external for it to be loaded at runtime.
 */
const BUNDLE_ENTRY = "sentra:cli-entry";
const BUNDLE_ENTRY_NAMESPACE = "sentra-bundle-entry";
const BUNDLE_ENTRY_SOURCE = `#!/usr/bin/env node
import "@sentra/local-vision";
import "./src/cli.ts";
`;

const bundleEntryPlugin = {
  name: "sentra-bundle-entry",
  setup(context) {
    context.onResolve({ filter: /^sentra:cli-entry$/ }, () => ({
      path: BUNDLE_ENTRY,
      namespace: BUNDLE_ENTRY_NAMESPACE,
    }));
    context.onLoad({ filter: /.*/, namespace: BUNDLE_ENTRY_NAMESPACE }, () => ({
      contents: BUNDLE_ENTRY_SOURCE,
      loader: "js",
      resolveDir: CLI_DIR,
    }));
  },
};

const SERVER_MODULE = /[\\/]apps[\\/]runner[\\/]src[\\/]server\.ts$/;
const SERVER_SELF_START_GUARD =
  "if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {";

/**
 * `apps/runner/src/server.ts` starts the daemon when it is the main module. In a flattened bundle
 * `import.meta.url` is the bundle's own URL, so that guard would be true and every `sentra` command
 * would start a runner. The guard is disarmed at build time only; the source file is not changed.
 */
const noServerSelfStartPlugin = {
  name: "sentra-no-server-self-start",
  setup(context) {
    context.onLoad({ filter: SERVER_MODULE }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      if (!source.includes(SERVER_SELF_START_GUARD)) {
        throw new Error(
          `apps/runner/src/server.ts no longer has the expected self-start guard; update apps/cli/scripts/bundle.mjs`,
        );
      }
      return { contents: source.replace(SERVER_SELF_START_GUARD, "if (false) {"), loader: "ts" };
    });
  },
};

const DAEMON_CLIENT_MODULE = /[\\/]apps[\\/]runner[\\/]src[\\/]composite[\\/]daemon-client\.ts$/;
const DAEMON_SPAWN_SOURCE = `  const serverPath = fileURLToPath(new URL("../server.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), serverPath], {`;
const DAEMON_SPAWN_BUNDLED = `  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "daemon", "start", "--foreground", "--port", String(port)], {`;

/**
 * `startDaemon` spawns `tsx ../server.ts`, which exists only in a checkout. In `dist/runner.mjs` the
 * detached daemon is the bundle itself in `daemon start --foreground` mode, so it needs no `tsx` and
 * finds `harness-child.mjs` and the hooks next to it. Build time only; the source file is not changed.
 */
const bundledDaemonSpawnPlugin = {
  name: "sentra-bundled-daemon-spawn",
  setup(context) {
    context.onLoad({ filter: DAEMON_CLIENT_MODULE }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      if (!source.includes(DAEMON_SPAWN_SOURCE)) {
        throw new Error(
          `apps/runner/src/composite/daemon-client.ts no longer has the expected daemon spawn; update apps/cli/scripts/bundle.mjs`,
        );
      }
      return { contents: source.replace(DAEMON_SPAWN_SOURCE, DAEMON_SPAWN_BUNDLED), loader: "ts" };
    });
  },
};

if (!existsSync(join(DASHBOARD_DIR, "index.html"))) {
  console.error("apps/main-fe/dist/index.html is missing: run `npm run build -w @sentra/main-fe` first.");
  process.exit(1);
}

rmSync(DIST_DIR, { recursive: true, force: true });
mkdirSync(DIST_DIR, { recursive: true });

await build({
  entryPoints: [BUNDLE_ENTRY],
  outfile: OUTPUT,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: EXTERNAL,
  banner: BANNER,
  plugins: [bundleEntryPlugin, noServerSelfStartPlugin],
  logLevel: "warning",
});

await build({
  entryPoints: [RUNNER_ENTRY],
  outfile: RUNNER_OUTPUT,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: EXTERNAL,
  banner: BANNER,
  plugins: [noServerSelfStartPlugin, bundledDaemonSpawnPlugin],
  logLevel: "warning",
});
// The runner source's `#!/usr/bin/env tsx` would be wrong for a plain JavaScript bundle.
writeFileSync(RUNNER_OUTPUT, readFileSync(RUNNER_OUTPUT, "utf8").replace(/^#!\/usr\/bin\/env tsx\n/, "#!/usr/bin/env node\n"));

cpSync(DASHBOARD_DIR, join(DIST_DIR, "assets", "dashboard"), { recursive: true });
cpSync(REPORT_SKILL_DIR, join(DIST_DIR, "assets", ".ai", "skills", "qa-run-report"), { recursive: true });
cpSync(SENTRA_SKILL_DIR, join(DIST_DIR, "assets", ".ai", "skills", "sentra"), { recursive: true });
for (const path of SKILL_REFERENCE_FILES) {
  cpSync(join(REPO_ROOT, path), join(DIST_DIR, "assets", "skill-files", path));
}
for (const name of readdirSync(REPRO_DIR)) {
  if (name.endsWith(".mjs")) {
    cpSync(join(REPRO_DIR, name), join(DIST_DIR, name));
  }
}

if (process.platform !== "win32") {
  chmodSync(OUTPUT, 0o755);
}

const sizeMb = (statSync(OUTPUT).size / (1024 * 1024)).toFixed(1);
console.log(`Bundled ${relative(REPO_ROOT, OUTPUT)} (${sizeMb} MB) and ${relative(REPO_ROOT, RUNNER_OUTPUT)} with assets, dashboard, skills and repro helpers.`);
