import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { buildVisualIssues, runGeometryChecks, viewportCaveat } from "./checks";
import type { RawGeometryResult, VisualIssueKind } from "./checks";

interface FixturePage {
  html: string;
  width: number;
}

const CLEAN: FixturePage = {
  width: 800,
  html: `<main><h1>Title</h1><p>Plain paragraph.</p><a href="/a">One</a> <button data-testid="go">Go</button> <input aria-label="q"></main>`,
};

const OVERFLOW: FixturePage = {
  width: 400,
  html: `<main><div data-testid="wide" style="width:900px;height:20px;background:#ccc">wide</div></main>`,
};

const CLIPPED: FixturePage = {
  width: 800,
  html: `<main><div data-testid="clip" style="width:80px;overflow:hidden;white-space:nowrap">A long sentence that does not fit in its box</div></main>`,
};

const OVERLAP: FixturePage = {
  width: 800,
  html: `<main style="position:relative;height:100px"><button data-testid="first" style="position:absolute;left:10px;top:10px;width:120px;height:40px">First</button><a data-testid="second" href="/x" style="position:absolute;left:60px;top:20px;width:120px;height:40px;display:block">Second</a></main>`,
};

const DECOYS: FixturePage = {
  width: 400,
  html: `<style>.skip{position:absolute;left:-9999px;top:0}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}</style>
<main style="position:relative;height:240px">
  <a class="skip" href="#c">Skip to content</a>
  <div data-testid="ellipsis" title="A long sentence that is cut with an ellipsis" style="width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A long sentence that is cut with an ellipsis</div>
  <div data-testid="hidden-wide" aria-hidden="true" style="width:900px;height:10px">hidden wide</div>
  <div style="display:none"><button style="width:100px;height:30px">gone</button></div>
  <div class="sr">Visually hidden</div>
  <a data-testid="parent" href="/p" style="display:inline-block;padding:10px"><span><button data-testid="child" style="width:60px;height:30px">Inside link</button></span></a>
  <div style="position:fixed;left:0;top:100px;width:200px;height:60px;pointer-events:none" aria-hidden="true"><button style="width:100px;height:30px">decor</button></div>
  <button data-testid="under-layer" style="position:absolute;left:0;top:110px;width:100px;height:30px">Under layer</button>
  <div data-testid="scroller" style="width:100px;height:40px;overflow:hidden;position:absolute;left:200px;top:150px"><button style="position:absolute;left:300px;width:80px;height:30px">out of view</button></div>
  <div data-testid="scroll-wide" style="width:100px;overflow-x:auto"><div style="width:600px;height:5px"></div></div>
</main>`,
};

let browser: Browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser.close();
});

async function measure({ fixture }: { fixture: FixturePage }): Promise<RawGeometryResult> {
  const context = await browser.newContext({ viewport: { width: fixture.width, height: 600 } });
  try {
    const page: Page = await context.newPage();
    await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:0}</style></head><body>${fixture.html}</body></html>`);
    return await runGeometryChecks({ page });
  } finally {
    await context.close();
  }
}

function kinds({ raw }: { raw: RawGeometryResult }): VisualIssueKind[] {
  return raw.issues.map((issue) => issue.kind);
}

describe("visual geometry checks", () => {
  it("reports nothing on a clean page", async () => {
    assert.deepEqual((await measure({ fixture: CLEAN })).issues, []);
  });

  it("detects horizontal overflow and names the widest element", async () => {
    const raw = await measure({ fixture: OVERFLOW });
    assert.deepEqual(kinds({ raw }), ["overflow"]);
    assert.equal(raw.issues[0]?.selector, '[data-testid="wide"]');
  });

  it("detects clipped text", async () => {
    const raw = await measure({ fixture: CLIPPED });
    assert.deepEqual(kinds({ raw }), ["clipped-text"]);
    assert.equal(raw.issues[0]?.selector, '[data-testid="clip"]');
  });

  it("detects overlapping interactive elements", async () => {
    const raw = await measure({ fixture: OVERLAP });
    assert.deepEqual(kinds({ raw }), ["overlap"]);
    assert.equal(raw.issues[0]?.otherSelector, '[data-testid="second"]');
  });

  it("ignores every decoy", async () => {
    const raw = await measure({ fixture: DECOYS });
    assert.deepEqual(raw.issues, []);
  });
});

describe("visual issues", () => {
  it("signatures are stable across runs and ignore geometry values", async () => {
    const first = buildVisualIssues({ raw: await measure({ fixture: OVERLAP }), route: "/x", viewportWidth: 800 });
    const second = buildVisualIssues({ raw: await measure({ fixture: OVERLAP }), route: "/x", viewportWidth: 800 });
    assert.equal(first[0]?.signature, second[0]?.signature);
    const moved = { ...(await measure({ fixture: OVERLAP })) };
    moved.issues = moved.issues.map((issue) => ({ ...issue, box: { ...issue.box, x: issue.box.x + 5 }, detail: "different" }));
    assert.equal(buildVisualIssues({ raw: moved, route: "/x", viewportWidth: 800 })[0]?.signature, first[0]?.signature);
    assert.notEqual(buildVisualIssues({ raw: moved, route: "/y", viewportWidth: 800 })[0]?.signature, first[0]?.signature);
    assert.notEqual(buildVisualIssues({ raw: moved, route: "/x", viewportWidth: 390 })[0]?.signature, first[0]?.signature);
  });

  it("an overlap signature does not depend on which element is listed first", () => {
    const box = { x: 0, y: 0, width: 10, height: 10 };
    const base = { kind: "overlap" as const, box, detail: "d" };
    const forward: RawGeometryResult = { viewport: { layoutWidth: 800, documentWidth: 800, hasViewportMeta: true }, overlapTruncated: false, issues: [{ ...base, selector: "a", otherSelector: "b" }] };
    const reverse: RawGeometryResult = { ...forward, issues: [{ ...base, selector: "b", otherSelector: "a" }] };
    assert.equal(buildVisualIssues({ raw: forward, route: "/", viewportWidth: 800 })[0]?.signature, buildVisualIssues({ raw: reverse, route: "/", viewportWidth: 800 })[0]?.signature);
  });

  it("reports the 980 px mobile layout as a caveat, not as an overflow", () => {
    const withoutMeta = viewportCaveat({ viewport: { layoutWidth: 980, documentWidth: 980, hasViewportMeta: false }, deviceWidth: 390 });
    assert.match(withoutMeta ?? "", /980 CSS px.*no viewport meta/);
    assert.equal(viewportCaveat({ viewport: { layoutWidth: 390, documentWidth: 390, hasViewportMeta: true }, deviceWidth: 390 }), null);
  });
});
