// lib/brand.d.mts — types for lib/brand.mjs.
export declare const NAME: string;
export declare const SHORT_NAME: string;
export declare const TAGLINE: string;
export declare const DESCRIPTION: string;
export declare const TITLE_TEMPLATE: string;
export declare function fullTitle(title?: string | null): string;
export declare const ACCESS_REQUEST_EMAIL: string | null;
export declare const THEME: { background: string; theme: string };
export declare function siteUrl(env?: Record<string, string | undefined>): string;
