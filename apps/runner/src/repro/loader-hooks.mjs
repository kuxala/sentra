// Module-resolution hook for the repro child process. A repro module may import nothing: its only capability is the
// injected context. Any static or dynamic import whose parent is the module itself is refused.
let reproModuleUrl = null;

export async function initialize(data) {
  reproModuleUrl = data.reproModuleUrl;
}

export async function resolve(specifier, context, nextResolve) {
  if (reproModuleUrl !== null && context.parentURL === reproModuleUrl) {
    throw new Error(`repro modules may not import anything (refused "${specifier}"); use only the injected context`);
  }
  return nextResolve(specifier, context);
}
