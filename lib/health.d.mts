// lib/health.d.mts — types for lib/health.mjs.
export type HealthInput =
  { kind: 'ok'; rows: Array<{ job: string; last_ok: string | null }>; universeRefreshedAt: string | null } | { kind: 'missing' } | { kind: 'error' };
export interface JobHealth {
  ok: boolean;
  ageSec: number | null;
  limitSec: number;
}
export declare const HEALTH_LIMITS_SEC: Readonly<Record<string, number>>;
export declare const HEALTH_JOBS: readonly string[];
export declare function healthReport(
  input: HealthInput,
  nowMs: number,
): {
  status: 200 | 503;
  body: { ok: false; reason: 'not_configured' | 'unavailable' } | { ok: boolean; jobs: Record<string, JobHealth>; universeAgeSec: number | null };
};
