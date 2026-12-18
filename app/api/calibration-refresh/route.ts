// app/api/calibration-refresh/route.ts — daily calibration history refresh: newly resolved markets -> samples + ledger
// -> rebuilt bins (design §5). THIN SHELL over lib/calibration-refresh-run.mjs (pure, injected deps, unit-tested).
//
// Auth mirrors /api/scan: timing-safe CRON_SECRET Bearer, FAIL CLOSED when the secret is unset. The operator
// backfill (scripts/calibration-backfill.mjs) must have run first: with no stored bins/watermark this answers
// 503 'no_watermark'. Walks: closed events by closedTime since (watermark − 1 h), then resolved legs of open
// events. A partial run (budget) keeps what it wrote and does not advance the watermark; aborted -> 503.

import { timingSafeEqual } from 'node:crypto';
import { createPoller } from '@/lib/ingest/poller.mjs';
import { runCalibrationRefresh } from '@/lib/calibration-refresh-run.mjs';
import { internalErrorBody, redactRunSummary } from '@/lib/safe-error.mjs';
import {
  filterUnprocessed, upsertSamples, recordMarkets, readAggregates, countSamples, countMarketsWithSamples, writeBins, readLatestBinsHead,
} from '@/lib/calibration-store.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'cache-control': 'no-store' } as const;
const BUDGET_MS = 270_000; // soft budget under maxDuration (bins rebuild + write after it)
const OVERLAP_MS = 3_600_000;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // fail closed
  const got = Buffer.from(req.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) {
    return Response.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  }
  try {
    const latest = await readLatestBinsHead();
    if (!latest?.watermark) {
      const summary = { status: 'aborted', reason: 'no_watermark (run scripts/calibration-backfill.mjs --apply first)' };
      return Response.json(summary, { status: 503, headers: NO_STORE });
    }
    const closedSince = new Date(Date.parse(latest.watermark) - OVERLAP_MS).toISOString();
    const ingest = createPoller({ userAgent: 'prediction-index/1.0 (calibration)' });
    const summary = await runCalibrationRefresh(
      {
        ingest,
        store: { filterUnprocessed, upsertSamples, recordMarkets, readAggregates, countSamples, countMarketsWithSamples, writeBins },
        log: console.log,
      },
      { walks: [{ source: 'closedEvents', closedSince }, { source: 'openEvents' }], budgetMs: BUDGET_MS, watermark: latest.watermark },
    );
    console.log('[calibration-refresh]', JSON.stringify(summary));
    // partial is a normal outcome of a big day (the next run continues); only aborted is red
    if (summary.status === 'aborted') {
      return Response.json(redactRunSummary(summary, 'calibration-refresh'), { status: 503, headers: NO_STORE });
    }
    return Response.json(summary, { status: 200, headers: NO_STORE });
  } catch (e) {
    return Response.json(internalErrorBody(e, 'calibration-refresh'), { status: 500, headers: NO_STORE });
  }
}
