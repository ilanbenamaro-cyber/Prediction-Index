// lib/page-titles.d.mts — types for lib/page-titles.mjs.
export declare const TITLES: {
  home: string;
  markets: string;
  watchlist: string;
  trackRecord: string;
  alerts: string;
  howItWorks: string;
  welcome: string;
  terms: string;
  login: string;
  signup: string;
  resetPassword: string;
  resetPasswordUpdate: string;
  notFound: string;
  gallery: string;
  market: string;
  edge: string;
  calibration: string;
};
export declare const APP_ERROR_TITLE: string;
export declare function marketTitle(record: unknown, slug?: string | null, shown?: string | null): string;
export declare function edgeTitle(edge: unknown, id?: string | null, shown?: string | null): string;
export declare function calibrationTitle(d: unknown, marketId?: string | null): string;
export declare const ROUTE_TITLES: { route: string; key: keyof typeof TITLES; file: string; dynamic?: string }[];
