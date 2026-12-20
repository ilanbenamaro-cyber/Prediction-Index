// lib/csp.d.mts — types for lib/csp.mjs.
export declare const CSP_REPORT_ONLY_HEADER: string;
export declare const NONCE_HEADER: string;
export declare function makeNonce(fill?: (a: Uint8Array) => Uint8Array): string;
export declare function supabaseOrigins(url: string | undefined | null): string[];
export declare function buildCsp(o: { nonce: string; supabaseUrl?: string; dev?: boolean }): string;
export declare function buildStaticCsp(o?: { supabaseUrl?: string; dev?: boolean }): string;
export declare function cspApplies(pathname: string): boolean;
