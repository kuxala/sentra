import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ObservedError } from "@sentra/contracts";
import { collectSameOriginLinks, openPathFor, summarizeAutoChecks } from "./auto-check";
import type { AutoCheckEvidence, AutoCheckImageState, AutoCheckLinkResult } from "./auto-check";

const PATH = "/pricing";

function evidence({ overrides = {} as Partial<AutoCheckEvidence> }: { overrides?: Partial<AutoCheckEvidence> } = {}): AutoCheckEvidence {
  return {
    path: PATH,
    status: 200,
    errors: [],
    issues: [],
    images: [{ src: "http://localhost:3000/logo.png", complete: true, naturalWidth: 64 }],
    links: [{ url: "http://localhost:3000/about", status: 200, error: null }],
    ...overrides,
  };
}

function error({ kind, text, injected = false }: { kind: ObservedError["kind"]; text: string; injected?: boolean }): ObservedError {
  return { kind, text, injected };
}

function link({ url, status, error: message = null }: { url: string; status: number | null; error?: string | null }): AutoCheckLinkResult {
  return { url, status, error: message };
}

function image({ src, complete = true, naturalWidth = 10 }: { src: string; complete?: boolean; naturalWidth?: number }): AutoCheckImageState {
  return { src, complete, naturalWidth };
}

describe("summarizeAutoChecks", () => {
  it("passes when status, errors, layout, images and links are clean", () => {
    const summary = summarizeAutoChecks({ evidence: evidence() });
    assert.equal(summary.status, "PASS");
    assert.equal(summary.reasons.length, 0);
    assert.equal(summary.observed, `PASS: auto-check ${PATH}: status 200, no console errors, no layout issues, images loaded, 1/1 links OK`);
  });

  it("fails on a 500 main-document status", () => {
    const summary = summarizeAutoChecks({ evidence: evidence({ overrides: { status: 500 } }) });
    assert.equal(summary.status, "FAIL");
    assert.match(summary.observed, /HTTP 500 for \/pricing/);
  });

  it("fails when no HTTP status was captured", () => {
    const summary = summarizeAutoChecks({ evidence: evidence({ overrides: { status: null } }) });
    assert.equal(summary.status, "FAIL");
    assert.match(summary.observed, /no HTTP status for \/pricing/);
  });

  it("fails on a console error but ignores injected faults and resource-load noise", () => {
    const failing = summarizeAutoChecks({
      evidence: evidence({ overrides: { errors: [error({ kind: "console", text: "TypeError: x is undefined" })] } }),
    });
    assert.equal(failing.status, "FAIL");
    assert.match(failing.observed, /1 console\/page errors: TypeError: x is undefined/);

    const ignored = summarizeAutoChecks({
      evidence: evidence({
        overrides: {
          errors: [
            error({ kind: "console", text: "injected failure", injected: true }),
            error({ kind: "page", text: "injected page failure", injected: true }),
            error({ kind: "console", text: "Failed to load resource: the server responded with 404" }),
            error({ kind: "request", text: "GET http://localhost:3000/x: HTTP 404" }),
          ],
        },
      }),
    });
    assert.equal(ignored.status, "PASS");
  });

  it("fails on a broken image and lists its URL", () => {
    const summary = summarizeAutoChecks({
      evidence: evidence({ overrides: { images: [image({ src: "http://localhost:3000/missing.png", complete: false, naturalWidth: 0 })] } }),
    });
    assert.equal(summary.status, "FAIL");
    assert.match(summary.observed, /broken images: http:\/\/localhost:3000\/missing\.png/);
  });

  it("fails on a 404 link and names method, URL and status", () => {
    const summary = summarizeAutoChecks({
      evidence: evidence({ overrides: { links: [link({ url: "http://localhost:3000/gone", status: 404 })] } }),
    });
    assert.equal(summary.status, "FAIL");
    assert.match(summary.observed, /broken links: GET http:\/\/localhost:3000\/gone 404/);
  });

  it("fails on a link whose request threw", () => {
    const summary = summarizeAutoChecks({
      evidence: evidence({ overrides: { links: [link({ url: "http://localhost:3000/boom", status: null, error: "socket hang up" })] } }),
    });
    assert.equal(summary.status, "FAIL");
    assert.match(summary.observed, /GET http:\/\/localhost:3000\/boom socket hang up/);
  });

  it("fails on a layout issue with its kind and selector", () => {
    const summary = summarizeAutoChecks({
      evidence: evidence({
        overrides: {
          issues: [{ kind: "overflow", selector: "div.hero", otherSelector: null, box: { x: 0, y: 0, width: 900, height: 20 }, detail: "wider than viewport" }],
        },
      }),
    });
    assert.equal(summary.status, "FAIL");
    assert.match(summary.observed, /layout issues: overflow div\.hero/);
  });

  it("caps each failure list at three items", () => {
    const summary = summarizeAutoChecks({
      evidence: evidence({
        overrides: {
          links: [
            link({ url: "http://localhost:3000/a", status: 404 }),
            link({ url: "http://localhost:3000/b", status: 404 }),
            link({ url: "http://localhost:3000/c", status: 404 }),
            link({ url: "http://localhost:3000/d", status: 500 }),
          ],
        },
      }),
    });
    assert.match(summary.observed, /\+1 more/);
  });
});

describe("collectSameOriginLinks", () => {
  it("keeps same-origin links, dedupes, drops current/fragment/non-HTTP and third-party links, and caps the list", () => {
    const hrefs = [
      "http://localhost:3000/",
      "http://localhost:3000/about",
      "http://localhost:3000/about",
      "http://localhost:3000/about#team",
      "#section",
      "mailto:hi@example.com",
      "tel:+123",
      "http://elsewhere.example.com/third-party",
      "https://localhost:3000/tls",
      ...Array.from({ length: 25 }, (_unused, index) => `http://localhost:3000/page-${String(index)}`),
    ];
    const links = collectSameOriginLinks({ hrefs, currentUrl: "http://localhost:3000/", limit: 20 });
    assert.equal(links.length, 20);
    assert.equal(links[0], "http://localhost:3000/about");
    assert.equal(links[1], "http://localhost:3000/page-0");
    assert.equal(links.includes("http://elsewhere.example.com/third-party"), false);
    assert.equal(links.includes("https://localhost:3000/tls"), false);
    assert.equal(links.includes("http://localhost:3000/"), false);
    assert.equal(new Set(links).size, 20);
  });

  it("returns nothing when the current URL is not HTTP(S)", () => {
    assert.deepEqual(collectSameOriginLinks({ hrefs: ["http://localhost:3000/x"], currentUrl: "about:blank", limit: 20 }), []);
  });
});

describe("openPathFor", () => {
  it("turns the absolute auto-check URL into a path the executor resolves on the transport origin", () => {
    assert.equal(openPathFor({ url: "http://localhost:5180/pricing?plan=pro" }), "/pricing?plan=pro");
    assert.equal(openPathFor({ url: "http://localhost:5180" }), "/");
  });
});
