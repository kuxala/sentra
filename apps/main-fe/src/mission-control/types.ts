/*
  Front-end-only shapes for the Mission Control demo simulation.
  Finding, evidence and run-event contracts are still Open in
  .ai/architecture/README.md; move these to @sentra/contracts once decided.
*/

import type { StepHealing } from "@sentra/contracts";

export type AgentKey =
  | "functional"
  | "exploratory"
  | "security"
  | "mobile"
  | "visual"
  | "performance"
  | "api"
  | "chaos"
  | "repro"
  | "verify";

export type PlatformOs = "macos" | "windows" | "linux" | "ios" | "android";
export type PlatformIcon = "apple" | "windows" | "ubuntu" | "linux" | "android";
export type PlatformWindow = "browser" | "terminal" | "phone";

export interface Platform {
  os: PlatformOs;
  icon: PlatformIcon;
  label: string;
  version: string;
  app: string;
  window: PlatformWindow;
  title?: string;
  address?: string;
  device?: string;
  viewport?: string;
}

/** What the virtual computer shows. Picks the screen component. */
export type ScreenKind = "form" | "list" | "terminal" | "mobile" | "visual" | "perf" | "api" | "chaos" | "verify";

export interface Agent {
  id: string;
  platform: Platform;
  key: AgentKey;
  name: string;
  resp: string;
  kind: ScreenKind;
  url: string;
  /** Demo-seconds when the agent starts. */
  start: number;
  /** Demo-seconds the agent runs. */
  dur: number;
  /** Demo-seconds at which it reports a finding. */
  found?: number[];
  actions: string[];
  log?: string[];
  thoughts: string[];
  /** Live runs: URL of the execution's latest screenshot. When set, it replaces the simulated screen. */
  screenshotUrl?: string | null;
}

export type Severity = "critical" | "high" | "medium" | "low" | "info";

/** A test step that passed only after the vision model located its target. `stepIndex` indexes `Finding.steps`. */
export interface HealedStep {
  stepIndex: number;
  healing: StepHealing;
}

export type DiffLine =
  | { type: "hunk"; text: string }
  | { type: "ctx" | "add" | "del"; n: number; text: string };

export type CheckResult = "pass" | "fail";

export interface VerificationCheck {
  name: string;
  agentId: string;
  result: CheckResult;
}

export interface Finding {
  id: string;
  sev: Severity;
  /** Live runs: no confirmed bug note, so `sev` is a placeholder and the UI shows "Untriaged". */
  untriaged?: boolean;
  title: string;
  agent: AgentKey;
  agentId: string;
  location: string;
  /** Demo-seconds of each lifecycle stage reached: discovered, reproduced, fix proposed, retested, verified. */
  stages: number[];
  desc: string;
  expected: string;
  actual: string;
  steps: string[];
  /** Live runs: the steps that needed vision healing, with the decision the model made. */
  healedSteps?: HealedStep[];
  file?: string;
  diff?: DiffLine[];
  checks?: VerificationCheck[];
  /** Live runs: URL of the screenshot of the failing step. */
  screenshotUrl?: string | null;
}

export type AgentStatus = "queued" | "running" | "found" | "done";

export interface AgentState {
  status: AgentStatus;
  /** Index of the current action, -1 while queued. */
  idx: number;
  /** 0–100. */
  progress: number;
  /** Demo-seconds since the agent started. */
  local: number;
}

export type ActivityKind = "start" | "request" | "nav" | "action" | "finding" | "repro" | "fix" | "verify";

export interface ActivityEvent {
  t: number;
  agent: AgentKey;
  agentId: string;
  kind: ActivityKind;
  text: string;
  detail?: string | null;
  finding?: string;
}
