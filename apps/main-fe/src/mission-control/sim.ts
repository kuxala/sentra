// Simulation data for the Mission Control demo. Times are in demo-seconds.
import type { ActivityEvent, ActivityKind, Agent, AgentKey, AgentState, Finding } from "./types";

export const AGENTS: Agent[] = [
  {
    id: "A-01",
    platform: { os: "macos", icon: "apple", label: "macOS", version: "macOS 14", app: "Chrome", window: "browser" },
    key: "functional", name: "Functional", resp: "Core flows: signup, cart, checkout", kind: "form", url: "staging.acme.dev/checkout", start: 1.5, dur: 34,
    actions: ["open /checkout", 'type #email "qa+01@acme.dev"', 'type #card "4242 4242 4242 4242"', 'click "Place order"', "assert /order/confirmed", "open /account/orders", "assert order #10482 listed"],
    thoughts: ["Checkout is the highest-value flow; testing it first.", "Guest checkout path works with a valid card.", "Next: confirm the order appears in account history."],
  },
  {
    id: "A-02",
    platform: { os: "windows", icon: "windows", label: "Windows", version: "Windows 11", app: "Edge", window: "browser", title: "Catalog · acme" },
    key: "exploratory", name: "Exploratory", resp: "Maps routes, states and edge paths", kind: "list", url: "staging.acme.dev/catalog", start: 1.8, dur: 36,
    actions: ["crawl /catalog", 'open filter "On sale"', "sort by price ↓", "open /product/linen-shirt", "follow 14 outbound links", "map 182 of 248 routes"],
    thoughts: ["Sitemap lists 248 routes; 61 are not linked from navigation.", "Filter + sort combination not covered by existing tests."],
  },
  {
    id: "A-03",
    platform: { os: "linux", icon: "ubuntu", label: "Ubuntu", version: "Ubuntu 22.04", app: "Terminal", window: "terminal" },
    key: "security", name: "Security", resp: "Auth, access control, injection", kind: "terminal", url: "staging.acme.dev/admin/users", start: 2.1, dur: 32, found: [8],
    actions: ["enumerate routes from bundle", "GET /admin → 302 /login", "GET /admin/users (no cookie)", "→ 200 · 4.1kb user list", "capture request + response", "probe IDOR /api/orders/:id", "test SQLi on ?q="],
    log: ["$ probe --target staging.acme.dev", "[routes] 248 found · 19 under /admin", "GET /admin            302 → /login", "GET /admin/users      200  4.1kb", "  ! no session cookie sent", "  ! response contains 312 emails", "[evidence] saved req_0x3f.har", "GET /api/orders/10481 403", "GET /search?q=' OR 1=1 400"],
    thoughts: ["/admin redirects, but nested routes may skip the guard.", "/admin/users returned data with no session — middleware only wraps the index route."],
  },
  {
    id: "A-04",
    platform: { os: "ios", icon: "apple", label: "iOS", version: "iOS 17", device: "iPhone 15", app: "Safari", window: "phone", address: "staging.acme.dev/catalog", viewport: "393 × 852" },
    key: "mobile", name: "Mobile", resp: "Touch flows on iOS + Android viewports", kind: "mobile", url: "iPhone 15 · Safari 17", start: 2.4, dur: 34,
    actions: ["boot iPhone 15 viewport", "tap menu", "scroll /catalog", "tap product card", "add to cart", "open cart drawer"],
    thoughts: ["Testing at 393×852 and 412×915.", "Cart drawer overlaps the keyboard on input focus."],
  },
  {
    id: "A-05",
    platform: { os: "macos", icon: "apple", label: "macOS", version: "macOS 14", app: "Safari", window: "browser", address: "staging.acme.dev/cart" },
    key: "visual", name: "Visual", resp: "Layout regressions vs baseline", kind: "visual", url: "staging.acme.dev/cart @375px", start: 2.7, dur: 33, found: [19],
    actions: ["capture baseline main@a1c03e", "capture current feat@a3f9c21", "diff 42 screens", "flag /cart @375px", "annotate clipped button"],
    thoughts: ["Comparing against the last green build.", "Checkout button is clipped by 14px at 375px width."],
  },
  {
    id: "A-06",
    platform: { os: "windows", icon: "windows", label: "Windows", version: "Windows 11", app: "Chrome", window: "browser", title: "Linen shirt · acme" },
    key: "performance", name: "Performance", resp: "Web vitals, bundle size, slow queries", kind: "perf", url: "staging.acme.dev/product/linen-shirt", start: 3.0, dur: 33, found: [16],
    actions: ["cold load /product/linen-shirt", "trace main thread", "LCP 4.8s (budget 2.5s)", "hero image 2.1MB uncompressed", "check /api/reviews 1.2s"],
    thoughts: ["LCP element is the hero image.", "Image is served at 3200px for a 640px slot."],
  },
  {
    id: "A-07",
    platform: { os: "linux", icon: "linux", label: "Linux", version: "Ubuntu 22.04", app: "Terminal", window: "terminal" },
    key: "api", name: "API", resp: "Contracts, validation, error paths", kind: "api", url: "api.staging.acme.dev", start: 3.3, dur: 32, found: [23],
    actions: ["load openapi.yaml · 64 endpoints", "POST /api/cart/items", "PATCH /api/orders qty=-3", "→ 200 (expected 422)", "fuzz 640 payloads"],
    thoughts: ["Schema says quantity ≥ 1 but server does not enforce it."],
  },
  {
    id: "A-08",
    platform: { os: "android", icon: "android", label: "Android", version: "Android 14", device: "Pixel 8", app: "Chrome", window: "phone", viewport: "412 × 915" },
    key: "chaos", name: "Chaos user", resp: "Double clicks, back button, bad input", kind: "chaos", url: "staging.acme.dev/cart", start: 3.6, dur: 30, found: [12],
    actions: ["open /cart", "enter coupon SAVE12", 'double-click "Apply"', "total = -$12.00", "screenshot evidence", "press back during payment"],
    thoughts: ["Users double-click slow buttons. Trying it on Apply.", "Discount applied twice; total went negative."],
  },
  {
    id: "A-09",
    platform: { os: "linux", icon: "linux", label: "Linux", version: "Ubuntu 22.04", app: "Terminal", window: "terminal" },
    key: "repro", name: "Reproduction", resp: "Reproduces findings deterministically", kind: "terminal", url: "vm-09 · replay", start: 13, dur: 20,
    actions: ["load BUG-12 trace", "replay ×20 concurrent", "reproduced 20/20", "load SEC-03 trace", "reproduced 3/3", "bisect → commit 7e1d0a4"],
    log: ["$ replay BUG-12 --concurrency 20", "run 01..20  ✗ total < 0  (20/20)", "[repro] deterministic · race on cart.couponId", "$ replay SEC-03", "GET /admin/users 200  (3/3)", "$ git bisect … → 7e1d0a4", '  "move admin routes to /admin/*"'],
    thoughts: ["Race condition: two requests read cart before either writes.", "SEC-03 introduced by 7e1d0a4 route refactor."],
  },
  {
    id: "A-10",
    platform: { os: "linux", icon: "linux", label: "Linux", version: "Ubuntu 22.04", app: "Terminal", window: "terminal" },
    key: "verify", name: "Verification", resp: "Retests fixes independently", kind: "verify", url: "vm-10 · fix/BUG-12", start: 22, dur: 12,
    actions: ["checkout fix/BUG-12", "run unit tests", "replay ×20 concurrent", "0/20 negative totals", "regression: checkout suite", "14/14 checks passed"],
    log: ["$ git checkout fix/BUG-12", "$ pnpm test cart  ✓ 38 passed", "$ replay BUG-12 --concurrency 20", "run 01..20  ✓ total ≥ 0  (20/20)", "$ suite checkout  ✓ 14/14", "[verify] fix confirmed"],
    thoughts: ["Fix wraps applyCoupon in a per-cart lock.", "Passed concurrency replay and full checkout regression."],
  },
];

export const FINDINGS: Finding[] = [
  {
    id: "SEC-03", sev: "critical", title: "Admin user list readable without a session", agent: "security", agentId: "A-03", location: "GET /admin/users", stages: [8, 16, 28],
    desc: "Requests to nested /admin routes skip the auth middleware. /admin/users returns all customer emails to unauthenticated clients.",
    expected: "302 redirect to /login, or 401.", actual: "200 OK with a JSON list of 312 users.",
    steps: ["Clear cookies", "GET https://staging.acme.dev/admin/users", "Observe 200 response with user list"],
    file: "src/server/routes/admin.ts",
    diff: [
      { type: "hunk", text: "@@ -4,8 +4,8 @@" },
      { type: "ctx", n: 4, text: "import { requireAdmin } from '../auth';" },
      { type: "ctx", n: 5, text: "" },
      { type: "del", n: 6, text: "router.get('/admin', requireAdmin, dashboard);" },
      { type: "del", n: 7, text: "router.get('/admin/users', listUsers);" },
      { type: "add", n: 6, text: "router.use('/admin', requireAdmin);" },
      { type: "add", n: 7, text: "router.get('/admin', dashboard);" },
      { type: "add", n: 8, text: "router.get('/admin/users', listUsers);" },
    ],
  },
  {
    id: "BUG-12", sev: "high", title: "Coupon applied twice on double submit", agent: "chaos", agentId: "A-08", location: "POST /api/cart/coupon", stages: [12, 17, 21, 25, 30],
    desc: "Submitting the coupon form twice in quick succession applies the discount twice. With a $12 coupon on an empty-ish cart, the order total becomes negative.",
    expected: "Second request rejected with 409; total stays $0.00 or above.", actual: "Both requests return 200; total = -$12.00.",
    steps: ['Add "Canvas tote" ($12.00) to cart', "Enter coupon SAVE12", 'Double-click "Apply" within 150ms', "Observe total: -$12.00"],
    file: "src/cart/applyCoupon.ts",
    diff: [
      { type: "hunk", text: "@@ -38,9 +38,12 @@ export async function applyCoupon" },
      { type: "ctx", n: 38, text: "export async function applyCoupon(cart, code) {" },
      { type: "del", n: 39, text: "  const coupon = await coupons.find(code);" },
      { type: "del", n: 40, text: "  cart.total -= coupon.amount;" },
      { type: "del", n: 41, text: "  return carts.save(cart);" },
      { type: "add", n: 39, text: "  return withLock(cart.id, async () => {" },
      { type: "add", n: 40, text: "    const fresh = await carts.get(cart.id);" },
      { type: "add", n: 41, text: '    if (fresh.couponId) throw new Conflict("coupon already applied");' },
      { type: "add", n: 42, text: "    const coupon = await coupons.find(code);" },
      { type: "add", n: 43, text: "    fresh.total = Math.max(0, fresh.total - coupon.amount);" },
      { type: "add", n: 44, text: "    return carts.save({ ...fresh, couponId: coupon.id });" },
      { type: "add", n: 45, text: "  });" },
      { type: "ctx", n: 46, text: "}" },
    ],
    checks: [
      { name: "Unit: applyCoupon rejects second coupon", agentId: "A-10", result: "pass" },
      { name: "Replay ×20 concurrent double submit", agentId: "A-10", result: "pass" },
      { name: "Total never below $0.00 (fuzz 200 carts)", agentId: "A-10", result: "pass" },
      { name: "Checkout regression suite (14 checks)", agentId: "A-01", result: "pass" },
      { name: "Mobile Safari double-tap", agentId: "A-04", result: "pass" },
    ],
  },
  {
    id: "PERF-04", sev: "medium", title: "LCP 4.8s on product page", agent: "performance", agentId: "A-06", location: "/product/[slug]", stages: [16, 24],
    desc: "Largest Contentful Paint is the hero image, served at 3200px / 2.1MB for a 640px slot.", expected: "LCP under 2.5s on 4G.", actual: "LCP 4.8s (p75 over 5 runs).",
    steps: ["Throttle to Fast 4G", "Cold load /product/linen-shirt", "Read LCP from trace"],
  },
  {
    id: "VIS-07", sev: "low", title: "Checkout button clipped at 375px", agent: "visual", agentId: "A-05", location: "/cart @375px", stages: [19, 27],
    desc: "The sticky checkout bar overflows its container at 375px; the button is clipped by 14px.", expected: "Button fully visible at ≥ 320px.", actual: "Right 14px clipped at 375px.",
    steps: ["Set viewport 375×812", "Open /cart with 1 item", "Inspect sticky footer"],
  },
  {
    id: "API-02", sev: "medium", title: "/api/orders accepts negative quantity", agent: "api", agentId: "A-07", location: "PATCH /api/orders/:id", stages: [23],
    desc: "Server-side validation does not enforce the schema minimum of 1 for quantity.", expected: "422 Unprocessable Entity.", actual: "200 OK; order total reduced.",
    steps: ['PATCH /api/orders/10482 { "qty": -3 }', "Observe 200 response"],
  },
];

/** Demo-seconds at which the run completes. */
export const END = 36;

interface LifecycleLabel {
  kind: ActivityKind;
  verb: string;
}

const LIFE: LifecycleLabel[] = [
  { kind: "finding", verb: "discovered" },
  { kind: "repro", verb: "reproduced" },
  { kind: "fix", verb: "proposed a fix for" },
  { kind: "verify", verb: "retested" },
  { kind: "verify", verb: "verified" },
];

export function findAgent(id: string): Agent {
  const agent = AGENTS.find((a) => a.id === id);
  if (!agent) throw new Error(`Unknown agent ${id}`);
  return agent;
}

export function findFinding(id: string): Finding {
  const finding = FINDINGS.find((f) => f.id === id);
  if (!finding) throw new Error(`Unknown finding ${id}`);
  return finding;
}

export function agentState(a: Agent, t: number): AgentState {
  const local = t - a.start;
  if (local < 0) return { status: "queued", idx: -1, progress: 0, local };
  const step = a.dur / a.actions.length;
  const idx = Math.min(a.actions.length - 1, Math.floor(local / step));
  const progress = Math.min(100, Math.round((local / a.dur) * 100));
  const hit = (a.found ?? []).some((f) => t >= f && t < f + 4);
  const status = progress >= 100 ? "done" : hit ? "found" : "running";
  return { status, idx, progress, local };
}

/** Index of the last lifecycle stage reached at `t`, -1 if not discovered yet. */
export function stageOf(f: Finding, t: number): number {
  let s = -1;
  f.stages.forEach((x, i) => {
    if (t >= x) s = i;
  });
  return s;
}

function actionKind(action: string): ActivityKind {
  if (action.startsWith("GET") || action.startsWith("POST") || action.startsWith("PATCH")) return "request";
  if (action.startsWith("open")) return "nav";
  return "action";
}

/** Activity feed up to `t`, newest first. */
export function events(t: number): ActivityEvent[] {
  const ev: ActivityEvent[] = [];
  AGENTS.forEach((a) => {
    const step = a.dur / a.actions.length;
    ev.push({ t: a.start, agent: a.key, agentId: a.id, kind: "start", text: "Virtual computer started", detail: a.url });
    a.actions.forEach((x, i) => ev.push({ t: a.start + i * step + 0.2, agent: a.key, agentId: a.id, kind: actionKind(x), text: x }));
  });
  FINDINGS.forEach((f) =>
    f.stages.forEach((s, i) => {
      const life = LIFE[i];
      if (!life) return;
      const who = i === 0 ? f.agentId : i < 3 ? "A-09" : "A-10";
      const key: AgentKey = i === 0 ? f.agent : i < 3 ? "repro" : "verify";
      const text = i === 0 ? "Found: " + f.title : life.verb[0]?.toUpperCase() + life.verb.slice(1) + " " + f.id;
      ev.push({ t: s, agent: key, agentId: who, kind: life.kind, finding: f.id, text, detail: i === 0 ? f.location : null });
    }),
  );
  return ev.filter((e) => e.t <= t).sort((a, b) => b.t - a.t);
}

/** Demo-seconds → "mm:ss" of run time (1 demo-second ≈ 7 run seconds). */
export function clock(t: number): string {
  const s = Math.floor(t * 7);
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}
