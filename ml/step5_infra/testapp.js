// Isolated test app for the infra benchmark. No dependencies, binds 0.0.0.0:8099 inside the docker network only.
// Two builds selected by ?build= (kept in a cookie): "buggy" has a seeded cart bug and a reflected-XSS search;
// "fixed" has both repaired. Pages are deliberately heavy-ish (table + SVG chart) to look like a real dashboard.
const http = require("http");
const { URL } = require("url");

const PRODUCTS = Array.from({ length: 24 }, (_, i) => ({ id: i + 1, name: `Item ${i + 1}`, price: 5 + ((i * 7) % 40) }));

function page(title, body) {
  const rows = Array.from({ length: 150 }, (_, i) => `<tr><td>${i}</td><td>Row ${i}</td><td>${(i * 13) % 97}</td></tr>`).join("");
  const bars = Array.from({ length: 40 }, (_, i) => `<rect x="${i * 12}" y="${100 - ((i * 37) % 90)}" width="10" height="${(i * 37) % 90}" fill="#4a7"/>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:sans-serif;margin:0}nav a{margin:8px}main{padding:16px}table{font-size:11px}</style></head>
<body><nav><a href="/">Home</a><a href="/products">Products</a><a href="/cart">Cart</a><a href="/search">Search</a><a href="/contact">Contact</a></nav>
<main><h1>${title}</h1>${body}<svg width="480" height="100" aria-label="Sales chart">${bars}</svg>
<details><summary>Report table</summary><table>${rows}</table></details></main></body></html>`;
}

function escape(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function cookies(request) {
  return Object.fromEntries((request.headers.cookie || "").split(";").filter(Boolean).map((c) => c.trim().split("=")));
}

http.createServer((request, response) => {
  const url = new URL(request.url, "http://x");
  const jar = cookies(request);
  const build = url.searchParams.get("build") || jar.build || "buggy";
  const cart = JSON.parse(decodeURIComponent(jar.cart || "%5B%5D"));
  const headers = { "Content-Type": "text/html", "Set-Cookie": [`build=${build}; Path=/`] };
  if (build === "fixed") headers["Content-Security-Policy"] = "default-src 'self' 'unsafe-inline'";
  const send = (html) => { response.writeHead(200, headers); response.end(html); };

  if (url.pathname === "/") return send(page("Dashboard", `<p>Welcome. Build: <b id="build">${build}</b></p>`));
  if (url.pathname === "/products") {
    return send(page("Products", `<ul>${PRODUCTS.map((p) => `<li><a href="/product/${p.id}">${p.name}</a> $${p.price}</li>`).join("")}</ul>`));
  }
  const productMatch = url.pathname.match(/^\/product\/(\d+)$/);
  if (productMatch) {
    const product = PRODUCTS[Number(productMatch[1]) - 1];
    return send(page(product.name, `<p>Price $<span id="price">${product.price}</span></p>
<form action="/cart/add" method="get"><input type="hidden" name="id" value="${product.id}">
<label>Quantity <input name="qty" type="number" value="1" min="1"></label><button type="submit">Add to cart</button></form>`));
  }
  if (url.pathname === "/cart/add") {
    cart.push({ id: Number(url.searchParams.get("id")), qty: Number(url.searchParams.get("qty") || 1) });
    headers["Set-Cookie"].push(`cart=${encodeURIComponent(JSON.stringify(cart))}; Path=/`);
    response.writeHead(302, { ...headers, Location: "/cart" });
    return response.end();
  }
  if (url.pathname === "/cart") {
    // seeded bug: buggy build ignores quantity in the total
    const total = cart.reduce((sum, item) => sum + PRODUCTS[item.id - 1].price * (build === "fixed" ? item.qty : 1), 0);
    return send(page("Cart", `<ul>${cart.map((i) => `<li>${PRODUCTS[i.id - 1].name} x ${i.qty}</li>`).join("")}</ul>
<p>Total $<span id="total">${total}</span></p>`));
  }
  if (url.pathname === "/search") {
    const query = url.searchParams.get("q") || "";
    // seeded vuln: buggy build reflects the query unescaped
    const shown = build === "fixed" ? escape(query) : query;
    return send(page("Search", `<form><label>Search <input name="q" value="${escape(query)}"></label><button>Go</button></form>
<p>Results for: <span id="echo">${shown}</span></p>`));
  }
  if (url.pathname === "/contact") {
    return send(page("Contact", `<form action="/thanks" method="get"><label>Name <input name="name" required></label>
<label>Email <input name="email" type="email" required></label><label>Message <textarea name="message"></textarea></label>
<button type="submit">Send</button></form>`));
  }
  if (url.pathname === "/thanks") return send(page("Thanks", `<p id="ok">Thanks ${escape(url.searchParams.get("name") || "")}</p>`));
  response.writeHead(404); response.end("not found");
}).listen(8099, "0.0.0.0", () => console.log("testapp ready"));
