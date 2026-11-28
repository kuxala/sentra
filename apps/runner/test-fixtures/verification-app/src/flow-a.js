// Flow A: cart. Contains the one visible, deterministic defect (coupon total), which lives in shared.js.
import { applyDiscount, callApi, describeFailure, formatCents, sumCents } from "./shared.js";

const COUPON_PERCENT = 10;

export function mountFlowA({ root }) {
  root.innerHTML = `
    <h2>Flow A: cart</h2>
    <section>
      <h3>Catalog</h3>
      <button id="catalog-load" data-testid="catalog-load">Load catalog</button>
      <button id="catalog-retry" data-testid="catalog-retry" hidden>Retry</button>
      <p>Status: <span id="catalog-status" data-testid="catalog-status">idle</span></p>
      <ul id="catalog-list" data-testid="catalog-list"></ul>
    </section>
    <section>
      <h3>Cart</h3>
      <ul id="cart-lines" data-testid="cart-lines"></ul>
      <p>Subtotal: <span id="cart-subtotal" data-testid="cart-subtotal">$0.00</span></p>
      <button id="coupon-apply" data-testid="coupon-apply">Apply SAVE10 (10% off)</button>
      <p>Total: <span id="cart-total" data-testid="cart-total">$0.00</span></p>
      <button id="order-place" data-testid="order-place">Place order</button>
      <button id="order-retry" data-testid="order-retry" hidden>Retry</button>
      <p>Order: <span id="order-status" data-testid="order-status">idle</span></p>
    </section>`;

  const state = { items: [], quantities: {}, couponApplied: false, loading: false, placing: false };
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

  function render() {
    const list = byId("catalog-list");
    list.innerHTML = "";
    for (const item of state.items) {
      const entry = document.createElement("li");
      entry.textContent = `${item.name} ${formatCents(item.unitCents)} `;
      const button = document.createElement("button");
      button.textContent = "Add";
      button.dataset.testid = `add-${item.id}`;
      button.addEventListener("click", () => {
        state.quantities[item.id] = (state.quantities[item.id] ?? 0) + 1;
        render();
      });
      entry.append(button);
      list.append(entry);
    }
    byId("cart-lines").innerHTML = lines()
      .map((line) => `<li data-testid="cart-line-${line.id}">${line.name} x${line.quantity}</li>`)
      .join("");
    byId("cart-subtotal").textContent = formatCents(subtotalCents());
    byId("cart-total").textContent = formatCents(totalCents());
    byId("catalog-load").disabled = state.loading;
    byId("order-place").disabled = state.placing;
  }

  async function loadCatalog() {
    if (state.loading) return;
    state.loading = true;
    byId("catalog-status").textContent = "loading";
    byId("catalog-retry").hidden = true;
    render();
    const result = await callApi({ method: "GET", path: "/api/items" });
    state.loading = false;
    if (result.outcome === "ok") {
      state.items = result.data.items;
      byId("catalog-status").textContent = `loaded ${state.items.length}`;
    } else {
      byId("catalog-status").textContent = describeFailure(result);
      byId("catalog-retry").hidden = false;
    }
    render();
  }

  async function placeOrder() {
    if (state.placing) return;
    const cartLines = lines();
    if (cartLines.length === 0) {
      byId("order-status").textContent = "empty cart";
      return;
    }
    state.placing = true;
    byId("order-status").textContent = "placing";
    byId("order-retry").hidden = true;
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
      byId("order-status").textContent = `placed ${result.data.orderId}`;
    } else {
      byId("order-status").textContent = describeFailure(result);
      byId("order-retry").hidden = false;
    }
    render();
  }

  byId("catalog-load").addEventListener("click", loadCatalog);
  byId("catalog-retry").addEventListener("click", loadCatalog);
  byId("coupon-apply").addEventListener("click", () => {
    state.couponApplied = true;
    render();
  });
  byId("order-place").addEventListener("click", placeOrder);
  byId("order-retry").addEventListener("click", placeOrder);
  render();
}
