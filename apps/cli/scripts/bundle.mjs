#!/usr/bin/env node
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * Bundle the CLI into one self-contained `dist/cli.mjs` for npm, with the dashboard, the
 * qa-run-report skill and the runner's repro helpers next to it. `playwright` stays external: it is
 * a runtime dependency pinned in `apps/cli/package.json`.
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
const REPRO_DIR = join(REPO_ROOT, "apps", "runner", "src", "repro");
const OUTPUT = join(DIST_DIR, "cli.mjs");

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

cpSync(DASHBOARD_DIR, join(DIST_DIR, "assets", "dashboard"), { recursive: true });
cpSync(REPORT_SKILL_DIR, join(DIST_DIR, "assets", ".ai", "skills", "qa-run-report"), { recursive: true });
for (const name of readdirSync(REPRO_DIR)) {
  if (name.endsWith(".mjs")) {
    cpSync(join(REPRO_DIR, name), join(DIST_DIR, name));
  }
}

if (process.platform !== "win32") {
  chmodSync(OUTPUT, 0o755);
}

const sizeMb = (statSync(OUTPUT).size / (1024 * 1024)).toFixed(1);
console.log(`Bundled ${relative(REPO_ROOT, OUTPUT)} (${sizeMb} MB) with assets, dashboard and repro helpers.`);
