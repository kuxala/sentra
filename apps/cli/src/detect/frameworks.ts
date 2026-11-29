import type { Framework, PackageManager, PortBindingMode } from "@sentra/contracts";

/**
 * One row of the supported-framework table: how the framework is spotted in a repository and
 * how it takes the port.
 */
export interface FrameworkRule {
  framework: Framework;
  /** First tokens of the script command that name the framework. */
  scriptTokens: readonly string[];
  /** Dependency names, from `dependencies` or `devDependencies`, that name the framework. */
  dependencies: readonly string[];
  portBinding: PortBindingMode;
  /** Arguments appended to the script command; `{port}` marks the port. Empty for env binding. */
  portArgs: readonly string[];
}

const UNKNOWN_FRAMEWORK_RULE: FrameworkRule = {
  framework: "unknown",
  scriptTokens: [],
  dependencies: [],
  portBinding: "env",
  portArgs: [],
};

/** Supported frameworks in detection order. `unknown` takes the port from the environment. */
export const FRAMEWORK_RULES: readonly FrameworkRule[] = [
  {
    framework: "vite",
    scriptTokens: ["vite"],
    dependencies: ["vite"],
    portBinding: "flag",
    portArgs: ["--port", "{port}", "--strictPort"],
  },
  {
    framework: "next",
    scriptTokens: ["next"],
    dependencies: ["next"],
    portBinding: "flag",
    portArgs: ["-p", "{port}"],
  },
  {
    framework: "cra",
    scriptTokens: ["react-scripts"],
    dependencies: ["react-scripts"],
    portBinding: "env",
    portArgs: [],
  },
  {
    framework: "astro",
    scriptTokens: ["astro"],
    dependencies: ["astro"],
    portBinding: "flag",
    portArgs: ["--port", "{port}"],
  },
  {
    framework: "nuxt",
    scriptTokens: ["nuxt", "nuxi"],
    dependencies: ["nuxt"],
    portBinding: "flag",
    portArgs: ["--port", "{port}"],
  },
  {
    framework: "angular",
    scriptTokens: ["ng"],
    dependencies: ["@angular/cli"],
    portBinding: "flag",
    portArgs: ["--port", "{port}"],
  },
  UNKNOWN_FRAMEWORK_RULE,
];

/** The rule for a framework. Unknown frameworks fall back to the environment binding. */
export function frameworkRuleFor(framework: Framework): FrameworkRule {
  return FRAMEWORK_RULES.find((rule) => rule.framework === framework) ?? UNKNOWN_FRAMEWORK_RULE;
}

/** How one package manager forwards extra arguments to a script. */
export interface PackageManagerRule {
  packageManager: PackageManager;
  /** Tokens placed between the script name and its arguments; npm needs `--`. */
  forwardTokens: readonly string[];
}

export const PACKAGE_MANAGER_RULES: Record<PackageManager, PackageManagerRule> = {
  npm: { packageManager: "npm", forwardTokens: ["--"] },
  pnpm: { packageManager: "pnpm", forwardTokens: [] },
  yarn: { packageManager: "yarn", forwardTokens: [] },
  bun: { packageManager: "bun", forwardTokens: [] },
};

export interface StartCommandTemplateParams {
  packageManager: PackageManager;
  scriptName: string;
  /** Framework arguments; empty when the port arrives through the environment. */
  args: readonly string[];
}

/** `<pm> run <script> [<forward tokens>] <args>`, the start command template with `{port}` kept. */
export function buildStartCommandTemplate({
  packageManager,
  scriptName,
  args,
}: StartCommandTemplateParams): string {
  const tokens = [packageManager, "run", scriptName];
  if (args.length > 0) {
    tokens.push(...PACKAGE_MANAGER_RULES[packageManager].forwardTokens, ...args);
  }
  return tokens.join(" ");
}
