// app/api/market/route.ts — Next.js Route Handler: serve ONE verified market.
//
// PORTED from api/market.mjs (2a). Behavior is INTENTIONALLY IDENTICAL: it injects
// the SAME deps into the SAME serveMarket() orchestration and sets the SAME
// `Cache-Control: no-store`. The verified pipeline (lib/compute → core/), the
// resolution probe, and the no-store correctness boundary are UNCHANGED — they live
// in lib/ + core/, untouched by 2c. Re-running scripts/gates/verify-phase2a.mjs against
// this deploy (12/12) is the proof the relocation changed nothing.
//
// Route handlers are server-only by nature (never client-bundled), so importing the
// service-role-backed lib/cache.mjs + lib/compute.mjs here is safe.
import { DEPS } from '@/lib/market-deps.mjs';
import { serveMarket } from '@/lib/serve-market.mjs';
import { isCronBearer } from '@/lib/cron-auth.mjs';
import { internalErrorBody } from '@/lib/safe-error.mjs';
import { createClient } from '@/lib/supabase/server';

// Node runtime (NOT edge): core/ uses readFileSync + Node APIs, and lib/cache.mjs
// uses @supabase/supabase-js with the service-role key. The "process.version not
// supported in Edge" warning is about edge bundling; pinning nodejs keeps the
// verified pipeline on Node where it belongs.
export const runtime = 'nodejs';
// Never statically optimize: every request must run (resolution probe is per-call).
export const dynamic = 'force-dynamic';

const NO_STORE_JSON = {
  'content-type': 'application/json',
  // LOAD-BEARING (decisions.md "/api/market is never HTTP-cached"): no-store so
  // every request reaches the function and runs the resolution probe. Do not relax.
  'cache-control': 'no-store',
} as const;

/** A signed-in session (validated with the auth server) or the CRON_SECRET bearer for scripts and gates. */
async function authorized(req: Request): Promise<boolean> {
  if (isCronBearer(req.headers.get('authorization'), process.env.CRON_SECRET)) return true;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  return !error && !!data?.user;
}

export async function GET(req: Request): Promise<Response> {
  if (!(await authorized(req))) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: NO_STORE_JSON });
  }
  const id = new URL(req.url).searchParams.get('id') ?? '';
  const { status, body } = await serveMarket({ id, deps: DEPS });
  // 4xx bodies carry specific, caller-safe messages; a server or upstream error answers with a ref only.
  const out = status >= 500 ? internalErrorBody(new Error((body as { error?: string }).error ?? `status ${status}`), `market ${id}`) : body;
  return new Response(JSON.stringify(out), { status, headers: NO_STORE_JSON });
}
