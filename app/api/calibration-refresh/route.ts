// app/api/calibration-refresh/route.ts — daily calibration history refresh: newly resolved markets -> samples + ledger
// -> rebuilt bins (design §5). THIN SHELL over lib/calibration-refresh-run.mjs (pure, injected deps, unit-tested).
//
// Auth mirrors /api/scan: timing-safe CRON_SECRET Bearer, FAIL CLOSED when the secret is unset. The operator
// backfill (scripts/ops/calibration-backfill.mjs) must have run first: with no stored bins/watermark this answers
// 503 'no_watermark'. Walks: closed events by closedTime since (watermark − 1 h), then resolved legs of open
// events. A partial run (budget) keeps what it wrote and does not advance the watermark; aborted -> 503.
// Lease + heartbeat: lib/cron-run.mjs withCronJob (an overlapping run answers 200 skipped_locked and writes nothing).

import { isCronBearer } from '@/lib/cron-auth.mjs';
import { withCronJob, CRON_LEASE_TTL_S } from '@/lib/cron-run.mjs';
import { createPoller } from '@/lib/ingest/poller.mjs';
import { runCalibrationRefresh } from '@/lib/calibration-refresh-run.mjs';
import { internalErrorBody, redactRunSummary } from '@/lib/safe-error.mjs';
import {
  filterUnprocessed, upsertSamples, recordMarkets, readAggregates, readCalibrationCounts, writeBins, readLatestBinsHead,
  readAggregatesV2, readLatestBins, writeBinFlips,
} from '@/lib/calibration-store.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'cache-control': 'no-store' } as const;
const BUDGET_MS = 270_000; // soft budget under maxDuration (bins rebuild + write after it)
const OVERLAP_MS = 3_600_000;

function authorized(req: Request): boolean {
  return isCronBearer(req.headers.get('authorization'), process.env.CRON_SECRET);
}

export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) {
    return Response.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  }
  const { status, body } = await withCronJob('calibration-refresh', CRON_LEASE_TTL_S['calibration-refresh'], async () => {
    try {
      const latest = await readLatestBinsHead();
      if (!latest?.watermark) {
        const summary = { status: 'aborted', reason: 'no_watermark (run scripts/ops/calibration-backfill.mjs --apply first)' };
        return { status: 503, body: summary, summary };
      }
      const closedSince = new Date(Date.parse(latest.watermark) - OVERLAP_MS).toISOString();
      const ingest = createPoller({ userAgent: 'prediction-index/1.0 (calibration)' });
      const summary = await runCalibrationRefresh(
        {
          ingest,
          store: {
            filterUnprocessed, upsertSamples, recordMarkets, readAggregates, readCounts: () => readCalibrationCounts(), writeBins,
            readAggregatesV2: (bands: number[]) => readAggregatesV2(bands), readLatestBins: () => readLatestBins(),
            writeBinFlips: (flips: Parameters<typeof writeBinFlips>[0], meta: Parameters<typeof writeBinFlips>[1]) => writeBinFlips(flips, meta),
          },
          log: console.log,
        },
        { walks: [{ source: 'closedEvents', closedSince }, { source: 'openEvents' }], budgetMs: BUDGET_MS, watermark: latest.watermark },
      );
      console.log('[calibration-refresh]', JSON.stringify(summary));
      // partial is a normal outcome of a big day (the next run continues); only aborted is red
      if (summary.status === 'aborted') {
        return { status: 503, body: redactRunSummary(summary, 'calibration-refresh'), summary };
      }
      return { status: 200, body: summary, summary };
    } catch (e) {
      return { status: 500, body: internalErrorBody(e, 'calibration-refresh') };
    }
  });
  return Response.json(body, { status, headers: NO_STORE });
}
