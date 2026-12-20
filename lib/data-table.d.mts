// lib/data-table.d.mts — types for lib/data-table.mjs.
export declare const DEFAULT_PAGE_ROWS: number;
export declare const ALL_ROWS: string;
export declare const ROW_KEY_SLOT: string;
export interface SortColumn {
  key: string;
  sortable?: boolean;
  firstDir?: 'asc' | 'desc';
}
export type SortState = { key: string; dir: 'asc' | 'desc' } | null;
export declare function parseSort(raw: unknown, columns: SortColumn[]): SortState;
export declare function sortParam(s: SortState): string | null;
export declare function nextSort(current: SortState, col: SortColumn): SortState;
export declare function ariaSort(s: SortState, key: string): 'ascending' | 'descending' | undefined;
export declare function sortRows<T>(items: T[], s: SortState, valueOf: (it: T, key: string) => number | null | undefined, groupOf?: (it: T) => string): T[];
export declare function pageRows<T>(items: T[], rowsParam: unknown, limit?: number): { rows: T[]; total: number; shown: number; cut: boolean };
export declare const LIST_MAX_PX: number;
export declare const LIST_MAX_COLS: number;
export declare function listModeAttrs(slots: string[]): Record<string, string>;
export declare function listModeStaticCss(): string;
