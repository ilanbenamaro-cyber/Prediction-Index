// lib/drawer-focus.d.mts — types for lib/drawer-focus.mjs.
export declare const DRAWER_SIDE_MIN_PX: number;
export declare function isModalWidth(w: unknown): boolean;
export declare const MODAL_QUERY: string;
export declare const FOCUSABLE: string;
export declare function trapNext(index: number, count: number, back: boolean): number | null;
export declare const OPENER_ATTR: string;
export declare function openerSelector(key: string): string;
export declare const KEEP_LIVE: Set<string>;
export declare const BACKDROP_FIELD: string;
export declare function inertSiblings(el: Element, childrenOf: (n: Element) => Element[]): Element[];
