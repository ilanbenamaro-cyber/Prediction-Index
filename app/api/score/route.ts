// app/api/score/route.ts — signal record cron (hourly): score every published edge/calibration signal whose markets
// have resolved (settled-first: events are read only for signals whose legs gamma says settled, perf 2.8), insert-once into signal_scores, plus each new score's display row (signal_score_display, migration 0024)
// and a back-fill of up to 300 older scores without one (lib/record-display-store.mjs).
//
// THIN SHELL over lib/score-run.mjs (pure, injected deps, unit-tested). Auth mirrors /api/scan:
// timing-safe CRON_SECRET Bearer, FAIL CLOSED when the env var is unset. 503 (body = summary) for an aborted run
// (gamma/DB error, or over budget with no slice done) OR a complete run with errors > 0 (valid rows still written);
// 200 only for a complete, error-free run (a capped run with remaining > 0 is complete).
// Lease + heartbeat: lib/cron-run.mjs withCronJob (an overlapping run answers 200 skipped_locked and writes nothing).
// Alerts (plan 6.2): the rows this run inserted (deps.onScored) feed lib/alerts/run.mjs runScoreAlerts after the run
// (summary field `alerts`; never changes the status; missing 0033 tables = alerts off, logged).

import { isCronBearer } from '@/lib/cron-auth.mjs';
import { withCronJob, CRON_LEASE_TTL_S } from '@/lib/cron-run.mjs';
import { createPoller } from '@/lib/ingest/poller.mjs';
import { httpStatusForScore } from '@/lib/cron-route-status.mjs';
import { internalErrorBody, redactRunSummary } from '@/lib/safe-error.mjs';
import { runScore } from '@/lib/score-run.mjs';
import { readUnscoredLegs, readSignalLogsFor, readLiveScores, insertScores } from '@/lib/record-store.mjs';
import { insertDisplays, backfillDisplays } from '@/lib/record-display-store.mjs';
import { runScoreAlerts } from '@/lib/alerts/run.mjs';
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
  const { status, body } = await withCronJob('score', CRON_LEASE_TTL_S.score, async () => {
    try {
      const scored: Parameters<typeof runScoreAlerts>[1]['scores'] = [];
      const summary = await runScore(
        {
          ingest: createPoller(),
          store: { readUnscoredLegs, readSignalLogsFor, readLiveScores, insertScores, insertDisplays, backfillDisplays },
          log: console.log,
          onScored: (rows: typeof scored) => scored.push(...rows),
        },
        { budgetMs: BUDGET_MS, now: Date.now() },
      );
      (summary as Record<string, unknown>).alerts = await runScoreAlerts(alertDeps(), { scores: scored, nowMs: Date.now() });
      const status = httpStatusForScore(summary);
      return { status, body: status >= 500 ? redactRunSummary(summary, 'score') : summary, summary };
    } catch (e) {
      return { status: 500, body: internalErrorBody(e, 'score') };
    }
  });
  return Response.json(body, { status, headers: NO_STORE });
}
