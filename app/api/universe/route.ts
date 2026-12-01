// app/api/universe/route.ts — universe refresh cron (every 15 min): list gamma events, classify structures, store universe + fees.
//
// THIN SHELL over lib/universe-run.mjs (pure, injected deps, unit-tested). Auth mirrors /api/snapshot:
// timing-safe CRON_SECRET Bearer, FAIL CLOSED when the secret is unset. Vercel Cron attaches the
// header; set CRON_SECRET in Preview AND Production. An aborted run writes nothing (see the runner).

import { timingSafeEqual } from 'node:crypto';
import { createPoller } from '@/lib/ingest/poller.mjs';
import { runUniverseRefresh } from '@/lib/universe-run.mjs';
import { writeUniverse } from '@/lib/edges-store.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'cache-control': 'no-store' } as const;
// Soft budget, kept under maxDuration (there is no graceful-shutdown hook).
const BUDGET_MS = 280_000;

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
    const summary = await runUniverseRefresh(
      { ingest, store: { writeUniverse }, log: console.log },
      { budgetMs: BUDGET_MS },
    );
    return Response.json(summary, { status: 200, headers: NO_STORE });
  } catch (e) {
    console.error('[universe] failed', (e as Error).message);
    return Response.json({ error: `universe failed: ${(e as Error).message}` }, { status: 500, headers: NO_STORE });
  }
}
