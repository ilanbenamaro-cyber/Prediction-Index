// lib/detail-data.d.mts — types for lib/detail-data.mjs (the detail page's data assembly).
import type { MarketRecord, ServeBody, ThresholdDelta, BiggestMoves, LegMovement } from '../components/zones/market-record';
import type { HistoryUI } from '../components/zones/TrendHistory';
import type { Membership } from '../components/zones/AddToWatchlist';

export type ChartKind = 'binary' | 'categorical' | 'deadline_cdf' | 'directional_touch' | 'ladder';
export interface NarrativeBits {
  change7: number | null;
  change30: number | null;
  bandDirection: 'narrowing' | 'widening' | 'steady' | null;
}
export interface VisibleRow {
  market_id: string;
  scope: string;
  org_id: string | null;
}
export interface WatchState {
  orgs: { id: string; name: string }[];
  membership: Membership;
  key: string;
}
export interface DetailDeps {
  serve: (id: string) => Promise<{ status: number; body: ServeBody }>;
  readHistoryLean: (id: string, days: number, kind: ChartKind) => Promise<unknown[]>;
  readBackfillStatus: (id: string) => Promise<string | null>;
  needsBackfill: (status: string | null) => boolean;
  scheduleBackfill: (id: string) => void;
  readDeadlineEdgesForEvent: (id: string) => Promise<{ id: string; legIds: string[] }[]>;
  readWatch: () => Promise<{ orgs: { id: string; name: string }[]; visible: VisibleRow[] }>;
  log?: { error: (...a: unknown[]) => void };
}
export type DetailResult =
  | { ok: false; status: number; errorRef: string; message?: undefined }
  | { ok: false; status: number; message: string; errorRef?: undefined }
  | {
      ok: true;
      record: MarketRecord;
      envelope: ServeBody;
      hist: HistoryUI;
      deltas: ThresholdDelta[];
      movers: BiggestMoves;
      narrativeBits: NarrativeBits;
      legMovement: LegMovement | null;
      timingEdges: { id: string; legIds: string[] }[];
      watch: WatchState | null;
    };

export declare function chartKindOf(record: unknown): ChartKind;
export declare function membershipOf(id: string, visible: VisibleRow[] | null | undefined): { membership: Membership; key: string };
export declare function buildHistory(rows: unknown[], record: unknown, o?: { backfillStatus?: string | null; readError?: boolean }): HistoryUI;
export declare function narrativeBitsOf(rows: unknown[], hist: HistoryUI): NarrativeBits;
export declare function loadDetailData(id: string, deps: DetailDeps): Promise<DetailResult>;
