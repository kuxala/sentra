// Browser-local cart and order history (localStorage). The server never stores the cart.

const CART_KEY = "lumen.cart";
const ORDERS_KEY = "lumen.orders";

const EMPTY_CART = { lines: [], couponApplied: false, giftCardApplied: false };

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: the cart simply does not persist
  }
}

export function loadCart() {
  const stored = read(CART_KEY, EMPTY_CART);
  return {
    lines: Array.isArray(stored.lines) ? stored.lines : [],
    couponApplied: stored.couponApplied === true,
    giftCardApplied: stored.giftCardApplied === true,
  };
}

export function saveCart(cart) {
  write(CART_KEY, cart);
  window.dispatchEvent(new CustomEvent("lumen:cart"));
}

export function cartCount(cart) {
  return cart.lines.reduce((total, line) => total + line.qty, 0);
}

export function addLine({ product, qty }) {
  const cart = loadCart();
  const existing = cart.lines.find((line) => line.id === product.id);
  if (existing) existing.qty = Math.min(99, existing.qty + qty);
  else cart.lines.push({ id: product.id, name: product.name, priceCents: product.priceCents, tone: product.tone, qty });
  saveCart(cart);
}

export function setQty({ id, qty }) {
  const cart = loadCart();
  const line = cart.lines.find((candidate) => candidate.id === id);
  if (!line) return;
  if (qty <= 0) cart.lines = cart.lines.filter((candidate) => candidate.id !== id);
  else line.qty = Math.min(99, qty);
  saveCart(cart);
}

export function patchCart(changes) {
  saveCart({ ...loadCart(), ...changes });
}

export function clearCart() {
  saveCart(EMPTY_CART);
}

export function saveOrder(order) {
  write(ORDERS_KEY, { ...read(ORDERS_KEY, {}), [order.orderId]: order });
}

export function loadOrder(orderId) {
  return read(ORDERS_KEY, {})[orderId] ?? null;
}

export function loadOrders() {
  return Object.values(read(ORDERS_KEY, {}));
}
