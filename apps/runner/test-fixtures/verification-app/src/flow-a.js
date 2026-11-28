// Flow A: cart. Contains the one visible, deterministic defect (coupon total), which lives in shared.js.
import { applyDiscount, callApi, describeFailure, formatCents, sumCents } from "./shared.js";

const COUPON_PERCENT = 10;

const PRODUCT_ART = {
  widget: {
    className: "art-widget",
    path: '<path d="M12 3 20 7.5v9L12 21 4 16.5v-9L12 3Z"></path><path d="M4 7.5 12 12l8-4.5M12 12v9"></path>',
  },
  gadget: {
    className: "art-gadget",
    path: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"></path><rect x="2.5" y="13" width="4.5" height="6.5" rx="2"></rect><rect x="17" y="13" width="4.5" height="6.5" rx="2"></rect>',
  },
  gizmo: {
    className: "art-gizmo",
    path: '<path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z"></path>',
  },
};

const CART_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.6L21 8H6"></path><circle cx="10" cy="20" r="1.4"></circle><circle cx="18" cy="20" r="1.4"></circle></svg>';

const CATALOG_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10"></path></svg>';

const STATUS_TONE = {
  idle: "idle",
  loading: "loading",
};

export function mountFlowA({ root }) {
  root.innerHTML = `
    <div class="page-head">
      <p class="eyebrow">Checkout · demo store</p>
      <h2>Flow A: cart</h2>
      <p class="lede">Load the catalog, add items, apply SAVE10 and place the order. Coupon math lives in <code class="hint code">shared.js</code> and is shared with flow B.</p>
    </div>

    <div class="checkout">
      <section class="panel" aria-labelledby="catalog-title">
        <header class="panel-head">
          <div>
            <h3 id="catalog-title">Catalog</h3>
            <p class="hint">GET <code>/api/items</code> · 3 items · 3000 ms UI deadline</p>
          </div>
          <div class="actions">
            <button class="btn btn-primary" id="catalog-load" data-testid="catalog-load">Load catalog</button>
            <button class="btn btn-ghost" id="catalog-retry" data-testid="catalog-retry" hidden>Retry</button>
          </div>
        </header>
        <p class="status-line" id="catalog-status-line" data-tone="idle">
          <span class="status-dot" aria-hidden="true"></span>
          Status: <span class="status-value" id="catalog-status" data-testid="catalog-status" aria-live="polite">idle</span>
        </p>
        <ul class="catalog-grid" id="catalog-list" data-testid="catalog-list"></ul>
      </section>

      <aside class="panel cart-panel" aria-labelledby="cart-title">
        <header class="panel-head">
          <div>
            <h3 id="cart-title">Cart</h3>
            <p class="hint">Quantities update totals instantly.</p>
          </div>
          <span class="count-chip" id="cart-count" aria-label="Items in cart">0</span>
        </header>

        <p class="cart-empty" id="cart-empty">
          ${CART_ICON}
          <span><strong>Your cart is empty</strong><br>Add something from the catalog.</span>
        </p>
        <ul class="cart-lines" id="cart-lines" data-testid="cart-lines"></ul>

        <dl class="totals">
          <div class="total-row">
            <dt>Subtotal:</dt>
            <dd><span id="cart-subtotal" data-testid="cart-subtotal">$0.00</span></dd>
          </div>
          <div class="total-row total-row--discount" id="discount-row" hidden>
            <dt>SAVE10 · 10% off</dt>
            <dd><span id="cart-discount">−$0.00</span></dd>
          </div>
          <div class="total-row total-row--grand">
            <dt>Total:</dt>
            <dd><span id="cart-total" data-testid="cart-total">$0.00</span></dd>
          </div>
        </dl>

        <button class="btn btn-coupon" id="coupon-apply" data-testid="coupon-apply" data-applied="false">
          <span>Apply SAVE10 (10% off)</span>
          <span aria-hidden="true">→</span>
        </button>

        <div class="order-block">
          <button class="btn btn-primary btn-block" id="order-place" data-testid="order-place">Place order</button>
          <button class="btn btn-ghost btn-block" id="order-retry" data-testid="order-retry" hidden>Retry</button>
          <p class="status-line" id="order-status-line" data-tone="idle" style="margin: 0;">
            <span class="status-dot" aria-hidden="true"></span>
            Order: <span class="status-value" id="order-status" data-testid="order-status" aria-live="polite">idle</span>
          </p>
          <div class="receipt" id="order-receipt" hidden>
            <div class="receipt-row"><span>Order confirmed</span><strong id="receipt-id"></strong></div>
            <div class="receipt-row"><span>Charged</span><strong id="receipt-total"></strong></div>
          </div>
        </div>
      </aside>
    </div>`;

  const state = {
    items: [],
    quantities: {},
    couponApplied: false,
    loading: false,
    placing: false,
  };
  const lineNodes = new Map();
  const byId = (id) => root.querySelector(`#${id}`);

  function lines() {
    return state.items
      .filter((item) => (state.quantities[item.id] ?? 0) > 0)
      .map((item) => ({ ...item, quantity: state.quantities[item.id] }));
  }

  function subtotalCents() {
    return sumCents(lines().map((line) => line.unitCents * line.quantity));
  }

  function totalCents() {
    const subtotal = subtotalCents();
    return state.couponApplied ? applyDiscount({ cents: subtotal, amount: COUPON_PERCENT, kind: "percent" }) : subtotal;
  }

  function setStatus({ line, value, text, tone }) {
    line.dataset.tone = tone;
    value.textContent = text;
  }

  function artFor({ id }) {
    const art = PRODUCT_ART[id] ?? PRODUCT_ART.widget;
    return `<span class="product-art ${art.className}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${art.path}</svg></span>`;
  }

  let catalogSignature = null;

  function renderCatalog() {
    const list = byId("catalog-list");
    const loadButton = byId("catalog-load");
    loadButton.disabled = state.loading;
    loadButton.classList.toggle("is-busy", state.loading);
    loadButton.textContent = state.loading ? "Loading" : "Load catalog";

    const signature = `${state.loading}|${state.items.map((item) => item.id).join(",")}`;
    if (signature === catalogSignature && list.childElementCount > 0) return;
    catalogSignature = signature;

    if (state.loading && state.items.length === 0) {
      list.innerHTML = ["", "", ""].map(() => '<li class="skeleton" aria-hidden="true"></li>').join("");
      return;
    }

    if (state.items.length === 0) {
      list.innerHTML = `<li class="empty-state">${CATALOG_ICON}<span><strong>Nothing loaded yet</strong><br>Load the catalog to see three items.</span></li>`;
      return;
    }

    list.innerHTML = "";
    for (const item of state.items) {
      const entry = document.createElement("li");
      entry.className = "catalog-card";
      entry.innerHTML = `${artFor({ id: item.id })}<div class="product-meta"><span class="item-name">${item.name}</span> <span class="item-price">${formatCents(item.unitCents)}</span></div>`;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-add";
      button.textContent = "Add";
      button.dataset.testid = `add-${item.id}`;
      button.addEventListener("click", () => changeQuantity({ id: item.id, delta: 1 }));
      entry.append(button);
      list.append(entry);
    }
  }

  function createCartLine({ item }) {
    const entry = document.createElement("li");
    entry.className = "cart-line";
    entry.dataset.testid = `cart-line-${item.id}`;

    const main = document.createElement("div");
    main.className = "line-main";
    const name = document.createElement("span");
    name.className = "line-name";
    name.textContent = item.name;
    const quantity = document.createElement("span");
    quantity.className = "line-qty";
    quantity.dataset.role = "qty";
    main.append(name, document.createTextNode(" "), quantity);

    const total = document.createElement("span");
    total.className = "line-total";
    total.dataset.role = "total";

    const stepper = document.createElement("div");
    stepper.className = "stepper";
    const decrease = document.createElement("button");
    decrease.type = "button";
    decrease.textContent = "−";
    decrease.setAttribute("aria-label", `Decrease ${item.name} quantity`);
    decrease.addEventListener("click", () => changeQuantity({ id: item.id, delta: -1 }));
    const increase = document.createElement("button");
    increase.type = "button";
    increase.textContent = "+";
    increase.setAttribute("aria-label", `Increase ${item.name} quantity`);
    increase.addEventListener("click", () => changeQuantity({ id: item.id, delta: 1 }));
    stepper.append(decrease, increase);

    entry.append(main, document.createTextNode(" "), total, stepper);
    return entry;
  }

  function renderCart({ bumpedId } = {}) {
    const list = byId("cart-lines");
    const active = lines();
    const activeIds = new Set(active.map((line) => line.id));

    for (const [id, node] of lineNodes) {
      if (!activeIds.has(id)) {
        node.remove();
        lineNodes.delete(id);
      }
    }

    for (const line of active) {
      let node = lineNodes.get(line.id);
      if (!node) {
        node = createCartLine({ item: line });
        lineNodes.set(line.id, node);
      }
      const quantity = node.querySelector('[data-role="qty"]');
      quantity.textContent = `x${line.quantity}`;
      if (bumpedId === line.id) {
        quantity.classList.remove("is-bumped");
        void quantity.offsetWidth;
        quantity.classList.add("is-bumped");
      }
      node.querySelector('[data-role="total"]').textContent = formatCents(line.unitCents * line.quantity);
    }

    active.forEach((line, index) => {
      const node = lineNodes.get(line.id);
      if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null);
    });

    byId("cart-empty").hidden = active.length > 0;

    const count = active.reduce((total, line) => total + line.quantity, 0);
    const chip = byId("cart-count");
    if (chip.textContent !== String(count)) {
      chip.textContent = String(count);
      chip.classList.remove("pop");
      void chip.offsetWidth;
      chip.classList.add("pop");
    }
  }

  function renderTotals() {
    const subtotal = subtotalCents();
    const total = totalCents();
    byId("cart-subtotal").textContent = formatCents(subtotal);
    byId("cart-total").textContent = formatCents(total);
    byId("discount-row").hidden = !state.couponApplied;
    byId("cart-discount").textContent = `−${formatCents(subtotal - total)}`;
    const coupon = byId("coupon-apply");
    coupon.disabled = state.couponApplied;
    coupon.dataset.applied = String(state.couponApplied);
    coupon.firstElementChild.textContent = state.couponApplied ? "SAVE10 applied" : "Apply SAVE10 (10% off)";
    coupon.lastElementChild.textContent = state.couponApplied ? "✓" : "→";
  }

  function render() {
    renderCatalog();
    renderCart();
    renderTotals();
    byId("order-place").disabled = state.placing;
    byId("order-place").classList.toggle("is-busy", state.placing);
  }

  function changeQuantity({ id, delta }) {
    const next = Math.max(0, (state.quantities[id] ?? 0) + delta);
    if (next === 0) delete state.quantities[id];
    else state.quantities[id] = next;
    renderCart({ bumpedId: id });
    renderTotals();
  }

  async function loadCatalog() {
    if (state.loading) return;
    state.loading = true;
    setStatus({
      line: byId("catalog-status-line"),
      value: byId("catalog-status"),
      text: "loading",
      tone: STATUS_TONE.loading,
    });
    byId("catalog-retry").hidden = true;
    renderCatalog();
    const result = await callApi({ method: "GET", path: "/api/items" });
    state.loading = false;
    if (result.outcome === "ok") {
      state.items = result.data.items;
      setStatus({
        line: byId("catalog-status-line"),
        value: byId("catalog-status"),
        text: `loaded ${state.items.length}`,
        tone: "ok",
      });
    } else {
      setStatus({
        line: byId("catalog-status-line"),
        value: byId("catalog-status"),
        text: describeFailure(result),
        tone: "error",
      });
      byId("catalog-retry").hidden = false;
    }
    render();
  }

  async function placeOrder() {
    if (state.placing) return;
    const cartLines = lines();
    const statusLine = byId("order-status-line");
    const status = byId("order-status");

    if (cartLines.length === 0) {
      setStatus({ line: statusLine, value: status, text: "empty cart", tone: "error" });
      return;
    }

    state.placing = true;
    setStatus({ line: statusLine, value: status, text: "placing", tone: STATUS_TONE.loading });
    byId("order-retry").hidden = true;
    byId("order-receipt").hidden = true;
    render();

    const result = await callApi({
      method: "POST",
      path: "/api/orders",
      body: {
        totalCents: totalCents(),
        lines: cartLines.map((line) => ({ id: line.id, quantity: line.quantity })),
      },
    });

    state.placing = false;
    if (result.outcome === "ok") {
      setStatus({ line: statusLine, value: status, text: `placed ${result.data.orderId}`, tone: "ok" });
      const receipt = byId("order-receipt");
      byId("receipt-id").textContent = result.data.orderId;
      byId("receipt-total").textContent = formatCents(totalCents());
      receipt.hidden = false;
    } else {
      setStatus({ line: statusLine, value: status, text: describeFailure(result), tone: "error" });
      byId("order-retry").hidden = false;
    }
    render();
  }

  byId("catalog-load").addEventListener("click", loadCatalog);
  byId("catalog-retry").addEventListener("click", loadCatalog);
  byId("coupon-apply").addEventListener("click", () => {
    state.couponApplied = true;
    renderTotals();
  });
  byId("order-place").addEventListener("click", placeOrder);
  byId("order-retry").addEventListener("click", placeOrder);
  render();
}
