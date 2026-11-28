export type Os = 'linux' | 'windows' | 'macos';
export type Category = 'layout' | 'text' | 'identity' | 'input';
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Viewport { width: number; height: number }

export interface Profile {
  name: string; targetOs: Os; viewport: Viewport; deviceScaleFactor: number;
  touch: boolean; scrollbarStyle: 'native' | 'overlay' | 'classic';
  fonts: Record<string, string>; modifierKey: 'Control' | 'Meta';
  userAgent?: string; platform?: string; useReferenceIdentity?: boolean;
  clientHints?: { platform: string; platformVersion: string; architecture: string; bitness: string; model: string; mobile: boolean };
  media: { colorScheme: 'light' | 'dark'; reducedMotion: 'reduce' | 'no-preference'; forcedColors: 'none' | 'active' };
}

export interface Box { x: number; y: number; width: number; height: number }
export interface TextGeometry { text: string; width: number; height: number; font: string }
export interface ElementBox { key: string; tag: string; box: Box; textGeometry?: TextGeometry | null }
export interface Observation { probe: string; category: Category; value: Json; boxes: ElementBox[]; screenshot: string; error?: string }

export interface SurfaceIdentity {
  userAgent: string | null;
  platform: string | null;
  uaDataPlatform: string | null;
  maxTouchPoints?: number | null;
}

export interface IdentitySurfaces {
  document: SurfaceIdentity | null;
  sameOriginFrame: SurfaceIdentity | null;
  crossOriginFrame: SurfaceIdentity | null;
  popup: SurfaceIdentity | null;
  dedicatedWorker: SurfaceIdentity | null;
  sharedWorker: SurfaceIdentity | null;
  serviceWorker: SurfaceIdentity | null;
  unsupported: string[];
}

export type IdentityMode = 'declared' | 'top-document';

export interface IdentityCheck {
  mode: IdentityMode;
  expected: SurfaceIdentity;
  surfaces: { surface: 'document' | 'sameOriginFrame' | 'crossOriginFrame' | 'popup' | 'dedicatedWorker' | 'sharedWorker' | 'serviceWorker'; pass: boolean; observed: SurfaceIdentity | null }[];
  consistent: boolean;
  unsupported: string[];
  declaredMatchesReference: boolean | null;
}

export interface LaunchFlags {
  passed: string[];
  defaultArgsRemoved: string[];
  headed: boolean;
}

export interface Run {
  schema: 2;
  captureContract: string;
  id: string;
  capturedAt: string;
  mode: 'real' | 'profile';
  hostOs: Os;
  osRelease: string;
  architecture: string;
  chromeVersion: string;
  chromeMajor: number;
  executable: string;
  headed: boolean;
  viewport: Viewport;
  deviceScaleFactor: number;
  suiteHash: string;
  splitHash: string;
  profile: Profile | null;
  baselineSource: string | null;
  flags: LaunchFlags;
  fontMatches: Record<string, string> | null;
  applied: string[];
  limitations: string[];
  identity: IdentityCheck | null;
  observations: Observation[];
}

export interface Mismatch {
  category: string; probe: string; field: string; expected: Json; actual: Json;
  classification: 'not-simulable' | 'measurement-error';
  reason: string;
}

export interface CategoryScore { passed: number; total: number; score: number | null }
export interface SetScore { layout: CategoryScore; text: CategoryScore; identity: CategoryScore; input: CategoryScore; pixels: { passed: number; total: number } }

export interface PixelResult { probe: string; differentShare: number; differentPixels: number; allowedDifferentPixels: number; passed: boolean; baseline: string; actual: string; diff: string; set: 'tuning' | 'held-out' }

export interface NoiseThreshold { width: number; height: number; maximumNoisePixels: number; allowedDifferentPixels: number; samples: number }

export interface Calibration {
  schema: 2;
  captureContract: string;
  chromeMajor: number;
  suiteHash: string;
  splitHash: string;
  method: string;
  perceptualYiqThreshold: number;
  noiseMarginPixels: number;
  controls: { os: Os; mode: 'headed' | 'headless'; baseline: string; repeat: string; baselineHash: string; repeatHash: string }[];
  probes: Record<string, NoiseThreshold>;
}

export interface Report {
  calibrationHash: string;
  suiteHash: string;
  splitHash: string;
  baseline: string;
  actual: string;
  unprofiled: string | null;
  ceiling: string | null;
  baselineOs: Os;
  actualOs: Os;
  chromeMajor: number;
  versions: string[];
  headed: boolean;
  tuning: SetScore;
  heldOut: SetScore;
  identity: IdentityCheck | null;
  categories: Record<string, CategoryScore>;
  mismatches: Mismatch[];
  pixels: PixelResult[];
  fixed: string[];
  remaining: string[];
  introduced: string[];
  caveats: string[];
}
