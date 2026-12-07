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
}

export interface BinRow {
  binsVersion: string;
  binKey: string;
  predicted: { rate: number | null; lo: number | null; hi: number | null };
  observed: { k: number; n: number; rate: number };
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
}

export declare function rowLabel(kind: string, payload: unknown, signalId?: string): string;
export declare function median(xs: number[]): number | null;
export declare function buildTrackRecord(input: { scores: unknown[]; logs: SignalLog[]; nowMs?: number; tableMissing?: boolean }): TrackRecord;
export declare function pageSlice<T>(rows: T[], page: unknown, size?: number): { rows: T[]; page: number; pages: number };
