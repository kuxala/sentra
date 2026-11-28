// Flow B: gift card. Passes at baseline. Depends on applyDiscount (flat) and formatCents in shared.js.
import { applyDiscount, callApi, describeFailure, formatCents } from "./shared.js";

const ORDER_SUBTOTAL_CENTS = 3000;

const GIFT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2.5"></rect><path d="M3 11h18M12 7v13"></path><path d="M12 7C10 7 8 6 8 4.5S9.5 2 11 3c1 .8 1 2.5 1 4Zm0 0c2 0 4-1 4-2.5S14.5 2 13 3c-1 .8-1 2.5-1 4Z"></path></svg>';

export function mountFlowB({ root }) {
  root.innerHTML = `
    <div class="page-head">
      <p class="eyebrow">Checkout · gift card</p>
      <h2>Flow B: gift card</h2>
      <p class="lede">A fixed $30.00 order paid with a $5.00 gift card. This flow passes at baseline, so a patch that breaks it is a visible regression.</p>
    </div>

    <div class="queue">
      <section class="panel" aria-labelledby="gift-summary-title">
        <header class="panel-head">
          <div>
            <h3 id="gift-summary-title">Order summary</h3>
            <p class="hint">POST <code>/api/giftcards/redeem</code> · flat discount path</p>
          </div>
        </header>

        <dl class="gift-summary">
          <div class="summary-row">
            <dt>Order subtotal:</dt>
            <dd><span data-testid="gift-subtotal">${formatCents(ORDER_SUBTOTAL_CENTS)}</span></dd>
          </div>
          <div class="summary-row" id="gift-discount-row" hidden>
            <dt>Gift card GC-5</dt>
            <dd>−$5.00</dd>
          </div>
          <div class="summary-row summary-row--total">
            <dt>Total:</dt>
            <dd><span id="gift-total" data-testid="gift-total">${formatCents(ORDER_SUBTOTAL_CENTS)}</span></dd>
          </div>
        </dl>

        <p class="status-line" id="gift-status-line" data-tone="idle">
          <span class="status-dot" aria-hidden="true"></span>
          Status: <span class="status-value" id="gift-status" data-testid="gift-status" aria-live="polite">idle</span>
        </p>

        <div class="order-block">
          <button class="btn btn-primary btn-block" id="gift-redeem" data-testid="gift-redeem">Redeem $5.00 gift card</button>
          <button class="btn btn-ghost btn-block" id="gift-retry" data-testid="gift-retry" hidden>Retry</button>
        </div>
      </section>

      <section class="panel" aria-labelledby="gift-card-title">
        <header class="panel-head">
          <div>
            <h3 id="gift-card-title">Gift card</h3>
            <p class="hint">One redemption, in memory, per instance.</p>
          </div>
        </header>

        <div class="gift-stack">
          <div class="gift-card" id="gift-card" data-redeemed="false">
            <div class="gift-card-top">
              <div>
                <p class="gift-card-label">Store credit</p>
                <p class="gift-card-label" style="opacity: .55;">Sentra demo store</p>
              </div>
              ${GIFT_ICON}
            </div>
            <p class="gift-amount">$5.00</p>
            <p class="gift-code">CODE · GC-5</p>
            <span class="gift-stamp">Redeemed</span>
          </div>

          <p class="note">Baseline expectation: redeem succeeds and <code>gift-total</code> becomes <code>$25.00</code>. The same <code>applyDiscount</code> function drives flow A.</p>
          <p class="note" id="gift-note">No gift card applied yet.</p>
        </div>
      </section>
    </div>`;

  const byId = (id) => root.querySelector(`#${id}`);
  const state = { redeeming: false, redeemed: false };

  function setStatus({ text, tone }) {
    byId("gift-status-line").dataset.tone = tone;
    byId("gift-status").textContent = text;
  }

  async function redeem() {
    if (state.redeeming || state.redeemed) return;
    state.redeeming = true;
    byId("gift-redeem").disabled = true;
    byId("gift-redeem").classList.add("is-busy");
    byId("gift-retry").hidden = true;
    setStatus({ text: "redeeming", tone: "loading" });

    const result = await callApi({ method: "POST", path: "/api/giftcards/redeem", body: { code: "GC-5" } });

    state.redeeming = false;
    byId("gift-redeem").classList.remove("is-busy");

    if (result.outcome === "ok") {
      state.redeemed = true;
      byId("gift-status-line").dataset.tone = "ok";
      byId("gift-status").textContent = "redeemed";
      byId("gift-total").textContent = formatCents(
        applyDiscount({ cents: ORDER_SUBTOTAL_CENTS, amount: result.data.amountCents, kind: "flat" }),
      );
      byId("gift-card").dataset.redeemed = "true";
      byId("gift-discount-row").hidden = false;
      byId("gift-note").textContent = "Gift card applied: $5.00 off the order total.";
      const redeemed = byId("gift-redeem");
      redeemed.classList.remove("btn-primary");
      redeemed.classList.add("is-done");
      redeemed.textContent = "Gift card redeemed";
    } else {
      byId("gift-redeem").disabled = false;
      byId("gift-status-line").dataset.tone = "error";
      byId("gift-status").textContent = describeFailure(result);
      byId("gift-retry").hidden = false;
    }
  }

  byId("gift-redeem").addEventListener("click", redeem);
  byId("gift-retry").addEventListener("click", redeem);
}
