import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrProblem } from "@sentra/contracts";
import { explainProblem } from "./summarize";

function problem({ scenarioKey, title }: ProblemParams): PrProblem {
  return {
    scenarioKey,
    customerType: "desktop-baseline",
    title,
    whatHappened: "Checkout stopped.",
    expected: "Checkout finishes.",
  };
}

interface ProblemParams {
  scenarioKey: string;
  title: string;
}

const PROBLEMS: PrProblem[] = [
  problem({ scenarioKey: "FN-CPN-DB", title: "desktop shopper could not finish FN-CPN" }),
  problem({ scenarioKey: "FN-CRT-DB", title: "desktop shopper lost the cart" }),
  problem({ scenarioKey: "FN-LGN-DB", title: "desktop shopper lost the cart on login" }),
  problem({ scenarioKey: "FN-LGN-MB", title: "mobile shopper could not log in" }),
];

async function explain({ problemRef }: ExplainParams): Promise<string> {
  const result = await explainProblem({ problemRef, problems: PROBLEMS, tests: [], findings: [], provider: null });
  switch (result.kind) {
    case "explanation":
      return result.matched.scenarioKey;
    case "ambiguous":
      return `ambiguous:${result.candidates.map((candidate) => candidate.scenarioKey).join(",")}`;
    case "not-found":
      return "not-found";
  }
}

interface ExplainParams {
  problemRef: string;
}

describe("explainProblem matching", () => {
  it("resolves by list number", async () => {
    assert.equal(await explain({ problemRef: "2" }), "FN-CRT-DB");
  });

  it("resolves the full key regardless of case, dashes and spaces", async () => {
    assert.equal(await explain({ problemRef: "FN-CPN-DB" }), "FN-CPN-DB");
    assert.equal(await explain({ problemRef: "fncpndb" }), "FN-CPN-DB");
    assert.equal(await explain({ problemRef: "fn cpn db" }), "FN-CPN-DB");
  });

  it("resolves a unique logical id without the profile suffix", async () => {
    assert.equal(await explain({ problemRef: "FN-CPN" }), "FN-CPN-DB");
    assert.equal(await explain({ problemRef: "fncpn" }), "FN-CPN-DB");
  });

  it("lists the candidates when the logical id matches several problems", async () => {
    assert.equal(await explain({ problemRef: "fnlgn" }), "ambiguous:FN-LGN-DB,FN-LGN-MB");
  });

  it("resolves the displayed title as typed in the comment", async () => {
    assert.equal(await explain({ problemRef: "desktop shopper could not finish fncpn" }), "FN-CPN-DB");
    assert.equal(await explain({ problemRef: "Desktop shopper lost the cart" }), "FN-CRT-DB");
  });

  it("answers not-found for an unknown reference", async () => {
    assert.equal(await explain({ problemRef: "nothing like this" }), "not-found");
    assert.equal(await explain({ problemRef: "9" }), "not-found");
  });
});
