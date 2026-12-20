// lib/kbd-scope.d.mts — types for lib/kbd-scope.mjs.
export declare const KBD_STORAGE_KEY: string;
export declare const NAV_KEYS: string[];
export declare const ACTION_KEYS: string[];
export declare function shortcutsEnabled(stored: string | null): boolean;
export declare function keyInScope(a: {
  key: string;
  pathname: string;
  search?: string;
  enabled?: boolean;
  target: { tagName?: string; isContentEditable?: boolean; inRail?: boolean } | null;
}): boolean;
