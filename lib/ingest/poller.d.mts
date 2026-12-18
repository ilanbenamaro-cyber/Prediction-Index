// lib/ingest/poller.d.mts — types for poller.mjs, the ingest contract; a future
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
  slug?: string;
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
  volumeNum?: number;
  bestAsk?: number;
  bestBid?: number;
}
export interface UniverseEvent {
  id: string;
  negRisk?: boolean;
  slug?: string;
  title?: string;
  /** event tag labels (calibration category) */
  tags: string[];
  /** >= 1 open market; single-market events carry only the calibration fields */
  markets: UniverseMarket[];
}
export interface ClosedMarket {
  id: string;
  question?: string;
  outcomes?: string | string[];
  outcomePrices?: string | string[];
  closedTime?: string;
  endDate?: string;
  volumeNum?: number;
  clobTokenIds?: string | string[];
  closed?: boolean;
}
export interface ClosedEvent {
  id: string;
  closedTime: string | null;
  tags: string[];
  markets: ClosedMarket[];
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
  walkResolvedMarkets(opts: {
    source: 'closedEvents' | 'openEvents';
    endDateMin?: string;
    endDateMax?: string;
    closedSince?: string;
    onEvent: (ev: ClosedEvent) => void | Promise<void>;
  }): Promise<{ events: number; markets: number; pages: number; shrunkPages: number }>;
  getPriceHistory(tokenId: string): Promise<{ t: number; p: number }[]>;
  /** Closed markets by id, batched; ids gamma does not return are absent. Throws on a non-array body. */
  getClosedMarkets(ids: string[]): Promise<Map<string, any>>;
  getMarketContext(marketId: string): Promise<{ market: any; eventId: string | null; tags: string[] } | null>;
}
export const GAMMA_IDS_PER_CALL: number;
export function createPoller(opts?: { fetchImpl?: typeof fetch; userAgent?: string; retryDelayMs?: number; booksRetryDelayMs?: number; booksBudgetMs?: number }): Ingest;
