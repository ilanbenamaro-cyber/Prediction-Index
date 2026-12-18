// lib/safe-error.d.mts — types for lib/safe-error.mjs.
type Log = (...args: unknown[]) => void;
export declare function safeError(e: unknown, context: string, log?: Log): { ref: string; userMessage: 'internal' };
export declare function internalErrorBody(e: unknown, context: string, log?: Log): { error: 'internal'; ref: string };
export declare function redactRunSummary<T extends object>(summary: T, context: string, log?: Log): T & { ref: string };
