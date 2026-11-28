/** Shared class strings for the fake storefront ("app under test") and the dark consoles. Sizes are in em. */
export const PAGE_CLASS = "mc-app absolute inset-0 overflow-hidden bg-app-bg font-sans text-app-ink";
export const CONSOLE_CLASS = "absolute inset-0 overflow-hidden bg-console-bg font-mono text-console-ink";
export const BAR_CLASS = "flex h-[2.4em] flex-none items-center gap-[1em] border-b border-app-line px-[1.1em]";
export const FIELD_CLASS =
  "flex h-[2.3em] items-center overflow-hidden whitespace-nowrap rounded-[.35em] border border-app-field-line bg-app-white px-[.7em] font-mono text-app-ink";
export const LABEL_CLASS = "mb-[.3em] text-[.8em] text-app-muted";

export interface CatalogProduct {
  name: string;
  price: string;
  tintClass: string;
}

export const PRODUCTS: readonly CatalogProduct[] = [
  { name: "Linen shirt", price: "$48", tintClass: "bg-tint-1" },
  { name: "Canvas tote", price: "$12", tintClass: "bg-tint-2" },
  { name: "Wool cap", price: "$24", tintClass: "bg-tint-3" },
  { name: "Field jacket", price: "$129", tintClass: "bg-tint-4" },
  { name: "Denim apron", price: "$36", tintClass: "bg-tint-5" },
  { name: "Rope sandal", price: "$58", tintClass: "bg-tint-6" },
];

export interface CursorPosition {
  x: string;
  y: string;
}

export const FALLBACK_POSITION: CursorPosition = { x: "50%", y: "50%" };
