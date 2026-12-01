// lib/ingest/index.d.ts — the ingest contract. lib/ingest/poller.mjs implements it; a future
// streaming worker must meet the same shape.
export interface FeeSchedule {
  rate: number;
  exponent: number;
  takerOnly: boolean;
}
export interface FeeInfo {
  feesEnabled?: boolean;
  feeSchedule?: FeeSchedule;
}
export interface UniverseMarket extends FeeInfo {
  id: string;
  question?: string;
  groupItemTitle?: string;
  description?: string;
  resolutionSource?: string;
  active: boolean;
  closed: boolean;
  acceptingOrders?: boolean;
  endDate?: string;
  clobTokenIds: string[];
  outcomes?: string | string[];
}
export interface UniverseEvent {
  id: string;
  negRisk?: boolean;
  markets: UniverseMarket[];
}
export interface AskLevel {
  price: string | number;
  size: string | number;
}
/** Book as received from the CLOB (not re-sorted or coerced); `asks` may be empty. */
export interface RawBook {
  asset_id?: string;
  asks: AskLevel[];
  [k: string]: unknown;
}
export type FeeFn = (price: number) => number;

export interface Ingest {
  listUniverse(): Promise<UniverseEvent[]>;
  /** Tokens absent from the response are absent from the map. */
  getBooks(tokenIds: string[]): Promise<Map<string, RawBook>>;
  feeFnOf(tokenId: string): FeeFn | null;
}
export function createPoller(opts?: { fetchImpl?: typeof fetch; userAgent?: string }): Ingest;
export function feeFnFromSchedule(fees: FeeInfo | null | undefined): FeeFn | null;
