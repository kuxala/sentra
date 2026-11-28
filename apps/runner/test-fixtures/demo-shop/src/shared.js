// Shared by the cart (SAVE10 coupon) and the checkout (flat $5 gift card). Both flows depend on this file.

export const API_DEADLINE_MS = 3000;
export const COUPON_CODE = "SAVE10";
export const COUPON_PERCENT = 10;
export const GIFT_CARD_CENTS = 500;

export function formatCents(cents) {
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  return `${sign}$${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

export function sumCents(values) {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * kind "percent": amount is a percentage (10 = 10% off).
 * kind "flat": amount is a number of cents taken off.
 */
export function applyDiscount({ cents, amount, kind }) {
  if (kind === "percent") {
    return Math.max(0, cents - amount);
  }
  return Math.max(0, cents - amount);
}

/** Cart totals. The coupon (percent) comes off the subtotal, then the gift card (flat) comes off what is left. */
export function computeTotals({ subtotalCents, couponApplied, giftCardApplied }) {
  const afterCouponCents = couponApplied
    ? applyDiscount({ cents: subtotalCents, amount: COUPON_PERCENT, kind: "percent" })
    : subtotalCents;
  const totalCents = giftCardApplied
    ? applyDiscount({ cents: afterCouponCents, amount: GIFT_CARD_CENTS, kind: "flat" })
    : afterCouponCents;
  return {
    subtotalCents,
    couponDiscountCents: subtotalCents - afterCouponCents,
    afterCouponCents,
    giftCardDiscountCents: afterCouponCents - totalCents,
    totalCents,
  };
}

/**
 * Same-origin API call with a fixed app-side deadline.
 * Page query params apiDelayMs / apiStatus are forwarded as delayMs / status.
 */
export async function callApi({ method, path, body, deadlineMs = API_DEADLINE_MS }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadlineMs);
  const pageParams = new URLSearchParams(location.search);
  const forwarded = new URLSearchParams();
  if (pageParams.has("apiDelayMs")) forwarded.set("delayMs", pageParams.get("apiDelayMs"));
  if (pageParams.has("apiStatus")) forwarded.set("status", pageParams.get("apiStatus"));
  const query = forwarded.toString();
  const url = query ? `${path}?${query}` : path;
  try {
    const response = await fetch(url, {
      method,
      cache: "no-store",
      signal: controller.signal,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      return { outcome: "http-error", status: response.status, data: null };
    }
    return { outcome: "ok", status: response.status, data: await response.json() };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { outcome: "timeout", status: null, data: null };
    }
    return { outcome: "network-error", status: null, data: null };
  } finally {
    clearTimeout(timer);
  }
}

export function describeFailure(result) {
  if (result.outcome === "http-error") return `error ${result.status}`;
  if (result.outcome === "timeout") return "timeout";
  return "offline";
}
