import type { Profile } from '../../../src/types.js';

export type Mode = 'stock' | 'windows' | 'macos';

export interface HarnessProfile {
  name: string;
  targetOs: 'linux' | 'windows' | 'macos';
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  touch: boolean;
  scrollbarStyle: 'native' | 'overlay' | 'classic';
  fonts: Record<string, string>;
  modifierKey: 'Control' | 'Meta';
  userAgent?: string;
  platform?: string;
  useReferenceIdentity?: boolean;
  clientHints?: { platform: string; platformVersion: string; architecture: string; bitness: string; model: string; mobile: boolean };
  media: { colorScheme: 'light' | 'dark'; reducedMotion: 'reduce' | 'no-preference'; forcedColors: 'none' | 'active' };
}

export interface IdentityHintValue {
  platform: string;
  platformVersion: string;
  architecture: string;
  bitness: string;
  model: string;
  mobile: boolean;
  wow64: boolean;
  brands: { brand: string; version: string }[];
  fullVersionList: { brand: string; version: string }[];
  formFactors?: string[];
}

export interface ReferenceRun {
  observations: { probe: string; value: unknown }[];
}

export interface CaptureEnvironment {
  hostOs: string;
  osRelease: string;
  architecture: string;
  chromeVersion: string;
  executable: string;
  headless: boolean;
  flags: string[];
}

export interface CaptureResult {
  mode: Mode;
  profile: HarnessProfile | null;
  capturedAt: string;
  environment: CaptureEnvironment;
  reference: string | null;
  applied: string[];
  results: Record<string, unknown>;
  screenshots: Record<string, string>;
  errors: Record<string, string>;
}

export type { Profile };
