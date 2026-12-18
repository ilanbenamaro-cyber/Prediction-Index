// app/api/universe/route.ts — universe refresh cron (every 15 min): list gamma events, classify structures, store universe + fees
// (split layout, migration 0030: the chunk write is skipped when the structures are unchanged; see lib/edges-store.mjs).
//
// THIN SHELL over lib/universe-run.mjs (pure, injected deps, unit-tested). Auth mirrors /api/snapshot:
// timing-safe CRON_SECRET Bearer, FAIL CLOSED when the secret is unset. Vercel Cron attaches the
// header; set CRON_SECRET in Preview AND Production. An aborted run writes nothing (see the runner)
// and answers 503 with the summary as the body; 200 only for a complete run.
// Lease + heartbeat: lib/cron-run.mjs withCronJob (an overlapping run answers 200 skipped_locked and writes nothing).

import { isCronBearer } from '@/lib/cron-auth.mjs';
import { withCronJob, CRON_LEASE_TTL_S } from '@/lib/cron-run.mjs';
import { createPoller } from '@/lib/ingest/poller.mjs';
import { httpStatusForRun } from '@/lib/cron-route-status.mjs';
import { internalErrorBody, redactRunSummary } from '@/lib/safe-error.mjs';
import { runUniverseRefresh } from '@/lib/universe-run.mjs';
import { writeUniverseSplit } from '@/lib/edges-store.mjs';
import { readLatestBins } from '@/lib/calibration-store.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'cache-control': 'no-store' } as const;
// Soft budget, kept under maxDuration (there is no graceful-shutdown hook).
const BUDGET_MS = 280_000;

function authorized(req: Request): boolean {
  return isCronBearer(req.headers.get('authorization'), process.env.CRON_SECRET);
}

export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) {
    return Response.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  }
  const { status, body } = await withCronJob('universe', CRON_LEASE_TTL_S.universe, async () => {
    try {
      const ingest = createPoller();
      // CALIBRATION_SCAN=on is the kill switch for phase 2 (prod ships dark; turn off without a deploy)
      const store = process.env.CALIBRATION_SCAN === 'on' ? { writeUniverseSplit, readLatestBins } : { writeUniverseSplit };
      const summary = await runUniverseRefresh(
        { ingest, store, log: console.log },
        { budgetMs: BUDGET_MS },
      );
      // fail loud: an aborted run is 503 (body = the summary), so the cron dashboard shows red
      const status = httpStatusForRun(summary);
      return { status, body: status >= 500 ? redactRunSummary(summary, 'universe') : summary, summary };
    } catch (e) {
      return { status: 500, body: internalErrorBody(e, 'universe') };
    }
  });
  return Response.json(body, { status, headers: NO_STORE });
}
