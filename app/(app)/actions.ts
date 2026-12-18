'use server';
// app/(app)/actions.ts — Zone 3 mutations: the compute-then-add flow + remove.
//
// Server actions run server-side with the right identity for each step: the COMPUTE
// uses the service-role DEPS (writeRecord — never exposed to the client); the ADD/REMOVE
// use the cookie-bound user client so RLS is the guard (lib/watchlist surfaces the DB's
// decision as typed errors). After a watchlist mutation, revalidatePath('/watchlist') re-renders
// only the /watchlist route — where the rail (a Server Component in the page since D31) lives —
// so the new or removed market appears without a full reload, and no other route's render is
// invalidated for a rail change (FE P2-12). The detail-page Add control updates its own state.
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serveMarket, MARKET_ID_RE } from '@/lib/serve-market.mjs';
import { DEPS } from '@/lib/market-deps.mjs';
import { readCache, writeRecord } from '@/lib/cache.mjs';
import { computeMarketRecord } from '@/lib/compute.mjs';
import { addPersonal, addOrg, removePersonal, removeOrg, MarketNotInCatalogError, NotAuthenticatedError, NotPermittedError } from '@/lib/watchlist.mjs';
import { readBackfillStatus, needsBackfill } from '@/lib/market-history.mjs';
import { triggerBackfill } from '@/lib/trigger-backfill.mjs';
import { safeError } from '@/lib/safe-error.mjs';

export interface ActionResult {
  ok: boolean;
  slug?: string;
  error?: string;
}

// The client shows `error` as-is, so it never carries raw DB / upstream text: our own typed refusals keep their copy,
// anything else is logged server-side by safeError and answered with the fallback plus a ref.
function actionError(e: unknown, fallback: string, context: string): string {
  if (e instanceof NotAuthenticatedError) return 'not signed in: sign in again, then retry';
  if (e instanceof NotPermittedError) return 'not permitted: you can only change lists you own or belong to';
  // compute refusals with a 4xx code (unsupported / not a usable market) are written for the user (lib/compute.mjs)
  const code = (e as { code?: unknown })?.code;
  if (e instanceof Error && Number.isInteger(code) && (code as number) >= 400 && (code as number) < 500) return e.message;
  return `${fallback} (ref ${safeError(e, context).ref})`;
}

/**
 * Compute-then-add. The ordering is load-bearing: serveMarket() runs the verified
 * pipeline which, on a miss/recompute, populates `markets` (+ `market_snapshots`) via
 * writeRecord — so the watchlist FK is satisfied when the add runs. orgId null = personal.
 */
export async function addMarket(slug: string, orgId: string | null): Promise<ActionResult> {
  const id = (slug ?? '').trim();
  if (!id) return { ok: false, error: 'no market selected' };

  // 0. verify the caller (live getUser() token check, fail-closed) BEFORE any compute — same as refreshMarket.
  const supabase = await createClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData?.user) return { ok: false, error: 'not authenticated' };

  // 1. compute (catalog side-effect). Non-200 = not a usable ladder / upstream / etc.
  const { status, body } = (await serveMarket({ id, deps: DEPS })) as { status: number; body: { error?: string } };
  if (status !== 200) {
    if (status >= 500) {
      const { ref } = safeError(new Error(body?.error ?? `status ${status}`), `addMarket ${id}`);
      return { ok: false, error: `could not compute this market right now (ref ${ref})` };
    }
    const why = status === 404 ? 'not a supported threshold-ladder market' : (body?.error ?? `compute failed (${status})`);
    return { ok: false, error: why };
  }

  // 2. add as the signed-in user (RLS enforces). Idempotent.
  try {
    if (orgId) await addOrg(supabase, orgId, id);
    else await addPersonal(supabase, id);
  } catch (e) {
    // With compute sequenced first this should NOT fire — if it does, it's a real
    // inconsistency, not the happy path. Surface it; never swallow.
    if (e instanceof MarketNotInCatalogError) {
      return { ok: false, error: 'computed, but the catalog row is missing — please retry' };
    }
    return { ok: false, error: actionError(e, 'could not add to watchlist', `addMarket ${id}`) };
  }

  revalidatePath('/watchlist'); // the rail lives on /watchlist only (FE P2-12)

  // 3. Backfill market_history from CLOB price history — fire-and-forget AFTER the response
  // flushes (the user already sees the market). The dedicated /api/backfill route ACKs 202 and
  // owns the (minutes-long) rebuild in its own budget, so this trigger returns fast.
  //
  // UPGRADE PATH (browse → Add): since the browse-history change, viewing a market already
  // triggers its backfill, so a browsed-then-added market is usually already 'done'/'pending' by
  // the time it's added. Gate on needsBackfill so we DON'T re-fetch (and don't duplicate rows) in
  // that case — the browse data is reused as-is. A FRESH market never viewed (status null) still
  // triggers here, so "add a fresh market" is unchanged; a 'failed' status re-fires (self-heal).
  const bfStatus = await readBackfillStatus(id).catch(() => null);
  if (needsBackfill(bfStatus)) {
    after(() => triggerBackfill(id));
  }
  return { ok: true, slug: id };
}

/** Remove a market from the rail. orgId null = personal; otherwise the org's shared list. */
export async function removeMarket(marketId: string, orgId: string | null): Promise<ActionResult> {
  const id = (marketId ?? '').trim();
  if (!id) return { ok: false, error: 'no market specified' };

  const supabase = await createClient();
  try {
    if (orgId) await removeOrg(supabase, orgId, id);
    else await removePersonal(supabase, id);
  } catch (e) {
    return { ok: false, error: actionError(e, 'could not remove from watchlist', `removeMarket ${id}`) };
  }

  revalidatePath('/watchlist');
  return { ok: true, slug: id };
}

/**
 * Force a FRESH compute for one market, bypassing the cache TTL. computeMarketRecord
 * always re-fetches (it doesn't consult the TTL — that's serveMarket's job), so calling
 * it directly + writeRecord stores a new snapshot with as-of = now. revalidatePath('/',
 * 'page') re-renders ONLY the detail page segment — NOT the layout — so the rail is not
 * re-fetched (per the scope-the-revalidation constraint).
 *
 * Verifies the caller the same way lib/watchlist.mjs's currentUid does (a live
 * getUser() token check, fail-closed) BEFORE any work — this action has no RLS to fall
 * back on (it calls computeMarketRecord/writeRecord directly, not through addPersonal/
 * addOrg), so the auth check has to live here.
 */
export async function refreshMarket(slug: string): Promise<ActionResult> {
  const id = (slug ?? '').trim();
  if (!id) return { ok: false, error: 'no market selected' };
  if (!MARKET_ID_RE.test(id)) return { ok: false, error: 'invalid market id' };

  const supabase = await createClient();
  const { data, error: authError } = await supabase.auth.getUser();
  if (authError || !data?.user) return { ok: false, error: 'not authenticated' };

  try {
    const { snapshot } = await readCache(id); // prior, for the RESOLVED transition path
    // SERVE_FINAL shield (review P1, fix/resolved-transition-settled-truth): a stored-RESOLVED
    // market's record is final — serveMarket never recomputes it (SERVE_FINAL returns before any
    // compute), and this direct path must match. Before the silent-no-op fix, a refresh on a
    // resolved market recomputed and then silently dropped the write (the bug accidentally
    // shielding the grandfathered SpaceX anchor); with writes now landing, an unguarded refresh
    // would INSERT a new settled record and shadow the frozen one. Refuse BEFORE any compute.
    if (snapshot?.lifecycle_state === 'RESOLVED') {
      return { ok: false, error: 'market is resolved — the final record is frozen' };
    }
    const prior = snapshot?.record ?? null;
    const { record, lifecycle, config, writeReplace } = await computeMarketRecord({ id, prior });
    // Thread writeReplace (review P2): a CLOSED_PENDING-with-prior refresh keeps the prior's
    // fetched_at — without declaring replace, writeRecord's loud no-op check would false-throw.
    await writeRecord(id, record, lifecycle, config, { replace: writeReplace });
  } catch (e) {
    return { ok: false, error: actionError(e, 'could not refresh market', `refreshMarket ${id}`) };
  }
  revalidatePath('/', 'page'); // detail only — rail (layout) untouched
  return { ok: true, slug: id };
}
