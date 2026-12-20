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
