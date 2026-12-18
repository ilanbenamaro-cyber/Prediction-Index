// lib/cron-store.d.mts — types for lib/cron-store.mjs.
export declare const MISSING_SCHEMA_CODES: readonly string[];
export declare function isMissingSchemaError(error: { code?: string } | null | undefined): boolean;
export declare function acquireLease(key: string, holder: string, ttlS: number): Promise<boolean>;
export declare function releaseLease(key: string, holder: string): Promise<boolean>;
export declare function writeHeartbeat(row: Record<string, unknown>): Promise<void>;
export declare function readHealthInputs(): Promise<{ rows: Array<{ job: string; last_ok: string | null }>; universeRefreshedAt: string | null }>;
export declare const CRON_STORE: Readonly<{
  acquireLease: typeof acquireLease;
  releaseLease: typeof releaseLease;
  writeHeartbeat: typeof writeHeartbeat;
}>;
