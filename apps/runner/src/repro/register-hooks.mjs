// Preloaded with `node --import` in the repro child: installs loader-hooks.mjs for the module named in
// SENTRA_REPRO_MODULE_URL. Runs before the harness entry, so the hook is active for every import.
import { register } from "node:module";

register("./loader-hooks.mjs", {
  parentURL: import.meta.url,
  data: { reproModuleUrl: process.env.SENTRA_REPRO_MODULE_URL ?? null },
});
