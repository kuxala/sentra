import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PlansConfigSchema } from "@sentra/contracts";
import type { PlansConfig } from "@sentra/contracts";

/** `apps/cloud/src/config` -> `apps/cloud`, resolved from this module, never from cwd. */
const CLOUD_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const DEFAULT_PLANS_FILE = resolve(CLOUD_ROOT, "config", "plans.json");
const DEFAULT_PORT = 5300;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_OIDC_AUDIENCE = "sentra-cloud";
const DEFAULT_MODEL_BASE_URL = "https://api.deepseek.com";
const DEFAULT_SWEEP_INTERVAL_MS = 3_600_000;
const MIN_SWEEP_INTERVAL_MS = 10_000;
const DEV_AUTH_VALUE = "insecure-local";
const DEV_AUTH_HOST = "127.0.0.1";

export interface CloudModelConfig {
  apiKey: string;
  baseUrl: string;
  modelId: string;
}

export interface CloudConfig {
  port: number;
  host: string;
  dataDir: string;
  publicUrl: string;
  dashboardDir: string;
  oidcAudience: string;
  plansFile: string;
  /** `null` when `SENTRA_MODEL_API_KEY` is unset: AI is disabled. */
  model: CloudModelConfig | null;
  devAuth: boolean;
  sweepIntervalMs: number;
}

export interface LoadCloudConfigParams {
  env: NodeJS.ProcessEnv;
}

export type CloudConfigResult =
  | { status: "ok"; config: CloudConfig }
  | { status: "invalid"; problems: string[] };

export interface LoadPlansParams {
  path: string;
}

export type PlansResult =
  | { status: "ok"; plans: PlansConfig }
  | { status: "invalid"; problems: string[] };

interface RequiredFieldParams {
  raw: string | undefined;
  name: string;
}

type RequiredFieldResult = { status: "ok"; value: string } | { status: "invalid"; problem: string };

interface IntegerFieldParams {
  raw: string | undefined;
  name: string;
  fallback: number;
  min: number;
  max: number | null;
}

type IntegerFieldResult = { status: "ok"; value: number } | { status: "invalid"; problem: string };

interface RawValueParams {
  raw: string | undefined;
}

export function loadCloudConfig({ env }: LoadCloudConfigParams): CloudConfigResult {
  const problems: string[] = [];

  const portField = integerField({ raw: env.PORT, name: "PORT", fallback: DEFAULT_PORT, min: 1, max: 65_535 });
  const port = portField.status === "ok" ? portField.value : DEFAULT_PORT;
  if (portField.status === "invalid") problems.push(portField.problem);

  const sweepField = integerField({
    raw: env.SENTRA_SWEEP_INTERVAL_MS,
    name: "SENTRA_SWEEP_INTERVAL_MS",
    fallback: DEFAULT_SWEEP_INTERVAL_MS,
    min: MIN_SWEEP_INTERVAL_MS,
    max: null,
  });
  const sweepIntervalMs = sweepField.status === "ok" ? sweepField.value : DEFAULT_SWEEP_INTERVAL_MS;
  if (sweepField.status === "invalid") problems.push(sweepField.problem);

  const host = optionalValue({ raw: env.SENTRA_CLOUD_HOST }) ?? DEFAULT_HOST;
  const oidcAudience = optionalValue({ raw: env.SENTRA_OIDC_AUDIENCE }) ?? DEFAULT_OIDC_AUDIENCE;

  const dataDirField = requiredField({ raw: env.SENTRA_CLOUD_DATA_DIR, name: "SENTRA_CLOUD_DATA_DIR" });
  const dataDir = dataDirField.status === "ok" ? resolve(dataDirField.value) : "";
  if (dataDirField.status === "invalid") problems.push(dataDirField.problem);

  const publicUrlField = requiredField({ raw: env.SENTRA_CLOUD_PUBLIC_URL, name: "SENTRA_CLOUD_PUBLIC_URL" });
  let publicUrl = "";
  if (publicUrlField.status === "invalid") {
    problems.push(publicUrlField.problem);
  } else {
    const normalized = normalizeHttpUrl({ raw: publicUrlField.value });
    if (normalized === null) {
      problems.push("SENTRA_CLOUD_PUBLIC_URL must be an absolute http(s) URL");
    } else {
      publicUrl = normalized;
    }
  }

  const dashboardField = requiredField({ raw: env.SENTRA_DASHBOARD_DIR, name: "SENTRA_DASHBOARD_DIR" });
  let dashboardDir = "";
  if (dashboardField.status === "invalid") {
    problems.push(dashboardField.problem);
  } else if (!isAbsolute(dashboardField.value)) {
    problems.push("SENTRA_DASHBOARD_DIR must be an absolute path");
  } else {
    dashboardDir = resolve(dashboardField.value);
  }

  const plansFileValue = optionalValue({ raw: env.SENTRA_PLANS_FILE });
  const plansFile = plansFileValue === null ? DEFAULT_PLANS_FILE : resolve(plansFileValue);

  const apiKey = optionalValue({ raw: env.SENTRA_MODEL_API_KEY });
  let model: CloudModelConfig | null = null;
  if (apiKey !== null) {
    const baseUrl = optionalValue({ raw: env.SENTRA_MODEL_BASE_URL }) ?? DEFAULT_MODEL_BASE_URL;
    const modelId = optionalValue({ raw: env.SENTRA_MODEL_ID });
    if (modelId === null) {
      problems.push("SENTRA_MODEL_ID is required when SENTRA_MODEL_API_KEY is set");
    }
    if (normalizeHttpUrl({ raw: baseUrl }) === null) {
      problems.push("SENTRA_MODEL_BASE_URL must be an absolute http(s) URL");
    }
    if (modelId !== null && isHttpUrl({ raw: baseUrl })) {
      model = { apiKey, baseUrl, modelId };
    }
  }

  const devAuthRaw = env.SENTRA_CLOUD_DEV_AUTH;
  let devAuth = false;
  if (devAuthRaw !== undefined) {
    if (devAuthRaw === DEV_AUTH_VALUE && host === DEV_AUTH_HOST) {
      devAuth = true;
    } else {
      problems.push("dev auth requires host 127.0.0.1");
    }
  }

  if (problems.length > 0) {
    return { status: "invalid", problems };
  }
  return {
    status: "ok",
    config: {
      port,
      host,
      dataDir,
      publicUrl,
      dashboardDir,
      oidcAudience,
      plansFile,
      model,
      devAuth,
      sweepIntervalMs,
    },
  };
}

export function loadPlans({ path }: LoadPlansParams): PlansResult {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return { status: "invalid", problems: [`${path} cannot be read: ${messageOf(error)}`] };
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { status: "invalid", problems: [`${path} is not valid JSON: ${messageOf(error)}`] };
  }

  const parsed = PlansConfigSchema.safeParse(json);
  if (!parsed.success) {
    return {
      status: "invalid",
      problems: parsed.error.issues.map((issue) => {
        const where = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
        return `${path}: ${where}: ${issue.message}`;
      }),
    };
  }
  return { status: "ok", plans: parsed.data };
}

function requiredField({ raw, name }: RequiredFieldParams): RequiredFieldResult {
  const value = raw?.trim();
  if (value === undefined || value.length === 0) {
    return { status: "invalid", problem: `${name} is required` };
  }
  return { status: "ok", value };
}

function integerField({ raw, name, fallback, min, max }: IntegerFieldParams): IntegerFieldResult {
  const text = raw?.trim();
  if (text === undefined || text.length === 0) {
    return { status: "ok", value: fallback };
  }
  if (!/^\d+$/.test(text)) {
    return { status: "invalid", problem: `${name} must be an integer` };
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || (max !== null && value > max)) {
    const range = max === null ? `at least ${min}` : `between ${min} and ${max}`;
    return { status: "invalid", problem: `${name} must be an integer ${range}` };
  }
  return { status: "ok", value };
}

function optionalValue({ raw }: RawValueParams): string | null {
  const value = raw?.trim();
  return value === undefined || value.length === 0 ? null : value;
}

/** Absolute http(s) URL with trailing slashes removed, or null. */
function normalizeHttpUrl({ raw }: RawValueParams): string | null {
  const text = raw?.trim();
  if (text === undefined || text.length === 0) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.toString().replace(/\/+$/, "");
}

function isHttpUrl({ raw }: RawValueParams): boolean {
  return normalizeHttpUrl({ raw }) !== null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
