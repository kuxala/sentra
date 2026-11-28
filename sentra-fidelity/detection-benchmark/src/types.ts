export type Category = 'layout-text' | 'forms' | 'keyboard' | 'async' | 'platform';
export type Kind = 'click' | 'fill' | 'press' | 'double' | 'wait';
export interface Action { kind: Kind; target: string; value?: string; waitMs?: number }
export interface Check { key: string; selector: string; expected: string; property: 'text' | 'value' | 'count' }
export interface Task { id: string; instruction: string; actions: Action[]; checks: Check[] }
export interface Seed { id: string; defectId: string | null; category: Category; title: string; scope: string; oracle: string; target: string; expected: string; reproduction: string }
export interface Pages { faulty: string; repaired: string }
export interface Finding { key: string; selector: string; expected: string; actual: string; kind: 'contract' | 'geometry' }
export interface Observation { values: Record<string,string>; geometry: Finding[]; document: string; platform: string }
export interface Attempt { id: string; repetition: number; arm: string; variant: string; status: 'ok'|'infrastructure-error'; error?: string; observation?: Observation; findings: Finding[]; oraclePassed?: boolean; screenshot: string; elapsedMs: number; resetMs: number; actions: unknown[] }
export interface Sample { at: number; processes: number; rssBytes: number; cpuPercent: number }
export interface RunMetadata { schema: number; id: string; started: string; mode: string; hostOs: string; osRelease: string; architecture: string; hardware: string; virtualization: string; chromeVersion: string; chromeMajor: number; executable: string; freezeHash: string; detector: string; settings: unknown; attempts: number; wallMs: number; startupMs: number; closeMs: number; samples: Sample[]; telemetryErrors: string[]; resourceUsage: NodeJS.ResourceUsage; hostLoad: number[]; maxConcurrency: number; apiUsage: unknown; costs: unknown; fatalError: string|null }
