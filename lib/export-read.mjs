// lib/export-read.mjs — the CSV exports' reads (PR 6.3; SERVER-ONLY). No query of its own: it calls the SAME cached
// readers the pages use (test/csv-export.test.js greps for it):
//  - opportunities: readOpportunities() — the one 30 s `unstable_cache` entry the home page, /markets and the market
//    sidebars share;
//  - track record: readTrackRecordPage(p, 'all', status) — the /track-record page's 5-min cached page model, page by
//    page (50 rows each) for status 'counted' then 'not-counted'. Page 1 of 'counted' is the page's default view, so it
//    is usually warm; a cold later page costs one record read, like opening that page in the browser.
// Also the process-wide export rate limiter (per instance, see lib/rate-limit.mjs).
import 'server-only';
import { readOpportunities } from './opportunities-read.mjs';
import { readTrackRecordPage } from './record-read.mjs';
import { opportunityRows, trackRecordRows } from './export-format.mjs';
import { createRateLimiter } from './rate-limit.mjs';
import { EXPORT_RATE_LIMIT, EXPORT_RATE_WINDOW_MS } from './export-handler.mjs';
import { EDGE_SCHEMA_VERSION } from '../core/edges/validate.js';
import { SIGNAL_SCHEMA_VERSION } from '../core/calibration/validate.js';

/** One limiter for both exports: 10 exports per user per minute, per server instance. */
export const exportLimiter = createRateLimiter({ limit: EXPORT_RATE_LIMIT, windowMs: EXPORT_RATE_WINDOW_MS });

/** Hard stop on the page walk: 2,000 pages × 50 rows = 100k rows (record-format's pageParam caps at 100k pages). */
const MAX_PAGES = 2000;

/** @param {{nowMs: number, origin: string}} ctx */
export async function readOpportunitiesExport({ nowMs, origin }) {
  const data = await readOpportunities();
  return opportunityRows(data, { nowMs, origin, edgeSchemaVersion: EDGE_SCHEMA_VERSION, signalSchemaVersion: SIGNAL_SCHEMA_VERSION });
}

/** Every row of one status, page by page through the cached page model. */
async function allPages(status) {
  const out = [];
  for (let p = 1; p <= MAX_PAGES; p++) {
    const page = await readTrackRecordPage(p, 'all', status);
    out.push({ rows: page.table.rows, readAt: page.asOf ?? null });
    if (page.table.page >= page.table.pages) return out;
  }
  throw new Error(`export track-record: more than ${MAX_PAGES} pages of '${status}' rows`);
}

/** @param {{nowMs: number, origin: string}} ctx */
export async function readTrackRecordExport({ origin }) {
  const counted = await allPages('counted');
  const notCounted = await allPages('not-counted');
  return trackRecordRows([...counted, ...notCounted], { origin });
}
