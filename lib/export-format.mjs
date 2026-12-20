// lib/export-format.mjs — the CSV exports' columns and rows (PR 6.3; pure, no I/O, no clock).
//
// Inputs are exactly what the pages render from: the Opportunities list entry (lib/opportunities-read.mjs, through the
// same edgeItem / calItem the home page uses, so tradable / stale / missing / dust mean the same thing) and the
// /track-record page model rows (lib/record-read.mjs). No query of its own.
//
// Rules:
//  - guaranteed and statistical rows are never mixed in one money column: guaranteed money is `net_usd` (locked-in net
//    after fees), statistical money is `ev_usd` (an expected value); each is empty on the other kind's rows. Rows are
//    grouped by kind (guaranteed first) and carry a `kind` column;
//  - NO total, subtotal or summary row, ever (D31, O4): every data row is one edge, signal or score;
//  - every row carries its hashes and versions: opportunities `id` (edges: sha256(family|event|legs) prefix; signals:
//    sha256(calibration|market|side) prefix), `bins_version` (statistical: the bins + knobs hash, which pins the
//    calibration methodology knobs) and `schema_version` (the edge / signal contract semver, D22, of the code serving
//    the export, which is the code the scan writes with); track record `resolution_sha256`, `books_sha256` (the scored
//    quote's books hash) and `bins_version`;
//  - as-of: `computed_at` (when the scan priced the row) and `read_at` (when the cached data was read).
// The list projection (migration 0027) leaves out booksSha256 on purpose, so the opportunities CSV links each row to
// its page (`verify_url`), where the books hash and the re-check live.
import { edgeItem, calItem } from './opportunities-format.mjs';

/** Opportunities CSV columns, in order. */
export const OPPS_COLUMNS = Object.freeze([
  'kind',
  'id',
  'title',
  'trade',
  'family',
  'tradable',
  'stale',
  'missing_at_last_scan',
  'dust',
  'reason',
  'resolution_flag',
  'net_usd',
  'net_per_share',
  'ev_usd',
  'ev_per_share',
  'shares',
  'per_share_cost',
  'size_usd',
  'annualized',
  'days_to_resolution',
  'ask',
  'bin_rate',
  'bin_lo',
  'bin_hi',
  'bin_n',
  'bin_key',
  'bins_version',
  'schema_version',
  'first_seen_at',
  'computed_at',
  'read_at',
  'polymarket_url',
  'verify_url',
]);

/** Track-record CSV columns, in order. */
export const RECORD_COLUMNS = Object.freeze([
  'kind',
  'counted',
  'status',
  'reason',
  'signal_id',
  'label',
  'family',
  'resolution_flag',
  'resolved_at',
  'scored_at',
  'shares',
  'cost_usd',
  'fees_usd',
  'paid_usd',
  'pnl_usd',
  'return',
  'promised_met',
  'won',
  'resolution_sha256',
  'books_sha256',
  'bins_version',
  'read_at',
  'verify_url',
]);

const n = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
/** sizeUsd is computed (shares × perShareCost): rounded to 6 dp like the stored money fields. */
const r6 = (v) => {
  const x = n(v);
  return x == null ? null : Math.round(x * 1e6) / 1e6;
};
const abs = (origin, path) => (path ? `${origin}${path}` : null);

const byTradableThen = (val) => (a, b) =>
  Number(b.it.tradable) - Number(a.it.tradable) || (val(b) ?? -Infinity) - (val(a) ?? -Infinity) || (a.it.key < b.it.key ? -1 : a.it.key > b.it.key ? 1 : 0);

/**
 * The opportunities rows (cell arrays in OPPS_COLUMNS order): every current guaranteed edge, then every current
 * statistical signal, each kind sorted tradable first, then by its own money column. Nothing is filtered out (dust,
 * small and untradable rows are listed with their flags) and nothing is summed.
 * @param {{edgeRows?: any[], calRows?: any[], openedEdges?: Map<string, number>, openedCal?: Map<string, number>, asOf?: string}} data
 *   the hydrated cached entry (readOpportunities)
 * @param {{nowMs: number, origin: string, edgeSchemaVersion: string, signalSchemaVersion: string}} meta
 * @returns {unknown[][]}
 */
export function opportunityRows(data, { nowMs, origin, edgeSchemaVersion, signalSchemaVersion }) {
  const readAt = data?.asOf ?? null;
  const g = (data?.edgeRows ?? [])
    .filter((r) => r?.edge?.id)
    .map((row) => ({ row, it: edgeItem(row, { opened24h: data.openedEdges, nowMs }) }))
    .sort(byTradableThen((x) => n(x.it.valueUsd)));
  const s = (data?.calRows ?? [])
    .filter((r) => r?.signal?.id)
    .map((row) => ({ row, it: calItem(row, { opened24h: data.openedCal, nowMs }) }))
    .sort(byTradableThen((x) => n(x.it.valueUsd)));
  const common = (it) => ({
    tradable: it.tradable,
    stale: it.stale,
    missing: it.missing,
    dust: it.dust,
    reason: it.reason ?? null,
    resolution: it.resolution ?? null,
    firstSeenAt: it.firstSeenAt ?? null,
    computedAt: it.computedAt ?? null,
  });
  const out = [];
  for (const { row, it } of g) {
    const c = common(it);
    out.push([
      'guaranteed',
      it.id,
      it.title ?? null,
      it.trade ?? null,
      it.family ?? null,
      c.tradable,
      c.stale,
      c.missing,
      c.dust,
      c.reason,
      c.resolution,
      n(it.valueUsd),
      n(it.perShare),
      null,
      null,
      n(row.edge.shares),
      n(it.perShareCost),
      r6(it.sizeUsd),
      n(it.annualized),
      n(it.days),
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      edgeSchemaVersion,
      c.firstSeenAt,
      c.computedAt,
      readAt,
      it.url ?? null,
      abs(origin, it.href),
    ]);
  }
  for (const { row, it } of s) {
    const c = common(it);
    out.push([
      'statistical',
      it.id,
      it.title ?? null,
      it.trade ?? null,
      it.family ?? null,
      c.tradable,
      c.stale,
      c.missing,
      c.dust,
      c.reason,
      c.resolution,
      null,
      null,
      n(it.valueUsd),
      n(it.perShare),
      n(row.signal.shares),
      n(it.perShareCost),
      r6(it.sizeUsd),
      null,
      n(it.days),
      n(row.signal.ask),
      n(it.bin?.rate),
      n(it.bin?.lo),
      n(it.bin?.hi),
      n(it.bin?.n),
      it.bin?.key ?? null,
      it.bin?.version ?? null,
      signalSchemaVersion,
      c.firstSeenAt,
      c.computedAt,
      readAt,
      it.url ?? null,
      abs(origin, it.href),
    ]);
  }
  return out;
}

const KIND_LABEL = { edge: 'guaranteed', calibration: 'statistical' };

/**
 * The track-record rows (cell arrays in RECORD_COLUMNS order) from the page model's rows: counted rows first, then the
 * "not counted" (anchor) rows; inside each, guaranteed then statistical, newest first as the page holds them. A row
 * key seen twice (two cached pages read at different times) is written once.
 * @param {{rows: any[], readAt: string|null}[]} pages counted pages then not-counted pages, in page order
 * @param {{origin: string}} meta
 * @returns {unknown[][]}
 */
export function trackRecordRows(pages, { origin }) {
  const seen = new Set();
  /** @type {{r: any, readAt: string|null}[]} */
  const all = [];
  for (const p of pages ?? []) {
    for (const r of p?.rows ?? []) {
      if (!r?.key || seen.has(r.key)) continue;
      seen.add(r.key);
      all.push({ r, readAt: p.readAt ?? null });
    }
  }
  const rank = ({ r }) => (r.basis === 'anchor' ? 2 : 0) + (r.kind === 'calibration' ? 1 : 0);
  // stable sort keeps the page order (newest first) inside each group
  all.sort((a, b) => rank(a) - rank(b));
  return all.map(({ r, readAt }) => [
    KIND_LABEL[r.kind] ?? r.kind,
    r.basis === 'qualified',
    r.status,
    r.reason ?? null,
    r.signalId,
    r.label ?? null,
    r.family ?? null,
    r.resolution ?? null,
    r.resolvedAt ?? null,
    r.scoredAt ?? null,
    n(r.shares),
    n(r.cost),
    n(r.fees),
    n(r.paid),
    n(r.pnl),
    n(r.ret),
    r.promisedMet ?? null,
    r.won ?? null,
    r.sha ?? null,
    r.booksSha256 ?? null,
    r.binsVersion ?? null,
    readAt,
    abs(origin, r.href),
  ]);
}
