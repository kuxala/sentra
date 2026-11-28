// Hand-written repro for the planted SAVE10 defect (flow A). Copied into `<run>/repro/SN-1.mjs` by scripts/demo-verify.mjs.
// Rules (apps/runner/src/repro/README.md): only the injected `ctx`, typed steps, one observation through ctx.conclude.

const MONEY_AMOUNT = "([0-9]+\\.[0-9]{2})";

function toCents(amount) {
  return amount === null ? null : Math.round(Number(amount) * 100);
}

export async function reproduce(ctx) {
  const opened = await ctx.open({ path: "/flow-a" });
  if (!opened.ok) {
    return ctx.unsupported({
      expectedObservation: "SAVE10 takes 10 percent off the cart subtotal",
      reason: `could not open /flow-a: ${opened.errorText}`,
    });
  }
  await ctx.click({ target: { testId: "catalog-load" }, expect: { kind: "text-visible", text: "loaded 3" } });
  await ctx.click({ target: { testId: "add-widget" } });
  await ctx.click({ target: { testId: "add-gadget" }, expect: { kind: "text-visible", text: "$20.49" } });
  await ctx.click({ target: { testId: "coupon-apply" } });
  const final = await ctx.snapshot();

  const subtotalCents = toCents(ctx.extract({ text: final.snapshot, pattern: `Subtotal:\\s*\\$${MONEY_AMOUNT}` }));
  const totalCents = toCents(ctx.extract({ text: final.snapshot, pattern: `Total:\\s*\\$${MONEY_AMOUNT}` }));
  if (subtotalCents === null || totalCents === null) {
    return ctx.unsupported({
      expectedObservation: "SAVE10 takes 10 percent off the cart subtotal",
      reason: "subtotal or total was not readable after applying SAVE10",
    });
  }

  const expectedTotalCents = Math.round(subtotalCents * 0.9);
  const flatTenCentsTotal = subtotalCents - 10;
  return ctx.conclude({
    expectedObservation: "after Apply SAVE10 the total is the subtotal minus 10 percent ($20.49 -> $18.44)",
    measuredActual: { subtotalCents, totalCents },
    expectation: { matched: totalCents === expectedTotalCents, detail: `total ${totalCents} vs 90 percent of subtotal ${expectedTotalCents}` },
    defect: { matched: totalCents === flatTenCentsTotal, detail: `total ${totalCents} vs subtotal minus 10 cents ${flatTenCentsTotal}` },
  });
}
