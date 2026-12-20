import 'server-only';
// lib/detail-deps.ts — the REAL dependencies of lib/detail-data.mjs (PR 3.6): the probed serve with the shared
// DEPS (/api/market's), the lean history read, the after() backfill trigger, the deadline edge lookup and the
// viewer's RLS-scoped watchlist read (cookie-bound user client, never the service role).
// The serve is wrapped in React cache() (PR 5.8): the market page's generateMetadata reads the record for the tab title
// and DetailData renders it, and within one request that is ONE serve (no second probe, compute or DB read).
import { cache } from 'react';
import { after } from 'next/server';
import { serveMarket } from '@/lib/serve-market.mjs';
import { DEPS } from '@/lib/market-deps.mjs';
import { readHistoryLean, readBackfillStatus, needsBackfill } from '@/lib/history-store.mjs';
import { triggerBackfill } from '@/lib/trigger-backfill.mjs';
import { readDeadlineEdgesForEvent } from '@/lib/edge-read.mjs';
import { createClient } from '@/lib/supabase/server';
import { listVisible } from '@/lib/watchlist.mjs';
import type { DetailDeps, VisibleRow } from '@/lib/detail-data.mjs';
import type { ServeBody } from '@/components/zones/market-record';

const serveOnce = cache(async (id: string) => (await serveMarket({ id, deps: DEPS })) as { status: number; body: ServeBody });

export const DETAIL_DEPS: DetailDeps = {
  serve: serveOnce,
  readHistoryLean: async (id, days, kind) => (await readHistoryLean(id, days, kind)) as unknown[],
  readBackfillStatus: async (id) => (await readBackfillStatus(id)) as string | null,
  needsBackfill: (status) => needsBackfill(status) as boolean,
  // runs in after() → its own function budget; the first render already shows "Backfilling history…"
  scheduleBackfill: (id) => after(() => triggerBackfill(id)),
  readDeadlineEdgesForEvent: async (id) => (await readDeadlineEdgesForEvent(id)) as { id: string; legIds: string[] }[],
  readWatch: async () => {
    const supabase = await createClient();
    const [orgsRes, visible] = await Promise.all([supabase.from('organizations').select('id, name'), listVisible(supabase)]);
    const orgs = (orgsRes.data ?? []).map((o) => ({ id: o.id as string, name: (o.name as string) ?? 'Org' }));
    return { orgs, visible: (visible ?? []) as VisibleRow[] };
  },
};
