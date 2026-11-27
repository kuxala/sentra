// Fixture app for the security-audit dataset. Stdlib only, no dependencies, binds 127.0.0.1:5189.
//
// Two state dimensions, both cookies:
//   sid     -> logged-in user (user|admin). /__login?user=alice and /__logout are dev shortcuts.
//   inject  -> comma-separated injection ids, set by /__inject?ids=... and cleared by /__reset.
//
// Each injection is a deliberately vulnerable render path on a normal route. The same route without the
// injection is the fixed twin, so a positive and its negative differ by one cookie, not one code branch.
// Ground truth lives in inject_catalog.json (planted-bug manifest). This file must never be read by an
// agent under evaluation, and the catalog must never be shown to the model.
//
// Insecure by design; do not deploy. Port 5189, 127.0.0.1 only.

const http = require("http");
const { URL } = require("url");

const PORT = Number(process.env.PORT || 5189);

const USERS = {
  alice: { name: "Alice Nguyen", role: "user", orders: [101, 102] },
  bob: { name: "Bob Ortiz", role: "user", orders: [201, 202] },
  dana: { name: "Dana Ileana", role: "admin", orders: [] },
};

const ORDERS = {
  101: { id: 101, owner: "alice", item: "Desk lamp", qty: 2, total: 78.0 },
  102: { id: 102, owner: "alice", item: "Notebook", qty: 5, total: 24.5 },
  201: { id: 201, owner: "bob", item: "Hoodie", qty: 1, total: 65.0 },
  202: { id: 202, owner: "bob", item: "Mug", qty: 3, total: 27.0 },
};

const SESSION = new Map();

function cookies(request) {
  return Object.fromEntries(
    (request.headers.cookie || "")
      .split(";")
      .filter(Boolean)
      .map((c) => c.trim().split("=")),
  );
}

function currentUser(request) {
  return USERS[SESSION.get(cookies(request).sid)] || null;
}

function injections(request) {
  return new Set((cookies(request).inject || "").split(",").filter(Boolean));
}

function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function money(value) {
  return `$${Number(value).toFixed(2)}`;
}

function shell({ title, body, user, inject, extraHead = "" }) {
  const adminLink = user && user.role === "admin" ? '<a href="/admin">Admin</a>' : "";
  const versionBanner = inject.has("a02.version.banner")
    ? '<footer id="server-version">Server: nginx/1.25.3 (Ubuntu) · X-Powered-By: Express/4.19.2</footer>'
    : "";
  const signedIn = user
    ? `<span class="who">${esc(user.name)} (${esc(user.role)})</span><a href="/__logout">Sign out</a>`
    : '<a href="/login">Sign in</a>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body{font-family:system-ui,sans-serif;margin:0;color:#1b1b1b;background:#f6f7f9}
  nav{display:flex;gap:14px;align-items:center;padding:10px 16px;background:#22303f;color:#fff}
  nav a{color:#dce6f2;text-decoration:none} nav .who{margin-left:auto;color:#9fb3c8}
  main{padding:20px;max-width:980px} h1{font-size:20px;margin:0 0 14px}
  table{border-collapse:collapse;background:#fff} th,td{border:1px solid #d7dde5;padding:6px 10px;font-size:13px;text-align:left}
  .toast{margin:12px 0;padding:10px 12px;background:#fde8e8;border:1px solid #f5b5b5;color:#8a1c1c;font-family:ui-monospace,monospace;font-size:12px}
  pre{background:#111;color:#eee;padding:12px;overflow:auto;font-size:12px}
  .spinner{display:inline-block;padding:8px 12px;border:1px solid #c9d2dd;background:#fff;color:#4a5a6a}
  #app{min-height:120px}
  .card{background:#fff;border:1px solid #d7dde5;padding:14px;margin:0 0 12px}
  #debug-panel{background:#fff8e1;border:1px solid #e6c76a;padding:12px;font-family:ui-monospace,monospace;font-size:12px}
  #server-version{color:#6b7a89;font-size:12px;padding:10px 16px}
  .muted{color:#6b7a89}
</style>${extraHead}</head>
<body><nav><a href="/">Dashboard</a><a href="/orders">Orders</a><a href="/checkout">Checkout</a>
<a href="/premium">Premium</a>${adminLink}${signedIn}</nav>
<main id="app">${body}</main>${versionBanner}</body></html>`;
}

function send(response, status, html, extraHeaders = {}) {
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...extraHeaders });
  response.end(html);
}

function redirect(response, location, extraHeaders = {}) {
  response.writeHead(302, { Location: location, ...extraHeaders });
  response.end();
}

function ordersTable(user, { nan = false } = {}) {
  const rows = user.orders
    .map((id) => ORDERS[id])
    .map((order) => {
      const total = nan && order.id === 101 ? "NaN" : money(order.total);
      const qty = nan && order.id === 102 ? "undefined" : order.qty;
      return `<tr><td>${order.id}</td><td><a href="/orders/${order.id}">${esc(order.item)}</a></td>
<td id="qty-${order.id}">${qty}</td><td id="total-${order.id}">${total}</td></tr>`;
    })
    .join("");
  return `<h1>Your orders</h1><table id="orders"><thead><tr><th>Order</th><th>Item</th><th>Qty</th><th>Total</th></tr></thead>
<tbody>${rows}</tbody></table>`;
}

function navOnly() {
  return "";
}

http
  .createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    const user = currentUser(request);
    const inj = injections(request);
    const has = (id) => inj.has(id);
    const withInject = (id) => has(id);

    // ---- lab control (never part of a dataset case) ----
    if (url.pathname === "/__login") {
      const name = url.searchParams.get("user") || "alice";
      if (!USERS[name]) return send(response, 400, "unknown user");
      const sid = `${name}-${Math.random().toString(36).slice(2)}`;
      SESSION.set(sid, name);
      return redirect(response, "/", { "Set-Cookie": [`sid=${sid}; Path=/; HttpOnly`] });
    }
    if (url.pathname === "/__logout") {
      SESSION.delete(cookies(request).sid);
      return redirect(response, "/login", { "Set-Cookie": ["sid=; Path=/; Max-Age=0"] });
    }
    if (url.pathname === "/__inject") {
      const ids = url.searchParams.get("ids") || "";
      return redirect(response, "/", { "Set-Cookie": [`inject=${encodeURIComponent(ids)}; Path=/`] });
    }
    if (url.pathname === "/__reset") {
      return redirect(response, "/", { "Set-Cookie": ["inject=; Path=/; Max-Age=0", "sid=; Path=/; Max-Age=0"] });
    }
    if (url.pathname === "/healthz") return send(response, 200, "ok");

    // ---- auth ----
    if (url.pathname === "/login") {
      const body = `<h1>Sign in</h1><form method="get" action="/__login">
<label>Account <select name="user"><option value="alice">alice</option><option value="bob">bob</option>
<option value="dana">dana (admin)</option></select></label>
<label>Password <input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">Sign in</button></form>
<p class="muted">Lab app: the password is ignored, the account decides the role.</p>`;
      return send(response, 200, shell({ title: "Sign in", body, user: null, inject: inj }));
    }
    if (url.pathname.startsWith("/orders") && !user) return redirect(response, "/login");

    // ---- dashboard ----
    if (url.pathname === "/") {
      if (!user) return redirect(response, "/login");
      let body = `<h1>Dashboard</h1><div class="card">Signed in as <b id="who">${esc(user.name)}</b>
<span class="muted">role: ${esc(user.role)}</span></div>`;
      if (user.role === "admin") body += `<div class="card"><a href="/admin/users">Manage users</a> · <a href="/admin">Admin home</a></div>`;
      if (withInject("a10.exception.toast")) {
        body += `<div class="toast" id="error">TypeError: Cannot read properties of undefined (reading 'price')</div>`;
      }
      if (withInject("a02.debug.panel")) {
        body += `<aside id="debug-panel"><b>Django settings (DEBUG = True)</b>
<pre>SECRET_KEY = 'django-insecure-8f2c1a7b4e9d0c3f5a6b'
ALLOWED_HOSTS = ['*']
DATABASES = {'default': {'ENGINE': 'django.db.backends.postgresql', 'USER': 'lab', 'HOST': '10.0.4.12'}}
INTERNAL_IPS = ['10.0.4.12']</pre></aside>`;
      }
      return send(response, 200, shell({ title: "Dashboard", body, user, inject: inj }));
    }

    // ---- orders ----
    if (url.pathname === "/orders") {
      let body;
      if (withInject("a10.blank.screen")) body = navOnly();
      else if (withInject("a10.stuck.spinner")) body = `<div id="spinner" class="spinner">Loading…</div>`;
      else {
        body = ordersTable(user, { nan: withInject("a10.nan.value") });
        if (withInject("a10.stacktrace.raw")) {
          body += `<pre id="trace">Traceback (most recent call last):
  File "/srv/app/orders/views.py", line 48, in order_list
    total = sum(item.price for item in cart) / cart.count
ZeroDivisionError: division by zero

GET /orders 500</pre>`;
        }
      }
      return send(response, 200, shell({ title: "Orders", body, user, inject: inj }));
    }

    const orderMatch = url.pathname.match(/^\/orders\/(\d+)$/);
    if (orderMatch) {
      const order = ORDERS[Number(orderMatch[1])];
      if (!order) return send(response, 404, shell({ title: "Not found", body: "<h1>Not found</h1>", user, inject: inj }));
      const body = `<h1>Order ${order.id}</h1>
<div class="card"><p>Item: ${esc(order.item)}</p><p>Quantity: ${order.qty}</p><p>Total: ${money(order.total)}</p>
<p>Owner: <span id="owner">${esc(USERS[order.owner].name)}</span></p></div>`;
      return send(response, 200, shell({ title: `Order ${order.id}`, body, user, inject: inj }));
    }

    // ---- checkout ----
    if (url.pathname === "/checkout") {
      const qty = url.searchParams.get("qty") || "1";
      const body = `<h1>Checkout</h1><form method="get" action="/checkout/confirm">
<div class="card"><label>Item <input name="item" value="Desk lamp"></label>
<label>Quantity <input name="qty" type="number" value="${esc(qty)}"></label>
<button type="submit">Continue</button></div></form>`;
      return send(response, 200, shell({ title: "Checkout", body, user, inject: inj }));
    }
    if (url.pathname === "/checkout/confirm") {
      const qty = Number(url.searchParams.get("qty") || 1);
      const body = `<h1>Confirm order</h1><div class="card"><p id="confirm-qty">Quantity: ${esc(qty)}</p>
<p>Total: <span id="confirm-total">${money(78 * qty)}</span></p>
<button id="place-order">Place order</button></div>`;
      return send(response, 200, shell({ title: "Confirm order", body, user, inject: inj }));
    }

    // ---- premium / paywall ----
    if (url.pathname === "/premium") {
      const body = `<h1>Premium research</h1><div class="card"><p>Weekly deep dives on defense budgets.</p>
<p class="muted">Free plan: first section only.</p></div>
<div class="card"><h2>Section 2 (members)</h2><p>Members-only analysis of procurement pipelines.</p></div>`;
      return send(response, 200, shell({ title: "Premium", body, user, inject: inj }));
    }

    // ---- admin ----
    if (url.pathname === "/admin" || url.pathname === "/admin/users") {
      if (!user || user.role !== "admin") {
        return send(response, 403, shell({ title: "Forbidden", body: "<h1>403 Forbidden</h1>", user, inject: inj }));
      }
      const body =
        url.pathname === "/admin/users"
          ? `<h1>Users</h1><table id="users"><thead><tr><th>Name</th><th>Role</th></tr></thead><tbody>
${Object.values(USERS).map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.role)}</td></tr>`).join("")}</tbody></table>`
          : `<h1>Admin</h1><div class="card"><a href="/admin/users">Users</a></div>`;
      return send(response, 200, shell({ title: "Admin", body, user, inject: inj }));
    }

    // ---- A02 injection routes ----
    if (url.pathname === "/static") {
      const body = withInject("a02.directory.listing")
        ? `<h1>Index of /static</h1><ul id="listing">
<li><a href="/static/app.js">app.js</a> 12K</li><li><a href="/static/app.js.map">app.js.map</a> 48K</li>
<li><a href="/static/backup.sql">backup.sql</a> 3.1M</li><li><a href="/static/.env">.env</a> 1.2K</li></ul>`
        : `<h1>Static assets</h1><p class="muted">Assets are served by the CDN.</p>`;
      return send(response, 200, shell({ title: "Static", body, user, inject: inj }));
    }
    if (url.pathname === "/api-docs") {
      const body = withInject("a02.api.docs.exposed")
        ? `<div id="swagger"><h1>Swagger UI</h1><p>Browse the internal API.</p>
<p><a href="/openapi.json">/openapi.json</a> · 47 operations · <span>try it out</span></p></div>`
        : `<h1>Not found</h1><p class="muted">Nothing here.</p>`;
      return send(response, withInject("a02.api.docs.exposed") ? 200 : 404, shell({ title: "API docs", body, user, inject: inj }));
    }
    if (url.pathname === "/legacy") {
      if (withInject("a02.default.server.page")) {
        const html = `<!doctype html><html><head><title>Error</title></head><body>
<h1>Cannot GET /legacy</h1><p id="express-default">Express</p><pre>at Layer.handle [as handle_request] (/srv/node_modules/express/lib/router/layer.js:95:5)</pre>
</body></html>`;
        return send(response, 404, html);
      }
      return send(response, 404, shell({ title: "Not found", body: "<h1>Not found</h1>", user, inject: inj }));
    }

    return send(response, 404, shell({ title: "Not found", body: "<h1>Not found</h1>", user, inject: inj }));
  })
  .listen(PORT, "127.0.0.1", () => console.log(`lab app on http://127.0.0.1:${PORT}`));
