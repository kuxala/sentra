// Flow B: gift card. Passes at baseline. Depends on applyDiscount (flat) and formatCents in shared.js.
import { applyDiscount, callApi, describeFailure, formatCents } from "./shared.js";

const ORDER_SUBTOTAL_CENTS = 3000;

export function mountFlowB({ root }) {
  root.innerHTML = `
    <h2>Flow B: gift card</h2>
    <p>Order subtotal: <span data-testid="gift-subtotal">${formatCents(ORDER_SUBTOTAL_CENTS)}</span></p>
    <button id="gift-redeem" data-testid="gift-redeem">Redeem $5.00 gift card</button>
    <button id="gift-retry" data-testid="gift-retry" hidden>Retry</button>
    <p>Status: <span id="gift-status" data-testid="gift-status">idle</span></p>
    <p>Total: <span id="gift-total" data-testid="gift-total">${formatCents(ORDER_SUBTOTAL_CENTS)}</span></p>`;

  const byId = (id) => root.querySelector(`#${id}`);
  const state = { redeeming: false, redeemed: false };

  async function redeem() {
    if (state.redeeming || state.redeemed) return;
    state.redeeming = true;
    byId("gift-redeem").disabled = true;
    byId("gift-status").textContent = "redeeming";
    byId("gift-retry").hidden = true;
    const result = await callApi({ method: "POST", path: "/api/giftcards/redeem", body: { code: "GC-5" } });
    state.redeeming = false;
    if (result.outcome === "ok") {
      state.redeemed = true;
      byId("gift-status").textContent = "redeemed";
      byId("gift-total").textContent = formatCents(
        applyDiscount({ cents: ORDER_SUBTOTAL_CENTS, amount: result.data.amountCents, kind: "flat" }),
      );
    } else {
      byId("gift-redeem").disabled = false;
      byId("gift-status").textContent = describeFailure(result);
      byId("gift-retry").hidden = false;
    }
  }

  byId("gift-redeem").addEventListener("click", redeem);
  byId("gift-retry").addEventListener("click", redeem);
}
