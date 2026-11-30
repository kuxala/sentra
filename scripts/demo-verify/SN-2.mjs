// Hand-written repro for the second planted defect (Cable Tray detail price, `--seed two-bugs` only). Copied into
// `<run>/repro/<bugId>.mjs` by scripts/demo-verify.mjs --two-bugs. Rules: apps/runner/src/repro/README.md.

const MONEY_AMOUNT = "([0-9]+\\.[0-9]{2})";
const LIST_PRICE_CENTS = 2450;
const SWAPPED_PRICE_CENTS = 2540;

export async function reproduce(ctx) {
  const expectedObservation = "the Cable Tray product page shows its catalog price $24.50";
  const opened = await ctx.open({ path: "/product/cable-tray" });
  if (!opened.ok) {
    return ctx.unsupported({ expectedObservation, reason: `could not open /product/cable-tray: ${opened.errorText}` });
  }
  await ctx.wait({ ms: 300 });
  const final = await ctx.snapshot();
  const amount = ctx.extract({ text: final.snapshot, pattern: `Under-desk Cable Tray[^$]{0,200}\\$${MONEY_AMOUNT}` });
  if (amount === null) {
    return ctx.unsupported({ expectedObservation, reason: "the product price was not readable" });
  }
  const priceCents = Math.round(Number(amount) * 100);
  return ctx.conclude({
    expectedObservation,
    measuredActual: { priceCents },
    expectation: { matched: priceCents === LIST_PRICE_CENTS, detail: `price ${priceCents} vs catalog ${LIST_PRICE_CENTS}` },
    defect: { matched: priceCents === SWAPPED_PRICE_CENTS, detail: `price ${priceCents} vs swapped digits ${SWAPPED_PRICE_CENTS}` },
  });
}
