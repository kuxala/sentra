import type { BrowserProfile, RunnerLabel } from "@sentra/contracts";

/** What the page itself reported after the context options were applied. */
export interface AppliedScreen {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  maxTouchPoints: number;
  pointerCoarse: boolean;
}

export interface BuildLabelParams {
  profile: BrowserProfile;
  browserName: string;
  browserVersion: string;
  launchMode: RunnerLabel["launchMode"];
  /** Diagnostic host metadata only. */
  hostOs: string;
  appliedScreen: AppliedScreen;
}

/** Why the page read-back does not match the profile's screen; null when it matches. */
export function describeScreenMismatch({
  profile,
  appliedScreen,
}: Pick<BuildLabelParams, "profile" | "appliedScreen">): string | null {
  const { viewport, deviceScaleFactor, touch } = profile.screen;
  const problems: string[] = [];
  if (appliedScreen.innerWidth !== viewport.width || appliedScreen.innerHeight !== viewport.height) {
    problems.push(
      `viewport ${appliedScreen.innerWidth}x${appliedScreen.innerHeight} != ${viewport.width}x${viewport.height}`,
    );
  }
  if (appliedScreen.devicePixelRatio !== deviceScaleFactor) {
    problems.push(`scale ${appliedScreen.devicePixelRatio} != ${deviceScaleFactor}`);
  }
  if (touch !== appliedScreen.maxTouchPoints > 0) {
    problems.push(`touch support ${appliedScreen.maxTouchPoints > 0} != ${touch}`);
  }
  return problems.length === 0 ? null : problems.join("; ");
}

/**
 * Label from read-back values. Viewport and touch come from the page, never from the requested profile
 * or the user agent. The host OS is diagnostic text; it is not coverage and no device is named.
 */
export function buildRunnerLabel(params: BuildLabelParams): RunnerLabel {
  const { profile, browserName, browserVersion, launchMode, hostOs, appliedScreen } = params;
  const touch = appliedScreen.maxTouchPoints > 0;
  const viewport = { width: appliedScreen.innerWidth, height: appliedScreen.innerHeight };
  const mode = launchMode === null ? "" : ` (${launchMode})`;
  const screen = `${viewport.width}x${viewport.height} @${appliedScreen.devicePixelRatio}x, ${touch ? "touch" : "mouse"} (emulated)`;
  return {
    runnerKind: "local",
    engine: profile.engine,
    browserName,
    browserVersion,
    launchMode,
    os: hostOs,
    viewport,
    touch,
    emulated: true,
    profile: { id: profile.id, revision: profile.revision, resolvedHash: profile.resolvedHash },
    displayText: `${browserName} ${browserVersion}${mode}, ${screen}, profile ${profile.id} r${profile.revision}, simulated conditions, host ${hostOs} (diagnostic only)`,
  };
}
