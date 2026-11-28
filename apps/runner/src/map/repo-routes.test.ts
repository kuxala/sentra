import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { discoverRepoRoutes } from "./repo-routes";
import type { RouteMap } from "@sentra/contracts";

interface FixtureParams { files: Record<string, string>; check: (map: RouteMap) => void }
async function fixture({ files, check }: FixtureParams): Promise<void> {
  const repoPath = await mkdtemp(join(tmpdir(), "sentra-routes-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      const path = join(repoPath, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    check(await discoverRepoRoutes({ repoPath, runId: "fixture", appUrl: "http://localhost:3000" }));
  } finally {
    await rm(repoPath, { recursive: true, force: true });
  }
}

describe("repository React Router discovery", () => {
  it("finds nested object routes, index routes and unresolved dynamic patterns", async () => {
    await fixture({ files: { "src/router.tsx": `import { createBrowserRouter } from 'react-router-dom';
      const routes = [{path: '/teams', children: [{index: true}, {path: ':teamId', children: [{path: 'edit'}]}]}];
      createBrowserRouter(routes);` }, check: (map) => {
      assert.deepEqual(map.routes.map((route) => route.pathPattern), ["/teams", "/teams/:teamId", "/teams/:teamId/edit"]);
      assert.deepEqual(map.routes.find((route) => route.pathPattern === "/teams/:teamId")?.concreteUrls, []);
      assert.ok(map.unsupportedRouterDetails.some((gap) => gap.includes("Untested dynamic")));
    } });
  });

  it("finds nested elements and resolves transitive imports without executing source", async () => {
    await fixture({ files: {
      "src/App.tsx": `import { Route, Routes } from 'react-router-dom'; import Page from './Page';
        <Routes><Route element={<Layout />}><Route path="/users"><Route index element={<Page/>}/><Route path={':id'} element={<Page/>}/></Route></Route></Routes>`,
      "src/Page.tsx": `import './shared'; export default function Page() { throw new Error('must never execute'); }`,
      "src/shared.ts": "export const shared = true;",
    }, check: (map) => {
      assert.deepEqual(map.routes.map((route) => route.pathPattern), ["/users", "/users/:id"]);
      assert.ok(map.routes.every((route) => route.dependencyFiles.includes("src/shared.ts")));
      assert.ok(map.routes.every((route) => route.mapping.status === "unknown"));
    } });
  });

  it("expands an imported static route manifest used by Route.map", async () => {
    await fixture({ files: {
      "src/App.jsx": `import { Route } from 'react-router-dom'; import { STATIC_ROUTES } from './routes'; import './pages';
        <Routes>{STATIC_ROUTES.map(({path}) => <Route path={path} element={<Page/>}/>)}</Routes>`,
      "src/routes.js": `export const STATIC_ROUTES = [{path: '/', component: 'Home'}, {path: '/about', component: 'About'}];`,
      "src/pages.js": `const Home = lazy(() => import('./Home'));`,
      "src/Home.jsx": `export default function Home() { return null; }`,
    }, check: (map) => {
      assert.deepEqual(map.routes.map((route) => route.pathPattern), ["/", "/about"]);
      assert.ok(map.routes.every((route) => route.sourceFiles.includes("src/routes.js")));
      assert.ok(map.routes.every((route) => route.sourceFiles.includes("src/App.jsx")));
      assert.ok(map.routes.every((route) => route.dependencyFiles.includes("src/Home.jsx")));
    } });
  });

  it("does not treat unrelated path data as object routes", async () => {
    await fixture({ files: { "data.ts": `export const navigation = [{path: '/not-a-route'}];` }, check: (map) => {
      assert.equal(map.routes.length, 0);
      assert.ok(map.unsupportedRouterDetails.some((gap) => gap.includes("crawl-only")));
    } });
  });

  it("retains computed-path, shared-source and unresolved-import gaps", async () => {
    await fixture({ files: { "App.tsx": `import { createBrowserRouter } from 'react-router-dom'; import Missing from './missing';
      createBrowserRouter([{path: '/known'}, {path: computed}, {...extra}]);` }, check: (map) => {
      assert.deepEqual(map.routes.map((route) => route.pathPattern), ["/known"]);
      assert.ok(map.unsupportedRouterDetails.some((gap) => gap.includes("computed object")));
      assert.ok(map.unsupportedRouterDetails.some((gap) => gap.includes("unresolved import ./missing")));
      assert.ok(map.unsupportedRouterDetails.some((gap) => gap.includes("spread route")));
    } });
  });
});
