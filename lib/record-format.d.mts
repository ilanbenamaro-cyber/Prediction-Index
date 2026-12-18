// lib/record-format.d.mts — types for lib/record-format.mjs (the /track-record view model).

/** One signal's opened/resized log, as lib/record-store.mjs readSignalLogs returns it. */
export interface SignalLog {
  kind: 'edge' | 'calibration';
  signalId: string;
  events: { seq: number; kind: string; payload: unknown }[];
  anchorSeq: number | null;
}

export declare const RECORD_PAGE_SIZE: number;
export declare const RECORD_SUB_LEAD: string;
export declare const NOT_COUNTED_NOTE: string;
export declare const TABLE_MISSING_NOTE: string;
export declare function binInterval(predicted: { lo: number | null; hi: number | null } | null | undefined): { lo: number; hi: number } | null;

export interface Card {
  scored: number;
  /** [promised met (edges) | won (calibration), scored] */
  promisedMetOrWon: [number, number];
  medianReturn: number | null;
  open: number;
  void: number;
  excluded: number;
  excludedReasons: { reason: string; n: number }[];
  /** always null: awaiting resolution needs gamma data the page does not read */
  awaiting: number | null;
  byFamily: { family: string; scored: number }[] | null;
  /** Wilson 95% interval on promisedMetOrWon; null when nothing is scored */
  hitRate: Interval | null;
  /** mean per-share (outcome − price paid − fee), in points of the $1 payout, with a 95% t-interval */
  alpha: MeanCI | null;
  /** "Too early to call (n = 36)" unless n ≥ MIN_N_TO_CALL and the CI excludes 0; null when nothing is scored */
  verdict: Verdict | null;
}

export interface Interval { k: number; n: number; rate: number; lo: number; hi: number }
export interface MeanCI { n: number; mean: number; sd: number | null; lo: number | null; hi: number | null }
export interface Verdict { call: 'too_early' | 'ahead' | 'behind'; text: string }
export declare const Z95: number;
export declare const MIN_N_TO_CALL: number;
export declare function wilson(k: number, n: number, z?: number): Interval | null;
export declare function t975(df: number): number;
export declare function meanCI(xs: number[]): MeanCI | null;
export declare function alphaPerShare(r: { shares: unknown; paid: unknown; cost: unknown; fees: unknown }): number | null;
export declare function verdict(alpha: MeanCI | null, n: number): Verdict | null;

export interface BinRow {
  binsVersion: string;
  binKey: string;
  predicted: { rate: number | null; lo: number | null; hi: number | null };
  /** observed YES rate with its Wilson 95% interval */
  observed: { k: number; n: number; rate: number; lo: number; hi: number };
  /** mean implied-YES ask paid by the bin's scored signals (YES ask, or 1 − NO ask), before fees; null if unknown */
  meanAsk: number | null;
}

export interface TableRow {
  key: string;
  kind: 'edge' | 'calibration';
  signalId: string;
  basis: 'qualified' | 'anchor';
  status: 'scored' | 'void' | 'excluded';
  reason: string | null;
  label: string;
  family: string | null;
  href: string | null;
  resolvedAt: string | null;
  scoredAt: string | null;
  shares: number | null;
  cost: number | null;
  fees: number | null;
  paid: number | null;
  pnl: number | null;
  ret: number | null;
  promisedMet: boolean | null;
  won: boolean | null;
  sha: string | null;
  shaShort: string | null;
  /** booksSha256 of the scored (qualifying / anchor) event, null when not logged */
  booksSha256: string | null;
  /** title of the verify cell: the resolution hash and the qualifying quote's books hash */
  verifyTitle: string | null;
}

export interface TrackRecord {
  guaranteed: Card;
  statistical: Card;
  binsHeld: BinRow[];
  scored: TableRow[];
  notCounted: TableRow[];
  notCountedLogged: number;
  lastScoredAt: string | null;
  /** signal_scores table missing (migration 0021 not applied) */
  tableMissing: boolean;
  /** display read only: listed live rows whose display row is not written yet (labels fall back to the id) */
  missingDisplay: number;
}

/** record_counts() (migration 0024), as lib/record-display.mjs countsFromRpc / recordCounts return it. */
export interface RecordCounts {
  edgeOpen: number;
  calibrationOpen: number;
  notCountedLogged: number;
  missingDisplay: number | null;
  countedAnchorKeys: string[];
}

export interface PageOf<T> { rows: T[]; page: number; pages: number }

/** One cached /track-record page: the model with ONE page of each table. */
export interface TrackRecordPage extends Omit<TrackRecord, 'scored' | 'notCounted'> {
  scoredTotal: number;
  scored: PageOf<TableRow>;
  notCountedTotal: number;
  notCounted: PageOf<TableRow>;
  /** when the data was read (ISO) */
  asOf: string;
  /** 'display' = signal_score_display read; 'events' = the old full read (migration 0024 missing) */
  source: 'display' | 'events';
}

export declare function rowLabel(kind: string, payload: unknown, signalId?: string): string;
export declare function median(xs: number[]): number | null;
export declare function buildTrackRecord(input: {
  scores: unknown[]; logs?: SignalLog[]; displays?: Map<number, unknown> | null; counts?: RecordCounts | null;
  nowMs?: number; tableMissing?: boolean;
}): TrackRecord;
export declare function pageSlice<T>(rows: T[], page: unknown, size?: number): PageOf<T>;
export declare function pageParam(v: unknown): number;
export declare function trackRecordPage(v: TrackRecord, p: unknown, np: unknown, meta: { asOf: string; source: 'display' | 'events' }): TrackRecordPage;
export declare function asOfUtc(iso: string | null | undefined): string | null;
