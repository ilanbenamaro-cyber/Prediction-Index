// app/api/scan/route.ts — edge scan cron (every minute): fetch books for the stored universe, detect/validate edges, diff, store.
//
// THIN SHELL over lib/scan-run.mjs (pure, injected deps, unit-tested). Auth mirrors /api/snapshot:
// timing-safe CRON_SECRET Bearer, FAIL CLOSED when the secret is unset. Vercel Cron attaches the
// header; set CRON_SECRET in Preview AND Production. An aborted run writes nothing (see the runner)
// and answers 503 with the summary as the body; 200 only for a complete run.
// Lease + heartbeat: lib/cron-run.mjs withCronJob (an overlapping run answers 200 skipped_locked and writes nothing).
// Alerts (plan 6.2): a complete run ends with lib/alerts/run.mjs runScanAlerts on the scan's own results (summary field
// `alerts`; never changes the status; missing 0033 tables = alerts off, logged).

import { isCronBearer } from '@/lib/cron-auth.mjs';
import { withCronJob, CRON_LEASE_TTL_S } from '@/lib/cron-run.mjs';
import { createPoller } from '@/lib/ingest/poller.mjs';
import { httpStatusForRun } from '@/lib/cron-route-status.mjs';
import { internalErrorBody, redactRunSummary } from '@/lib/safe-error.mjs';
import { runScan } from '@/lib/scan-run.mjs';
import { readUniverse, readCurrent, writeScan } from '@/lib/edges-store.mjs';
import { readCalCurrent, writeCalScan } from '@/lib/calibration-store.mjs';
import { runScanAlerts } from '@/lib/alerts/run.mjs';
import { alertDeps } from '@/lib/alerts/wire.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const NO_STORE = { 'cache-control': 'no-store' } as const;
// Soft budget, kept under maxDuration (there is no graceful-shutdown hook).
const BUDGET_MS = 50_000;

function authorized(req: Request): boolean {
  return isCronBearer(req.headers.get('authorization'), process.env.CRON_SECRET);
}

export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) {
    return Response.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  }
  const { status, body } = await withCronJob('scan', CRON_LEASE_TTL_S.scan, async () => {
    try {
      const ingest = createPoller();
      // CALIBRATION_SCAN=on is the kill switch for phase 2 (prod ships dark; turn off without a deploy)
      const store = process.env.CALIBRATION_SCAN === 'on'
        ? { readUniverse, readCurrent, writeScan, readCalCurrent, writeCalScan }
        : { readUniverse, readCurrent, writeScan };
      const summary = await runScan(
        { ingest, store, log: console.log, alerts: (ctx: Parameters<typeof runScanAlerts>[1]) => runScanAlerts(alertDeps(), ctx) },
        { budgetMs: BUDGET_MS, now: Date.now() },
      );
      // fail loud: an aborted run is 503 (body = the summary), so the cron dashboard shows red; an aborted
      // calibration step is 503 too even though edges were written (D20)
      const status = (summary as { calibration?: string }).calibration === 'aborted' ? 503 : httpStatusForRun(summary);
      return { status, body: status >= 500 ? redactRunSummary(summary, 'scan') : summary, summary };
    } catch (e) {
      return { status: 500, body: internalErrorBody(e, 'scan') };
    }
  });
  return Response.json(body, { status, headers: NO_STORE });
}
