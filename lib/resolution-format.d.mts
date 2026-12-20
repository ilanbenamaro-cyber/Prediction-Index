// lib/resolution-format.d.mts — types for lib/resolution-format.mjs.
export type ResolutionStatus = 'proposed' | 'disputed';
export declare function resolutionChip(status: unknown): { status: ResolutionStatus; text: string; title: string; field: string } | null;
export declare function worstOf(values: readonly unknown[] | null | undefined): ResolutionStatus | null;
export declare function resolutionWords(status: unknown): string | null;
