// lib/design-tokens.d.mts — types for lib/design-tokens.mjs.
export declare const BEGIN: string;
export declare const END: string;
export declare function splitTokenBlock(css: string): { block: string; before: string; after: string };
export declare function parseTokens(css: string): { name: string; value: string }[];
export declare function resolveTokens(css: string): Map<string, string | null>;
export declare function hexToRgb(hex: string): [number, number, number] | null;
export declare function luminance(hex: string): number;
export declare function contrast(a: string, b: string): number;
export declare const SURFACES: readonly string[];
export declare const FLOORS: readonly (readonly [string, string, number, string])[];
export declare function checkFloors(css: string): { fg: string; bg: string; min: number; why: string; ratio: number | null; ok: boolean }[];
export declare const oklab: (hex: string) => [number, number, number];
export declare function oklch(hex: string): [number, number, number];
export declare function deltaE(a: string, b: string, kind?: 'protan' | 'deutan' | 'tritan'): number;
export declare const CHART_SERIES: readonly string[];
export declare const CHART_MIN_DE: number;
export declare function chartPairs(css: string): { a: string; b: string; normal: number; protan: number; deutan: number; tritan: number; worst: number }[];
