// lib/live-status.d.mts — types for lib/live-status.mjs.
export declare const POLL_MS: number;
export declare const PULSE_MS: number;
export declare function shouldPoll(a: { visible: boolean; lastMs: number; nowMs: number; intervalMs?: number }): boolean;
export declare function countNew(firstSeenSec: (number | null)[], sinceSec: number): number;
export declare function newPillText(n: number): string | null;
export declare function epochSec(iso: string | null | undefined): number | null;
export declare function ageSecAt(iso: string | null | undefined, nowMs: number): number | null;
export declare const EXPLAINER_KEY: string;
export declare const EXPLAINER_SESSION_KEY: string;
export declare const EXPLAINER_VISITS: number;
export declare const EXPLAINER_DONE: string;
export declare function explainerState(stored: string | null, countedThisSession: boolean): { show: boolean; store: string | null };
export declare const NEW_WINDOW_SEC: number;
export declare function recentAges(firstSeenIso: (string | null | undefined)[], nowMs: number): number[];
