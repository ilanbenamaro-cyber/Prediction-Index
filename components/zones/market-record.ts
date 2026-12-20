// components/zones/market-record.ts — TypeScript shapes for the /api/market record
// the detail view consumes. The record is produced by the verified core/ pipeline
// (untyped .mjs), so these interfaces type the boundary the detail reads — all fields
// optional where the detail must degrade gracefully on a thin record (no `any`).

export interface LadderRow {
  label: string;
  threshold: number;
  prob: number;
  adjusted_prob: number;
  bucket_prob: number;
  raw_prob?: number;
  volume?: number;
  volume_tier?: string;
}

export type Tier = 'high' | 'medium' | 'low';

export interface ConfidenceDimension {
  tier?: Tier;
  score?: number;
  reasons?: string[];
}

// Two INDEPENDENT trust dimensions (the conceptual split): reliability = is the displayed number
// trustworthy; liquidity = can you transact at this price. See migration 0010 / methodology 1.5.0.
export interface Confidence {
  reliability?: ConfidenceDimension;
  liquidity?: ConfidenceDimension;
}

export interface Range {
  central?: number;
  low?: number;
  high?: number;
  tail_insensitive?: boolean;
}

export interface Analytics {
  shape?: { skew_bowley?: number; entropy?: number; fat_tail?: number; dominant_bucket?: { label?: string } };
  dispersion?: { trend?: string; iqr_width?: number };
  velocity?: { acceleration?: string; drift_30d_annualized?: number };
  descriptor?: string;
}

export interface TouchPoint {
  level: number; // in the ladder's derived unit (mantissa)
  prob: number; // HIGH: P(touch ≥ level); LOW: P(touch ≤ level)
  volume?: number;
}

export interface ImpliedRange {
  low?: number | null;
  high?: number | null;
  confidence?: number; // e.g. 0.5
  low_label?: string; // display string incl. honest "< $X" outside-ladder cases
  high_label?: string;
  unit?: string;
}

export interface CategoricalOutcome {
  label: string;
  probability: number | null; // normalized (de-vigged) — sums to ~1 across point-priced outcomes; null for a bound-only leg (R8)
  raw_probability?: number | null; // observed YES midpoint, pre-normalization
  volume?: number | null;
  midpoint_source?: string | null;
  deadline?: number | null; // guarded boards: the question's "by/before <date>" key (yyyymmdd), when the leg has a question
  bound_only?: 'upper' | 'lower'; // R8: quoted on one side of the book (≤ ask / ≥ bid); exclusive boards then carry probability null
  leg_end_date?: string; // guarded boards: the leg's gamma endDate, when present
}

/** 1.18.0 bucket mass guard (omit-when-absent; see core/bucket-guard.js). */
export interface BucketGuard {
  verdict: 'mass_out_of_band' | 'condition_below_floor' | 'shape_uninformative' | 'conditional';
  raw_only: boolean;
  reason?: string;
  bucket_mass: number;
  total_mass?: number;
  condition?: { probability: number; excluded: Array<{ label: string; raw_probability: number; midpoint_source?: string }> };
}
export interface BoundRung { threshold: number; label?: string; bound: 'upper' | 'lower'; value: number }
export interface RawBucket { label: string; lo: number | null; hi: number | null; raw_probability: number | null; midpoint_source?: string | null }

export interface Derived {
  kind?: 'binary' | 'threshold_ladder' | 'directional_touch' | 'categorical' | 'deadline_cdf';
  bucket_guard?: BucketGuard;
  buckets_raw?: RawBucket[];
  weightless_buckets?: Array<{ label: string; threshold: number; reason: 'min_tick' | 'one_sided' }>;
  bound_only?: BoundRung[]; // R8: survival rungs quoted on one side of the book, left out of the curve
  probability?: number; // binary: YES midpoint (the headline)
  probability_no?: number | null;
  // categorical fields
  outcomes?: CategoricalOutcome[];
  dominant_outcome?: string | null;
  dominant_prob?: number;
  entropy?: number;
  consensus_strength?: 'HIGH' | 'MEDIUM' | 'LOW';
  implied_winner?: string | null;
  // 5.6 exclusivity guard — present ONLY on guarded (non-exclusive) categorical records;
  // when present, dominant_*/entropy/consensus_strength/implied_winner are suppressed.
  exclusivity?: {
    verdict: 'nested_deadline' | 'non_exclusive' | 'ambiguous' | 'insufficient_outcomes';
    basis?: { filtered_sum?: number; real_legs?: number; dated_fraction?: number; text_monotone?: boolean; end_date_monotone?: boolean };
    headline?: { label: string; raw_probability: number | null };
  };
  implied_median?: number;
  implied_mean?: number;
  median?: Range;
  mean?: Range;
  iqr?: { p25?: number; p75?: number };
  total_volume?: number;
  confidence?: Confidence;
  markets?: LadderRow[];
  market?: { analytics?: Analytics };
  freshness?: { as_of?: string; stale_after?: string; final?: boolean };
  narrative?: string;
  // directional-touch fields
  implied_range?: ImpliedRange;
  high_series?: TouchPoint[];
  low_series?: TouchPoint[];
  unit?: string;
  near_settlement?: boolean; // expiring soon + rungs mostly pinned → amber NEAR SETTLEMENT badge
  // Increment 1: windowed volume (supplementary — never hashed). Omitted on records computed
  // before the feature; by_threshold keyed by derived ladder rung for the table's 24h column.
  liquidity?: { volume_24hr?: number | null; volume_1wk?: number | null; volume_all?: number | null; by_threshold?: Record<string, number> };
}

// deadline_cdf ("X by date1…daten"): a cumulative timing curve. Optional fields are omitted when absent (D15).
// `median`/`band` are indices into `windows`; the last window (to: null) is "after <last date> or never".
export interface DeadlineLeg {
  id: string;
  label: string;
  deadline: string; // YYYY-MM-DD
  raw_probability: number | null;
  adjusted_probability?: number; // absent = no witnessed price
  volume?: number | null;
  midpoint_source?: string | null;
  settled?: 'yes' | 'no';
  bound_only?: 'upper' | 'lower'; // R8: one-sided quote, left out of the curve
}

export interface TimingWindow { from: string | null; to: string | null; probability: number; }

export interface DeadlineCdfDerived extends Omit<Derived, 'median' | 'kind'> {
  kind: 'deadline_cdf';
  legs?: DeadlineLeg[];
  windows?: TimingWindow[];
  median?: { window_index: number } | { beyond_last: true };
  band?: { low_index: number; high_index: number };
  order_breaks?: { earlier: string; later: string; gap: number }[];
  happened?: { by: string };
  not_comparable?: { id: string; label: string; reason: string }[];
}

/** R12 per-leg movement (lib/market-history.mjs deriveLegMovement): per horizon, collecting or changes by deadline. */
export type LegMovementHorizon =
  | { status: 'collecting'; days_have: number; days_needed: number }
  | { status: 'ok'; by_deadline: Record<string, number | null> };
export interface LegMovement { d7: LegMovementHorizon; d30: LegMovementHorizon; }

export interface ResolvedLeg {
  threshold: number;
  outcome: string;
}

// Phase 3: per-threshold P(>X) change over the daily history series (deriveDeltas), and the
// top thresholds by 30d movement (deriveBiggestMoves). Each horizon is null when the series
// has no matching day — never a fabricated 0.
export interface ThresholdDelta {
  threshold: number;
  d1: number | null;
  d7: number | null;
  d30: number | null;
}

export interface Mover {
  threshold: number;
  start: number | null;
  end: number | null;
  change: number | null;
  direction: 'up' | 'down' | 'flat';
}

export interface BiggestMoves {
  kind: string | null;
  movers?: Mover[];
  period?: string;
}

export interface Snapshot {
  fetched_at?: string;
  source?: { raw_sha256?: string };
  raw_inputs?: unknown[];
  derived?: Derived;
  lifecycle?: { state?: string; resolved_outcome?: ResolvedLeg[]; as_of?: string };
}

export interface MarketRecord {
  schema_version?: string;
  methodology_version?: string;
  asset?: { id?: string; name?: string; platform?: string; market_url?: string; resolves?: string; /** gamma title, schema 2.7.0 */ title?: string };
  snapshot?: Snapshot;
}

export interface ServeBody {
  market_id?: string;
  cached?: boolean;
  age_seconds?: number;
  lifecycle_state?: string;
  record?: MarketRecord;
  error?: string;
}
