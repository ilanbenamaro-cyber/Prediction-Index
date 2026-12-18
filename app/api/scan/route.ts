// app/api/scan/route.ts — edge scan cron (every minute): fetch books for the stored universe, detect/validate edges, diff, store.
//
// THIN SHELL over lib/scan-run.mjs (pure, injected deps, unit-tested). Auth mirrors /api/snapshot:
// timing-safe CRON_SECRET Bearer, FAIL CLOSED when the secret is unset. Vercel Cron attaches the
// header; set CRON_SECRET in Preview AND Production. An aborted run writes nothing (see the runner)
// and answers 503 with the summary as the body; 200 only for a complete run.

import { timingSafeEqual } from 'node:crypto';
import { createPoller } from '@/lib/ingest/poller.mjs';
import { httpStatusForRun } from '@/lib/cron-route-status.mjs';
import { internalErrorBody, redactRunSummary } from '@/lib/safe-error.mjs';
import { runScan } from '@/lib/scan-run.mjs';
import { readUniverse, readCurrent, writeScan } from '@/lib/edges-store.mjs';
import { readCalCurrent, writeCalScan } from '@/lib/calibration-store.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const NO_STORE = { 'cache-control': 'no-store' } as const;
// Soft budget, kept under maxDuration (there is no graceful-shutdown hook).
const BUDGET_MS = 50_000;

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
    const ingest = createPoller();
    // CALIBRATION_SCAN=on is the kill switch for phase 2 (prod ships dark; turn off without a deploy)
    const store = process.env.CALIBRATION_SCAN === 'on'
      ? { readUniverse, readCurrent, writeScan, readCalCurrent, writeCalScan }
      : { readUniverse, readCurrent, writeScan };
    const summary = await runScan(
      { ingest, store, log: console.log },
      { budgetMs: BUDGET_MS, now: Date.now() },
    );
    // fail loud: an aborted run is 503 (body = the summary), so the cron dashboard shows red; an aborted
    // calibration step is 503 too even though edges were written (D20)
    const status = (summary as { calibration?: string }).calibration === 'aborted' ? 503 : httpStatusForRun(summary);
    return Response.json(status >= 500 ? redactRunSummary(summary, 'scan') : summary, { status, headers: NO_STORE });
  } catch (e) {
    return Response.json(internalErrorBody(e, 'scan'), { status: 500, headers: NO_STORE });
  }
}
