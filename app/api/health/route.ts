// app/api/health/route.ts — PUBLIC cron health (ruling R5): per job { ok, ageSec, limitSec } + universeAgeSec.
//
// No session, no bearer: exempt from the session gate by EXACT path (lib/cron-route-status.mjs). Ages only — no
// run summaries, no error text, no secrets (the pure half is lib/health.mjs). 200 when every watched job is ok,
// 503 otherwise; 503 {ok:false, reason:'not_configured'} until migration 0026 is applied. CDN-cached 30 s so a
// public caller cannot turn it into a database load. Polled by .github/workflows/health.yml.

import { readHealthInputs } from '@/lib/cron-store.mjs';
import { healthReport } from '@/lib/health.mjs';
import { safeError } from '@/lib/safe-error.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = { 'cache-control': 'public, s-maxage=30' } as const;

export async function GET(): Promise<Response> {
  let input: Parameters<typeof healthReport>[0];
  try {
    input = { kind: 'ok', ...(await readHealthInputs()) };
  } catch (e) {
    if ((e as { missing?: boolean })?.missing) {
      console.error('[health] cron_heartbeat missing (migration 0026 not applied)');
      input = { kind: 'missing' };
    } else {
      safeError(e, 'health'); // detail to the server log only
      input = { kind: 'error' };
    }
  }
  const { status, body } = healthReport(input, Date.now());
  return Response.json(body, { status, headers: HEADERS });
}
