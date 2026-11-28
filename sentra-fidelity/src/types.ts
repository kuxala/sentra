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
export interface Run {
  schema: 1; captureContract: string; id: string; capturedAt: string; mode: 'real' | 'profile'; hostOs: Os;
  osRelease: string; architecture: string; chromeVersion: string; chromeMajor: number;
  executable: string; headless: true; viewport: Viewport; deviceScaleFactor: number;
  suiteHash: string; harnessHash: string; suiteRevision: string; profile: Profile | null;
  baselineSource: string | null; applied: string[]; limitations: string[]; observations: Observation[];
}
export interface Mismatch { category: string; probe: string; field: string; expected: Json; actual: Json; classification: 'not-simulable' | 'measurement-error'; reason: string }
export interface CategoryScore { passed: number; total: number; score: number | null }
export interface PixelResult { probe: string; differentShare: number; differentPixels: number; allowedDifferentPixels: number; passed: boolean; baseline: string; actual: string; diff: string }
export interface NoiseThreshold { width: number; height: number; maximumNoisePixels: number; allowedDifferentPixels: number; samples: number }
export interface Calibration { schema: 1; captureContract: string; chromeMajor: number; suiteHash: string; method: string; perceptualYiqThreshold: number; noiseMarginPixels: number; controls: { os: Os; baseline: string; repeat: string; baselineHash: string; repeatHash: string }[]; probes: Record<string,NoiseThreshold> }
export interface LayoutTextAnalysis { totalLayoutFailures: number; failuresInTextProbes: number; failuresWithMatchedText: number; failuresWithDifferentText: number; failuresWithoutComparableText: number; matchedTextBoxes: CategoryScore; differentTextBoxes: CategoryScore; detail: {probe:string;element:string;textMatches:boolean|null;layoutMatches:boolean}[]; interpretation:string }
export interface ComparisonColumn { unprofiled: CategoryScore; profiled: CategoryScore; realVsReal: CategoryScore; gainPercentagePoints: number | null }
export interface Report { calibrationHash: string; layoutTextAnalysis: LayoutTextAnalysis; comparison?: { host: Os; profile: string; unprofiledRun: string; realVsRealRun: string; categories: Record<string,ComparisonColumn> }; baseline: string; actual: string; baselineOs: Os; actualOs: Os; chromeMajor: number; versions: string[]; thresholds: Json; categories: Record<string, CategoryScore>; mismatches: Mismatch[]; pixels: PixelResult[]; notSimulable: Mismatch[]; caveats: string[] }
