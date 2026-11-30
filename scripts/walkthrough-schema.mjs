#!/usr/bin/env -S npx tsx
// Writes .ai/skills/sentra/adapters/walkthrough-doc.schema.json from WalkthroughDocSchema (Zod 4 toJSONSchema).
// Run from the repo root: npx tsx scripts/walkthrough-schema.mjs
// Cross-field rules (manual/destructive reasons, first action an open, key prefix) are not representable in JSON
// Schema; `sentra-runner walkthrough validate` enforces them.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import { WalkthroughDocSchema } from "@sentra/contracts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".ai", "skills", "sentra", "adapters", "walkthrough-doc.schema.json");
const schema = z.toJSONSchema(WalkthroughDocSchema, { target: "draft-2020-12", io: "input", unrepresentable: "throw" });
writeFileSync(out, `${JSON.stringify({ title: "Sentra walkthrough doc (NN-<slug>.json)", ...schema }, null, 2)}\n`, "utf8");
console.log(out);
