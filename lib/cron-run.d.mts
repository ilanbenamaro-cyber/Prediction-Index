// lib/cron-run.d.mts — types for lib/cron-run.mjs.
export type CronJob = 'scan' | 'universe' | 'score' | 'calibration-refresh' | 'snapshot' | 'backfill';
export interface CronResult {
  status: number;
  body: object;
  summary?: object;
  background?: () => Promise<{ status?: number; summary?: object } | void>;
}
export interface CronStore {
  acquireLease(key: string, holder: string, ttlS: number): Promise<boolean>;
  releaseLease(key: string, holder: string): Promise<unknown>;
  writeHeartbeat(row: Record<string, unknown>): Promise<void>;
}
export interface CronJobOptions {
  leaseKey?: string;
  store?: CronStore;
  log?: { error: (...a: unknown[]) => void };
  now?: () => number;
  holder?: string;
  rss?: () => number;
  schedule?: ((task: () => Promise<void>) => void) | null;
}
export declare const CRON_LEASE_TTL_S: Readonly<Record<CronJob, number>>;
export declare const MISSING_SCHEMA_LOG: string;
export declare function compactSummary(summary: unknown): Record<string, unknown>;
export declare function outcomeForStatus(status: number): 'ok' | 'aborted' | 'error';
export declare function withCronJob(
  job: CronJob,
  ttlS: number,
  fn: () => Promise<CronResult>,
  opts?: CronJobOptions,
): Promise<{ status: number; body: object }>;
