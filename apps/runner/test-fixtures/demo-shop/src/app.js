// Lumen Supply storefront: tiny History-API router, no framework, no build step.
import { CATEGORIES, FEATURED_IDS, PRODUCTS } from "/src/catalog.js";
import { brandMark, heroArt, productArt } from "/src/art.js";
import { addLine, cartCount, clearCart, loadCart, loadOrder, loadOrders, patchCart, saveOrder, setQty } from "/src/cart.js";
import { COUPON_CODE, GIFT_CARD_CENTS, callApi, computeTotals, describeFailure, formatCents, sumCents } from "/src/shared.js";

const root = document.getElementById("app");
const pageParams = new URLSearchParams(location.search);

if (pageParams.get("scriptError") === "1") {
  setTimeout(() => {
    throw new Error("fixture-script-error");
  }, 200);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function categoryLabel(id) {
  return CATEGORIES.find((category) => category.id === id)?.label ?? id;
}

/** Keep the current query string (apiDelayMs, apiStatus, scriptError) on internal links so test conditions survive navigation. */
function withQuery(path) {
  return location.search ? `${path}${location.search}` : path;
}

function link({ href, testid, className = "", content, label }) {
  return `<a href="${withQuery(href)}" data-link data-testid="${testid}" class="${className}"${label ? ` aria-label="${label}"` : ""}>${content}</a>`;
}

function navigate(path) {
  history.pushState({}, "", withQuery(path));
  render();
  window.scrollTo(0, 0);
}

document.addEventListener("click", (event) => {
  const anchor = event.target instanceof Element ? event.target.closest("a[data-link]") : null;
  if (!anchor || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  history.pushState({}, "", anchor.getAttribute("href"));
  render();
  window.scrollTo(0, 0);
});
window.addEventListener("popstate", render);

/* ---------- frame ---------- */

function frame(pathname) {
  const count = cartCount(loadCart());
  const active = (prefix) => (pathname === prefix || (prefix !== "/" && pathname.startsWith(`${prefix}/`)) ? ' aria-current="page"' : "");
  return `
    <header class="site-header">
      <div class="wrap header-row">
        <a href="${withQuery("/")}" data-link data-testid="brand" class="brand">${brandMark()}<span>Lumen<em>Supply</em></span></a>
        <nav class="nav" aria-label="Main">
          <a href="${withQuery("/")}" data-link data-testid="nav-home"${active("/")}>Home</a>
          <a href="${withQuery("/shop")}" data-link data-testid="nav-shop"${active("/shop")}>Shop</a>
          <a href="${withQuery("/account")}" data-link data-testid="nav-account"${active("/account")}>Account</a>
        </nav>
        <a href="${withQuery("/cart")}" data-link data-testid="nav-cart" class="cart-link"${active("/cart")} aria-label="Cart, ${count} items">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 4h2.5l2.2 10.2h10.1L20 7H7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9" cy="18.5" r="1.6" fill="currentColor"/><circle cx="17" cy="18.5" r="1.6" fill="currentColor"/></svg>
          <span class="cart-badge" data-testid="cart-badge">${count}</span>
        </a>
      </div>
    </header>
    <main id="page" class="wrap page"></main>
    <footer class="site-footer">
      <div class="wrap footer-row">
        <span class="brand-small">Lumen Supply</span>
        <span>Calm tools for focused work. Fictional store for testing.</span>
        <nav class="footer-links" aria-label="Footer">
          <a href="${withQuery("/shop")}" data-link data-testid="footer-shop">Shop</a>
          <a href="${withQuery("/cart")}" data-link data-testid="footer-cart">Cart</a>
          <a href="${withQuery("/checkout")}" data-link data-testid="footer-checkout">Checkout</a>
          <a href="${withQuery("/account")}" data-link data-testid="footer-account">Account</a>
        </nav>
        <span class="mono" data-testid="footer-note">Free shipping over $75</span>
      </div>
    </footer>`;
}

function updateBadge() {
  const badge = document.querySelector('[data-testid="cart-badge"]');
  if (badge) badge.textContent = String(cartCount(loadCart()));
}
window.addEventListener("lumen:cart", updateBadge);

/* ---------- shared bits ---------- */

function card(product) {
  return `
    <article class="card" data-testid="product-card-${product.id}">
      <a href="${withQuery(`/product/${product.id}`)}" data-link data-testid="product-link-${product.id}" class="card-art" aria-label="${escapeHtml(product.name)}">
        ${productArt({ id: product.id, tone: product.tone, label: escapeHtml(product.name) })}
      </a>
      <div class="card-body">
        <span class="tag">${categoryLabel(product.category)}</span>
        <h3><a href="${withQuery(`/product/${product.id}`)}" data-link data-testid="product-name-${product.id}">${escapeHtml(product.name)}</a></h3>
        <div class="card-foot">
          <span class="price" data-testid="product-price-${product.id}">${formatCents(product.priceCents)}</span>
          <span class="card-cta">View</span>
        </div>
      </div>
    </article>`;
}

function skeletons(count) {
  return Array.from({ length: count }, () => `<div class="card skeleton" aria-hidden="true"><div class="card-art"></div><div class="card-body"><i></i><i class="short"></i></div></div>`).join("");
}

/* ---------- pages ---------- */

function homePage(page) {
  const featured = FEATURED_IDS.map((id) => PRODUCTS.find((product) => product.id === id)).filter(Boolean);
  page.innerHTML = `
    <section class="hero">
      <div class="hero-copy">
        <p class="eyebrow mono">Home-office goods, thoughtfully made</p>
        <h1 data-testid="hero-title">Work well in a <span class="hl">warmer</span> light.</h1>
        <p class="lede">Lamps, desks and quiet little tools for the hours you spend at a desk. Honest materials, fair prices, shipped in three days.</p>
        <div class="hero-actions">
          ${link({ href: "/shop", testid: "hero-cta", className: "btn btn-primary", content: "Shop the collection" })}
          ${link({ href: "/shop", testid: "hero-secondary", className: "btn btn-ghost", content: "See what's new" })}
        </div>
        <ul class="perks mono">
          <li>Free shipping over $75</li><li>30-day returns</li><li>Use code ${COUPON_CODE}: 10% off</li>
        </ul>
      </div>
      <div class="hero-visual">${heroArt()}</div>
    </section>
    <section class="section">
      <div class="section-head">
        <h2 data-testid="featured-title">Featured this week</h2>
        ${link({ href: "/shop", testid: "featured-all", className: "text-link", content: "All products &rarr;" })}
      </div>
      <div class="grid" data-testid="featured-grid">${featured.map(card).join("")}</div>
    </section>
    <section class="band">
      <div><span class="mono">01</span><h3>Made to last</h3><p>Oak, steel, felt and cork. Nothing that peels or yellows.</p></div>
      <div><span class="mono">02</span><h3>Priced fairly</h3><p>Sold direct, so you pay for the object and not the middleman.</p></div>
      <div><span class="mono">03</span><h3>Easy returns</h3><p>Not right? Send it back within 30 days, no questions.</p></div>
    </section>`;
}

let activeCategory = "all";

function shopPage(page) {
  page.innerHTML = `
    <section class="page-head">
      <p class="eyebrow mono">The collection</p>
      <h1 data-testid="shop-title">Shop</h1>
    </section>
    <div class="toolbar">
      <div class="filters" role="group" aria-label="Filter by category">
        <button type="button" class="chip" data-testid="filter-all" data-category="all">All</button>
        ${CATEGORIES.map((category) => `<button type="button" class="chip" data-testid="filter-${category.id}" data-category="${category.id}">${category.label}</button>`).join("")}
      </div>
      <div class="status-row">
        <span class="status mono" data-testid="shop-status" data-state="idle" role="status">idle</span>
        <button type="button" class="btn btn-small" data-testid="shop-retry" hidden>Retry</button>
      </div>
    </div>
    <p class="count mono" data-testid="shop-count"></p>
    <div class="grid" data-testid="shop-grid" aria-live="polite"></div>`;
  const status = page.querySelector('[data-testid="shop-status"]');
  const retry = page.querySelector('[data-testid="shop-retry"]');
  const grid = page.querySelector('[data-testid="shop-grid"]');
  const count = page.querySelector('[data-testid="shop-count"]');
  let products = [];

  function paint() {
    page.querySelectorAll(".chip").forEach((chip) => chip.setAttribute("aria-pressed", String(chip.dataset.category === activeCategory)));
    const visible = products.filter((product) => activeCategory === "all" || product.category === activeCategory);
    grid.innerHTML = visible.map(card).join("");
    count.textContent = products.length === 0 ? "" : `${visible.length} ${visible.length === 1 ? "product" : "products"}`;
  }

  async function load() {
    retry.hidden = true;
    status.dataset.state = "loading";
    status.textContent = "loading";
    count.textContent = "";
    grid.innerHTML = skeletons(8);
    const result = await callApi({ method: "GET", path: "/api/products" });
    if (!page.isConnected) return;
    if (result.outcome === "ok") {
      products = result.data.products;
      status.dataset.state = "loaded";
      status.textContent = `loaded ${products.length}`;
      paint();
      return;
    }
    status.dataset.state = "error";
    status.textContent = describeFailure(result);
    grid.innerHTML = `<div class="notice notice-error" data-testid="shop-error"><strong>We couldn't load the catalog.</strong><span>${escapeHtml(describeFailure(result))}. Check your connection and try again.</span></div>`;
    retry.hidden = false;
  }

  page.querySelectorAll(".chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      activeCategory = chip.dataset.category;
      paint();
    }),
  );
  retry.addEventListener("click", load);
  page.querySelectorAll(".chip").forEach((chip) => chip.setAttribute("aria-pressed", String(chip.dataset.category === activeCategory)));
  void load();
}

function productPage({ page, id }) {
  page.innerHTML = `
    <nav class="crumbs mono" aria-label="Breadcrumb">${link({ href: "/shop", testid: "back-to-shop", content: "&larr; Shop" })}</nav>
    <div class="status-row"><span class="status mono" data-testid="product-status" data-state="idle" role="status">idle</span><button type="button" class="btn btn-small" data-testid="product-retry" hidden>Retry</button></div>
    <section class="detail" data-testid="product-detail"></section>`;
  const status = page.querySelector('[data-testid="product-status"]');
  const retry = page.querySelector('[data-testid="product-retry"]');
  const detail = page.querySelector('[data-testid="product-detail"]');

  function show(product) {
    detail.innerHTML = `
      <div class="detail-art">${productArt({ id: product.id, tone: product.tone, label: escapeHtml(product.name) })}</div>
      <div class="detail-info">
        <span class="tag">${categoryLabel(product.category)}</span>
        <h1 data-testid="product-name">${escapeHtml(product.name)}</h1>
        <p class="detail-price price" data-testid="product-price">${formatCents(product.priceCents)}</p>
        <p class="lede">${escapeHtml(product.blurb)}</p>
        <div class="buy">
          <div class="qty" role="group" aria-label="Quantity">
            <button type="button" data-testid="qty-dec" aria-label="Decrease quantity">&minus;</button>
            <output data-testid="qty-value">1</output>
            <button type="button" data-testid="qty-inc" aria-label="Increase quantity">+</button>
          </div>
          <button type="button" class="btn btn-primary" data-testid="add-to-cart">Add to cart</button>
        </div>
        <p class="note mono" data-testid="add-status" role="status"></p>
        <ul class="facts mono"><li>Ships in 3 days</li><li>30-day returns</li><li>2-year warranty</li></ul>
      </div>`;
    let qty = 1;
    const value = detail.querySelector('[data-testid="qty-value"]');
    const note = detail.querySelector('[data-testid="add-status"]');
    detail.querySelector('[data-testid="qty-dec"]').addEventListener("click", () => {
      qty = Math.max(1, qty - 1);
      value.textContent = String(qty);
    });
    detail.querySelector('[data-testid="qty-inc"]').addEventListener("click", () => {
      qty = Math.min(99, qty + 1);
      value.textContent = String(qty);
    });
    detail.querySelector('[data-testid="add-to-cart"]').addEventListener("click", () => {
      addLine({ product, qty });
      note.textContent = `Added ${qty} to cart`;
    });
  }

  async function load() {
    retry.hidden = true;
    status.dataset.state = "loading";
    status.textContent = "loading";
    detail.innerHTML = `<div class="detail-art skeleton"><div class="card-art"></div></div><div class="detail-info skeleton"><i></i><i class="short"></i><i></i></div>`;
    const result = await callApi({ method: "GET", path: `/api/products/${encodeURIComponent(id)}` });
    if (!page.isConnected) return;
    if (result.outcome === "ok") {
      status.dataset.state = "loaded";
      status.textContent = "loaded";
      show(result.data.product);
      return;
    }
    status.dataset.state = "error";
    if (result.outcome === "http-error" && result.status === 404) {
      status.textContent = "not found";
      detail.innerHTML = `<div class="notice" data-testid="product-missing"><strong>Product not found.</strong><span>That item is no longer in the collection.</span></div>`;
      return;
    }
    status.textContent = describeFailure(result);
    detail.innerHTML = `<div class="notice notice-error" data-testid="product-error"><strong>We couldn't load this product.</strong><span>${escapeHtml(describeFailure(result))}. Try again.</span></div>`;
    retry.hidden = false;
  }

  retry.addEventListener("click", load);
  void load();
}

function cartPage(page) {
  function paint() {
    const cart = loadCart();
    const subtotalCents = sumCents(cart.lines.map((line) => line.priceCents * line.qty));
    const totals = computeTotals({ subtotalCents, couponApplied: cart.couponApplied, giftCardApplied: false });
    if (cart.lines.length === 0) {
      page.innerHTML = `
        <section class="page-head"><p class="eyebrow mono">Your cart</p><h1>Cart</h1></section>
        <div class="empty" data-testid="cart-empty">
          <div class="empty-art">${productArt({ id: "pen-cup", tone: "#efc9b8", label: "Empty cart" })}</div>
          <h2>Your cart is empty</h2>
          <p>Nothing here yet. The collection is a good place to start.</p>
          ${link({ href: "/shop", testid: "empty-shop-link", className: "btn btn-primary", content: "Browse the shop" })}
        </div>`;
      return;
    }
    page.innerHTML = `
      <section class="page-head"><p class="eyebrow mono">Your cart</p><h1>Cart</h1></section>
      <div class="cart-layout">
        <ul class="lines" data-testid="cart-lines">
          ${cart.lines
            .map(
              (line) => `
            <li class="line" data-testid="cart-line-${line.id}">
              <div class="line-art">${productArt({ id: line.id, tone: line.tone, label: escapeHtml(line.name) })}</div>
              <div class="line-info">
                ${link({ href: `/product/${line.id}`, testid: `cart-name-${line.id}`, className: "line-name", content: escapeHtml(line.name) })}
                <span class="mono muted" data-testid="cart-unit-${line.id}">${formatCents(line.priceCents)} each</span>
                <div class="qty qty-small" role="group" aria-label="Quantity for ${escapeHtml(line.name)}">
                  <button type="button" data-testid="cart-dec-${line.id}" aria-label="Decrease quantity">&minus;</button>
                  <output data-testid="cart-qty-${line.id}">${line.qty}</output>
                  <button type="button" data-testid="cart-inc-${line.id}" aria-label="Increase quantity">+</button>
                </div>
              </div>
              <div class="line-side">
                <span class="price" data-testid="cart-line-total-${line.id}">${formatCents(line.priceCents * line.qty)}</span>
                <button type="button" class="text-btn" data-testid="cart-remove-${line.id}">Remove</button>
              </div>
            </li>`,
            )
            .join("")}
        </ul>
        <aside class="summary" aria-label="Order summary">
          <h2>Summary</h2>
          <dl>
            <div><dt>Subtotal</dt><dd data-testid="cart-subtotal">${formatCents(totals.subtotalCents)}</dd></div>
            ${cart.couponApplied ? `<div class="discount"><dt>Coupon ${COUPON_CODE}</dt><dd data-testid="cart-discount">-${formatCents(totals.couponDiscountCents)}</dd></div>` : ""}
            <div class="total"><dt>Total</dt><dd data-testid="cart-total">${formatCents(totals.totalCents)}</dd></div>
          </dl>
          <form class="coupon" data-testid="coupon-form" novalidate>
            <label for="coupon-input">Coupon code</label>
            <div class="coupon-row">
              <input id="coupon-input" data-testid="coupon-input" autocomplete="off" placeholder="Try ${COUPON_CODE}" />
              <button type="submit" class="btn btn-dark" data-testid="coupon-apply">Apply</button>
            </div>
            <p class="note mono" data-testid="coupon-status" role="status">${cart.couponApplied ? `${COUPON_CODE} applied: 10% off` : ""}</p>
          </form>
          ${link({ href: "/checkout", testid: "checkout-link", className: "btn btn-primary btn-block", content: "Checkout" })}
        </aside>
      </div>`;
    for (const line of cart.lines) {
      page.querySelector(`[data-testid="cart-inc-${line.id}"]`).addEventListener("click", () => {
        setQty({ id: line.id, qty: line.qty + 1 });
        paint();
      });
      page.querySelector(`[data-testid="cart-dec-${line.id}"]`).addEventListener("click", () => {
        setQty({ id: line.id, qty: line.qty - 1 });
        paint();
      });
      page.querySelector(`[data-testid="cart-remove-${line.id}"]`).addEventListener("click", () => {
        setQty({ id: line.id, qty: 0 });
        paint();
      });
    }
    page.querySelector('[data-testid="coupon-form"]').addEventListener("submit", (event) => {
      event.preventDefault();
      const code = page.querySelector('[data-testid="coupon-input"]').value.trim().toUpperCase();
      if (code === COUPON_CODE) {
        patchCart({ couponApplied: true });
        paint();
        return;
      }
      page.querySelector('[data-testid="coupon-status"]').textContent = code === "" ? "Enter a coupon code" : `"${code}" is not a valid coupon`;
    });
  }
  paint();
}

function checkoutPage(page) {
  const initial = loadCart();
  if (initial.lines.length === 0) {
    page.innerHTML = `
      <section class="page-head"><p class="eyebrow mono">Checkout</p><h1>Checkout</h1></section>
      <div class="empty" data-testid="checkout-empty"><h2>Nothing to check out</h2><p>Your cart is empty.</p>
      ${link({ href: "/shop", testid: "checkout-empty-shop", className: "btn btn-primary", content: "Browse the shop" })}</div>`;
    return;
  }
  page.innerHTML = `
    <section class="page-head"><p class="eyebrow mono">Checkout</p><h1>Checkout</h1></section>
    <div class="cart-layout">
      <form class="form" data-testid="checkout-form" novalidate>
        <h2>Delivery details</h2>
        <div class="field">
          <label for="f-name">Full name</label>
          <input id="f-name" data-testid="checkout-name" autocomplete="name" placeholder="Ines Calder" />
          <p class="field-error" data-testid="error-name" role="alert"></p>
        </div>
        <div class="field">
          <label for="f-email">Email</label>
          <input id="f-email" data-testid="checkout-email" autocomplete="email" placeholder="ines@example.com" />
          <p class="field-error" data-testid="error-email" role="alert"></p>
        </div>
        <div class="field">
          <label for="f-address">Delivery address</label>
          <textarea id="f-address" data-testid="checkout-address" rows="3" autocomplete="street-address" placeholder="14 Harbour Lane, Leith, Edinburgh"></textarea>
          <p class="field-error" data-testid="error-address" role="alert"></p>
        </div>
        <div class="submit-row">
          <button type="submit" class="btn btn-primary" data-testid="place-order">Place order</button>
          <span class="status mono" data-testid="order-status" data-state="idle" role="status">idle</span>
          <button type="button" class="btn btn-small" data-testid="order-retry" hidden>Retry</button>
        </div>
      </form>
      <aside class="summary" data-testid="checkout-summary" aria-label="Order summary"></aside>
    </div>`;
  const form = page.querySelector('[data-testid="checkout-form"]');
  const summary = page.querySelector('[data-testid="checkout-summary"]');
  const orderStatus = page.querySelector('[data-testid="order-status"]');
  const orderRetry = page.querySelector('[data-testid="order-retry"]');
  const placeButton = page.querySelector('[data-testid="place-order"]');

  function totalsNow() {
    const cart = loadCart();
    const subtotalCents = sumCents(cart.lines.map((line) => line.priceCents * line.qty));
    return { cart, totals: computeTotals({ subtotalCents, couponApplied: cart.couponApplied, giftCardApplied: cart.giftCardApplied }) };
  }

  function paintSummary() {
    const { cart, totals } = totalsNow();
    summary.innerHTML = `
      <h2>Order summary</h2>
      <ul class="mini-lines">
        ${cart.lines.map((line) => `<li><span>${escapeHtml(line.name)} <em class="mono">x${line.qty}</em></span><span data-testid="checkout-line-${line.id}">${formatCents(line.priceCents * line.qty)}</span></li>`).join("")}
      </ul>
      <dl>
        <div><dt>Subtotal</dt><dd data-testid="checkout-subtotal">${formatCents(totals.subtotalCents)}</dd></div>
        ${cart.couponApplied ? `<div class="discount"><dt>Coupon ${COUPON_CODE}</dt><dd data-testid="checkout-discount">-${formatCents(totals.couponDiscountCents)}</dd></div>` : ""}
        ${cart.giftCardApplied ? `<div class="discount"><dt>Gift card</dt><dd data-testid="checkout-giftcard-amount">-${formatCents(totals.giftCardDiscountCents)}</dd></div>` : ""}
        <div class="total"><dt>Total</dt><dd data-testid="checkout-total">${formatCents(totals.totalCents)}</dd></div>
      </dl>
      <div class="giftcard">
        <p><strong>Have a ${formatCents(GIFT_CARD_CENTS)} gift card?</strong> Apply it to this order.</p>
        <div class="submit-row">
          <button type="button" class="btn btn-dark" data-testid="giftcard-apply"${cart.giftCardApplied ? " disabled" : ""}>Apply ${formatCents(GIFT_CARD_CENTS)} gift card</button>
          <span class="status mono" data-testid="giftcard-status" data-state="${cart.giftCardApplied ? "loaded" : "idle"}" role="status">${cart.giftCardApplied ? "applied" : "idle"}</span>
        </div>
      </div>`;
    summary.querySelector('[data-testid="giftcard-apply"]').addEventListener("click", () => {
      patchCart({ giftCardApplied: true });
      paintSummary();
    });
  }

  function validate() {
    const values = {
      name: page.querySelector('[data-testid="checkout-name"]').value.trim(),
      email: page.querySelector('[data-testid="checkout-email"]').value.trim(),
      address: page.querySelector('[data-testid="checkout-address"]').value.trim(),
    };
    const errors = {
      name: values.name.length < 2 ? "Enter your full name" : "",
      email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.email) ? "" : "Enter a valid email address",
      address: values.address.length < 8 ? "Enter a delivery address" : "",
    };
    for (const key of Object.keys(errors)) {
      const message = page.querySelector(`[data-testid="error-${key}"]`);
      message.textContent = errors[key];
      page.querySelector(`[data-testid="checkout-${key}"]`).setAttribute("aria-invalid", String(errors[key] !== ""));
    }
    return Object.values(errors).every((error) => error === "") ? values : null;
  }

  async function placeOrder() {
    const values = validate();
    if (values === null) {
      orderStatus.dataset.state = "idle";
      orderStatus.textContent = "fix the highlighted fields";
      return;
    }
    const { cart, totals } = totalsNow();
    placeButton.disabled = true;
    orderRetry.hidden = true;
    orderStatus.dataset.state = "loading";
    orderStatus.textContent = "placing";
    const result = await callApi({
      method: "POST",
      path: "/api/orders",
      body: { totalCents: totals.totalCents, lines: cart.lines.map((line) => ({ id: line.id, qty: line.qty })) },
    });
    if (!page.isConnected) return;
    if (result.outcome === "ok") {
      orderStatus.dataset.state = "loaded";
      orderStatus.textContent = `placed ${result.data.orderId}`;
      saveOrder({ orderId: result.data.orderId, totalCents: result.data.totalCents, totals, lines: cart.lines, customer: values });
      clearCart();
      navigate(`/order/${result.data.orderId}`);
      return;
    }
    orderStatus.dataset.state = "error";
    orderStatus.textContent = describeFailure(result);
    orderRetry.hidden = false;
    placeButton.disabled = false;
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!placeButton.disabled) void placeOrder();
  });
  form.addEventListener("input", (event) => {
    const key = event.target.dataset?.testid?.replace("checkout-", "");
    if (!key) return;
    page.querySelector(`[data-testid="error-${key}"]`).textContent = "";
    event.target.setAttribute("aria-invalid", "false");
  });
  orderRetry.addEventListener("click", () => void placeOrder());
  paintSummary();
}

function orderPage({ page, id }) {
  const order = loadOrder(id);
  if (order === null) {
    page.innerHTML = `
      <section class="page-head"><p class="eyebrow mono">Order</p><h1>Order not found</h1></section>
      <div class="empty" data-testid="order-missing"><p>We can't find order ${escapeHtml(id)} in this browser.</p>
      ${link({ href: "/shop", testid: "order-missing-shop", className: "btn btn-primary", content: "Back to the shop" })}</div>`;
    return;
  }
  page.innerHTML = `
    <section class="confirm">
      <div class="confirm-mark" aria-hidden="true"><svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="23" fill="#f0a93a"/><path d="M14 25 l7 7 l13 -15" fill="none" stroke="#17251f" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <p class="eyebrow mono">Order confirmed</p>
      <h1 data-testid="order-confirmation">Thank you, ${escapeHtml(order.customer.name.split(" ")[0])}.</h1>
      <p class="lede">A receipt is on its way to ${escapeHtml(order.customer.email)}. Your parcel ships within three days.</p>
      <div class="receipt">
        <div class="receipt-head"><span class="mono">Order number</span><strong class="mono" data-testid="order-id">${escapeHtml(order.orderId)}</strong></div>
        <ul class="mini-lines">${order.lines.map((line) => `<li><span>${escapeHtml(line.name)} <em class="mono">x${line.qty}</em></span><span>${formatCents(line.priceCents * line.qty)}</span></li>`).join("")}</ul>
        <dl><div class="total"><dt>Total paid</dt><dd data-testid="order-total">${formatCents(order.totalCents)}</dd></div></dl>
        <p class="mono muted" data-testid="order-address">Ship to: ${escapeHtml(order.customer.address)}</p>
      </div>
      ${link({ href: "/shop", testid: "continue-shopping", className: "btn btn-primary", content: "Continue shopping" })}
    </section>`;
}

function accountPage(page) {
  const orders = loadOrders();
  page.innerHTML = `
    <section class="page-head"><p class="eyebrow mono">Your account</p><h1 data-testid="account-title">Account</h1></section>
    <div class="account">
      <div class="profile">
        <div class="avatar" aria-hidden="true">IC</div>
        <h2 data-testid="account-name">Ines Calder</h2>
        <p class="mono muted" data-testid="account-email">ines.calder@example.com</p>
        <span class="tag tag-amber" data-testid="account-tier">Studio member</span>
      </div>
      <div class="panel">
        <h3>Details</h3>
        <dl class="details">
          <div><dt>Delivery address</dt><dd data-testid="account-address">14 Harbour Lane, Leith, Edinburgh EH6 4QA</dd></div>
          <div><dt>Member since</dt><dd data-testid="account-since">March 2024</dd></div>
          <div><dt>Preferred shipping</dt><dd>Standard, 3 days</dd></div>
        </dl>
      </div>
      <div class="panel">
        <h3>Recent orders</h3>
        ${
          orders.length === 0
            ? `<p class="muted" data-testid="account-no-orders">No orders in this browser yet.</p>`
            : `<ul class="mini-lines" data-testid="account-orders">${orders.map((order) => `<li><a href="${withQuery(`/order/${order.orderId}`)}" data-link class="mono">${escapeHtml(order.orderId)}</a><span>${formatCents(order.totalCents)}</span></li>`).join("")}</ul>`
        }
      </div>
    </div>`;
}

function notFoundPage(page) {
  page.innerHTML = `<div class="empty" data-testid="not-found"><h1>Page not found</h1><p>That page isn't part of the store.</p>${link({ href: "/", testid: "not-found-home", className: "btn btn-primary", content: "Go home" })}</div>`;
}

/* ---------- router ---------- */

function render() {
  const pathname = location.pathname.replace(/\/+$/, "") || "/";
  root.innerHTML = frame(pathname);
  const page = document.getElementById("page");
  const product = /^\/product\/([A-Za-z0-9-]+)$/.exec(pathname);
  const order = /^\/order\/([A-Za-z0-9-]+)$/.exec(pathname);
  if (pathname === "/") homePage(page);
  else if (pathname === "/shop") shopPage(page);
  else if (product) productPage({ page, id: product[1] });
  else if (pathname === "/cart") cartPage(page);
  else if (pathname === "/checkout") checkoutPage(page);
  else if (order) orderPage({ page, id: order[1] });
  else if (pathname === "/account") accountPage(page);
  else notFoundPage(page);
  document.title = pathname === "/" ? "Lumen Supply | Home-office goods" : `${pathname.slice(1).split("/")[0].replace(/^./, (c) => c.toUpperCase())} | Lumen Supply`;
}

render();
