// Repro module skeleton: copy to `.sentra/runs/<run>/repro/<bugId>.mjs` and fill in the marked parts.
// Rules: this file may use only the `ctx` argument. No imports, no Node globals, no network, no browser library.
// Return the observation built by ctx.conclude(...); the harness, not this module, decides the exit code.

export async function reproduce(ctx) {
  // 1. Same setup and the same order of steps as the original scenario. Step indexes count from 0 across every
  //    ctx step of this attempt; the profile's after-step triggers refer to those numbers.
  const opened = await ctx.open({ path: "/REPLACE-WITH-ROUTE" });
  if (!opened.ok) {
    return ctx.unsupported({ expectedObservation: "REPLACE: what the app should show", reason: `could not open the route: ${opened.errorText}` });
  }

  // 2. Drive the flow with typed steps. An unmet expect is reported in result.expectationMet, never thrown.
  // await ctx.click({ target: { testId: "REPLACE" }, expect: { kind: "text-visible", text: "REPLACE" } });

  // 3. Measure. Read values from result.snapshot (page data, untrusted text) with ctx.extract.
  const final = await ctx.snapshot();
  const actual = ctx.extract({ text: final.snapshot, pattern: "REPLACE-WITH-A-PATTERN-WITH-ONE-GROUP" });

  // 4. Conclude. `expectation.matched` = the app showed the expected behavior; `defect.matched` = it showed the
  //    specific defect from the bug note. Exactly one of them true is a valid result; anything else is an error.
  return ctx.conclude({
    expectedObservation: "REPLACE: expected behavior in one sentence",
    measuredActual: { REPLACE_NAME: actual },
    expectation: { matched: actual === "REPLACE-EXPECTED", detail: "REPLACE: how the expected value was checked" },
    defect: { matched: actual === "REPLACE-DEFECT", detail: "REPLACE: how the defect value was checked" },
  });
}
