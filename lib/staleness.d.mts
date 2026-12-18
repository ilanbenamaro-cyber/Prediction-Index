// lib/staleness.d.mts — types for lib/staleness.mjs.
export declare const STALE_MS: number;
export declare function isStale(computedAt: string | null | undefined, nowMs?: number): boolean;
