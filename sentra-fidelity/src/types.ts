/** `android` only names a runner profile's target; no Android baseline exists (index question 3). */
export type Os = 'linux' | 'windows' | 'macos' | 'android';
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
export interface ElementBox { key: string; tag: string; box: Box }
export interface Observation { probe: string; category: Category; value: Json; boxes: ElementBox[]; screenshot: string; error?: string }
export interface Run {
  schema: 1; id: string; capturedAt: string; mode: 'real' | 'profile'; hostOs: Os;
  osRelease: string; architecture: string; chromeVersion: string; chromeMajor: number;
  executable: string; headless: true; viewport: Viewport; deviceScaleFactor: number;
  suiteHash: string; harnessHash: string; suiteRevision: string; profile: Profile | null;
  baselineSource: string | null; applied: string[]; limitations: string[]; observations: Observation[];
}
export interface Mismatch { category: string; probe: string; field: string; expected: Json; actual: Json; classification: 'not-simulable' | 'measurement-error'; reason: string }
export interface CategoryScore { passed: number; total: number; score: number | null }
export interface PixelResult { probe: string; differentShare: number; passed: boolean; baseline: string; actual: string; diff: string }
export interface Report { baseline: string; actual: string; baselineOs: Os; actualOs: Os; chromeMajor: number; versions: string[]; thresholds: Json; categories: Record<string, CategoryScore>; mismatches: Mismatch[]; pixels: PixelResult[]; notSimulable: Mismatch[]; caveats: string[] }
