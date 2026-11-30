// Lumen Supply demo shop fixture. Dependency-free Node, same-origin only, in-memory state.
// Usage: node server.mjs --port <n> [--seed <s>]
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PRODUCTS } from "./src/catalog.js";
import { fileURLToPath } from "node:url";

const FIXTURE_NAME = "sentra-demo-shop";
const FIXTURE_VERSION = "1.0.0";
const HOST = "127.0.0.1";
const DEFAULT_PAYLOAD_BYTES = 200000;
const MAX_PAYLOAD_BYTES = 2000000;
const DEFAULT_HANG_MS = 5000;
const MAX_DELAY_MS = 30000;
const ROOT = dirname(fileURLToPath(import.meta.url));

function fail({ message, code }) {
  process.stderr.write(`${JSON.stringify({ event: "fatal", message })}\n`);
  process.exit(code);
}

function readOption({ name }) {
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === `--${name}`) return args[index + 1];
    if (args[index].startsWith(`--${name}=`)) return args[index].slice(name.length + 3);
  }
  return undefined;
}

function parsePort() {
  const raw = readOption({ name: "port" }) ?? process.env.PORT;
  if (raw === undefined) fail({ message: "missing --port <n> (PORT env also accepted)", code: 2 });
  if (!/^\d+$/.test(raw)) fail({ message: `invalid port "${raw}" (unreplaced {port} placeholder?)`, code: 2 });
  const port = Number(raw);
  if (port < 1 || port > 65535) fail({ message: `port out of range: ${port}`, code: 2 });
  return port;
}

const port = parsePort();
const seed = readOption({ name: "seed" }) ?? "default";
const seedNumber = parseInt(createHash("sha256").update(seed).digest("hex").slice(0, 8), 16);
const orderIdBase = 1000 + (seedNumber % 9000);
const instanceId = `${seed}-${port}-${randomBytes(3).toString("hex")}`;
const startedAt = new Date().toISOString();

const counters = {
  apiRequests: 0,
  itemsRequests: 0,
  itemsServed: 0,
  ordersReceived: 0,
  ordersCreated: 0,
  giftcardRequests: 0,
  redemptions: 0,
  payloadRequests: 0,
};
const lastOrder = { orderId: null, totalCents: null };

function sendJson({ response, status, body }) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(text);
}

function sleep({ ms }) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readBody({ request }) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      } catch {
        resolve(null);
      }
    });
  });
}

/** Optional server-side faults for standalone use: ?delayMs=<n> holds the response, ?status=<n> forces an HTTP error. */
function readServerFault({ url }) {
  const delayRaw = Number(url.searchParams.get("delayMs") ?? 0);
  const statusRaw = Number(url.searchParams.get("status") ?? 0);
  return {
    delayMs: Number.isFinite(delayRaw) ? Math.min(Math.max(delayRaw, 0), MAX_DELAY_MS) : 0,
    status: Number.isInteger(statusRaw) && statusRaw >= 400 && statusRaw <= 599 ? statusRaw : null,
  };
}

/**
 * Second planted bug, active only with `--seed two-bugs` (P4 concurrent-verify fixture): the product detail
 * endpoint swaps two digits of the Cable Tray price (2540 instead of 2450). The list endpoint stays correct.
 */
function productDetail({ product }) {
  if (seed === "two-bugs" && product.id === "cable-tray") return { ...product, priceCents: 2540 };
  return product;
}

async function handleApi({ request, response, url }) {
  counters.apiRequests += 1;
  const { pathname } = url;
  const method = request.method ?? "GET";
  const fault = readServerFault({ url });

  if (pathname === "/api/hang" && method === "GET") {
    const holdMs = Number(url.searchParams.get("ms") ?? DEFAULT_HANG_MS);
    await sleep({ ms: Math.min(Math.max(holdMs, 0), MAX_DELAY_MS) });
    return sendJson({ response, status: 200, body: { held: true } });
  }
  if (pathname === "/api/ping" && method === "GET") {
    if (fault.delayMs > 0) await sleep({ ms: fault.delayMs });
    return sendJson({ response, status: fault.status ?? 200, body: { ok: fault.status === null } });
  }

  let received = null;
  const productMatch = /^\/api\/products\/([a-z0-9-]+)$/.exec(pathname);
  if ((pathname === "/api/products" || productMatch) && method === "GET") {
    counters.itemsRequests += 1;
  } else if (pathname === "/api/orders" && method === "POST") {
    counters.ordersReceived += 1;
    received = await readBody({ request });
  } else if (pathname === "/api/giftcards/redeem" && method === "POST") {
    counters.giftcardRequests += 1;
    received = await readBody({ request });
  } else {
    return sendJson({ response, status: 404, body: { error: "not found" } });
  }

  if (fault.delayMs > 0) await sleep({ ms: fault.delayMs });
  if (fault.status !== null) {
    return sendJson({ response, status: fault.status, body: { error: "injected by query" } });
  }

  if (pathname === "/api/products") {
    counters.itemsServed += 1;
    return sendJson({ response, status: 200, body: { products: PRODUCTS } });
  }
  if (productMatch) {
    const product = PRODUCTS.find((candidate) => candidate.id === productMatch[1]);
    if (product === undefined) return sendJson({ response, status: 404, body: { error: "product not found" } });
    counters.itemsServed += 1;
    return sendJson({ response, status: 200, body: { product: productDetail({ product }) } });
  }
  if (pathname === "/api/orders") {
    const totalCents = Number.isInteger(received?.totalCents) ? received.totalCents : null;
    if (totalCents === null) return sendJson({ response, status: 400, body: { error: "totalCents required" } });
    counters.ordersCreated += 1;
    lastOrder.orderId = `ORD-${orderIdBase + counters.ordersCreated}`;
    lastOrder.totalCents = totalCents;
    return sendJson({ response, status: 201, body: { orderId: lastOrder.orderId, totalCents } });
  }
  counters.redemptions += 1;
  return sendJson({ response, status: 200, body: { code: "GC-5", amountCents: 500 } });
}

async function serveFile({ response, file, contentType }) {
  try {
    const content = await readFile(join(ROOT, file));
    response.writeHead(200, { "content-type": contentType, "cache-control": "no-store" });
    response.end(content);
  } catch {
    sendJson({ response, status: 404, body: { error: "not found" } });
  }
}

function servePayload({ response, url }) {
  counters.payloadRequests += 1;
  const match = /^\/payload(?:\/(\d+))?$/.exec(url.pathname);
  const bytes = match?.[1] === undefined ? DEFAULT_PAYLOAD_BYTES : Number(match[1]);
  if (bytes < 1 || bytes > MAX_PAYLOAD_BYTES) {
    return sendJson({ response, status: 400, body: { error: `bytes must be 1..${MAX_PAYLOAD_BYTES}` } });
  }
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": String(bytes),
    "cache-control": "no-store",
  });
  response.end(Buffer.alloc(bytes, 0x78));
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${HOST}`);
  const { pathname } = url;
  const method = request.method ?? "GET";

  if (pathname === "/__identity" && method === "GET") {
    return sendJson({
      response,
      status: 200,
      body: { fixture: FIXTURE_NAME, version: FIXTURE_VERSION, instanceId, seed, port, pid: process.pid, startedAt },
    });
  }
  if (pathname === "/__state" && method === "GET") {
    return sendJson({ response, status: 200, body: { instanceId, seed, counters, lastOrder } });
  }
  if (pathname === "/payload" || pathname.startsWith("/payload/")) return servePayload({ response, url });
  if (pathname.startsWith("/api/")) {
    handleApi({ request, response, url }).catch(() => {
      if (!response.headersSent) sendJson({ response, status: 500, body: { error: "internal" } });
    });
    return undefined;
  }
  if (pathname === "/redirect-offorigin") {
    response.writeHead(302, { location: "http://example.invalid/redirect", "cache-control": "no-store" });
    return response.end();
  }
  const isPage =
    ["/", "/shop", "/cart", "/checkout", "/account"].includes(pathname) || /^\/(product|order)\/[A-Za-z0-9-]+$/.test(pathname);
  if (isPage) {
    return void serveFile({ response, file: "index.html", contentType: "text/html; charset=utf-8" });
  }
  const sourceMatch = /^\/src\/([a-z-]+)\.(js|css)$/.exec(pathname);
  if (sourceMatch) {
    return void serveFile({
      response,
      file: `src/${sourceMatch[1]}.${sourceMatch[2]}`,
      contentType: sourceMatch[2] === "js" ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
    });
  }
  return sendJson({ response, status: 404, body: { error: "not found" } });
});

/** True when something already accepts connections on the port (guards against wildcard/IPv6 listeners). */
function isPortOccupied({ host }) {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

for (const host of [HOST, "::1"]) {
  if (await isPortOccupied({ host })) fail({ message: `port ${port} already in use on ${host}`, code: 1 });
}

server.once("error", (error) => fail({ message: `listen failed: ${error.code ?? error.message}`, code: 1 }));
server.listen({ port, host: HOST, exclusive: true }, () => {
  process.stdout.write(
    `${JSON.stringify({ event: "listening", url: `http://${HOST}:${port}`, port, seed, instanceId, pid: process.pid })}\n`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
