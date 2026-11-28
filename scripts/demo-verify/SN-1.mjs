// Hand-written repro for the planted SAVE10 defect (Lumen Supply cart). Copied into `<run>/repro/SN-1.mjs` by scripts/demo-verify.mjs.
// Rules (apps/runner/src/repro/README.md): only the injected `ctx`, typed steps, one observation through ctx.conclude.

const MONEY_AMOUNT = "([0-9]+\\.[0-9]{2})";

function toCents(amount) {
  return amount === null ? null : Math.round(Number(amount) * 100);
}

async function addProduct({ ctx, productPath }) {
  const opened = await ctx.open({ path: productPath });
  if (!opened.ok) return false;
  const added = await ctx.click({ target: { testId: "add-to-cart" }, expect: { kind: "text-visible", text: "Added 1 to cart" } });
  return added.ok;
}

export async function reproduce(ctx) {
  const expectedObservation = "after Apply SAVE10 the total is the subtotal minus 10 percent ($82.50 -> $74.25)";
  const stocked = (await addProduct({ ctx, productPath: "/product/oak-riser" })) && (await addProduct({ ctx, productPath: "/product/pen-cup" }));
  if (!stocked) {
    return ctx.unsupported({ expectedObservation, reason: "could not add the products to the cart" });
  }
  const opened = await ctx.open({ path: "/cart" });
  if (!opened.ok) {
    return ctx.unsupported({ expectedObservation, reason: `could not open /cart: ${opened.errorText}` });
  }
  await ctx.type({ target: { testId: "coupon-input" }, text: "SAVE10" });
  await ctx.click({ target: { testId: "coupon-apply" }, expect: { kind: "text-visible", text: "SAVE10 applied" } });
  const final = await ctx.snapshot();

  const subtotalCents = toCents(ctx.extract({ text: final.snapshot, pattern: `Subtotal[^$]{0,40}\\$${MONEY_AMOUNT}` }));
  const totalCents = toCents(ctx.extract({ text: final.snapshot, pattern: `Total[^$]{0,40}\\$${MONEY_AMOUNT}` }));
  if (subtotalCents === null || totalCents === null) {
    return ctx.unsupported({ expectedObservation, reason: "subtotal or total was not readable after applying SAVE10" });
  }

  const expectedTotalCents = Math.round(subtotalCents * 0.9);
  const flatTenCentsTotal = subtotalCents - 10;
  return ctx.conclude({
    expectedObservation,
    measuredActual: { subtotalCents, totalCents },
    expectation: { matched: totalCents === expectedTotalCents, detail: `total ${totalCents} vs 90 percent of subtotal ${expectedTotalCents}` },
    defect: { matched: totalCents === flatTenCentsTotal, detail: `total ${totalCents} vs subtotal minus 10 cents ${flatTenCentsTotal}` },
  });
}
