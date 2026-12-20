// lib/opportunities-read.mjs — the Opportunities page's reader (SERVER-ONLY, service role; tables are deny-all RLS).
// The list read itself is lib/opportunities-list-read.mjs (edges_list / calibration_list without booksUsed, the 24 h
// `opened` counts on 0023's partial indexes, the bins summary; loud fallback to the *_current tables while 0023 is not
// applied). This module adds the service-role client and Next's data cache: ONE cached entry (key OPPS_CACHE_KEY,
// 30 s; the scan writes once a minute) that the home page, the /markets landing and every market page's sidebar
// filter in JS, so there is no second query path. Errors are not cached (they throw; the page shows ErrorState).
// The drawer read (readDrawer) stays uncached: it needs booksUsed for one item only.
import 'server-only';
import { unstable_cache } from 'next/cache';
import { serviceClient } from './db/service.mjs';
import { readEdge } from './edge-read.mjs';
import { HISTORY_LIMIT, capEvents } from './edge-format.mjs';
import { readCurrentRow } from './signal-log-store.mjs';
import { readOpportunitiesData, hydrateOpportunities, checkCacheEntrySize, isMissingTable, readEdgeSpells } from './opportunities-list-read.mjs';

export const OPPS_CACHE_KEY = 'opps-v1';
export const OPPS_REVALIDATE_S = 30;
export const OPPS_TAG = 'opportunities';

const db = () => serviceClient('opportunities-read'); // the one service-role client (lib/db/service.mjs)

const cachedList = unstable_cache(
  async () => {
    const d = await readOpportunitiesData(db());
    checkCacheEntrySize(d);
    return d;
  },
  [OPPS_CACHE_KEY],
  { revalidate: OPPS_REVALIDATE_S, tags: [OPPS_TAG] },
);

/** Server-only. The (cached, up to 30 s old) list data with Maps for the opened counts. Throws on a real DB error. */
export async function readOpportunities() {
  return hydrateOpportunities(await cachedList());
}

/** Server-only. Card sparkline points for the guaranteed cards' edge ids (cached 30 s per id set, like the list). */
export async function readCardSpells(ids) {
  const key = [...new Set(ids ?? [])].sort();
  if (key.length === 0) return {};
  return unstable_cache(() => readEdgeSpells(db(), key), ['opps-spells-v1', ...key], { revalidate: OPPS_REVALIDATE_S, tags: [OPPS_TAG] })();
}

/** Drawer data for one key ("e:<id>" edge with its event log, or "c:<id>" calibration signal with its log). */
export async function readDrawer(key) {
  const [kind, id] = String(key).split(':');
  if (!/^[0-9a-f]{16}$/.test(id ?? '')) return null;
  if (kind === 'e') {
    const r = await readEdge(id);
    return r ? { kind: 'guaranteed', ...r } : null;
  }
  if (kind === 'c') {
    const [cur, ev] = await Promise.all([
      readCurrentRow(db(), 'calibration_current', 'id, signal, first_seen_at, updated_at', id),
      db().from('calibration_events').select('seq, kind, at, signal').eq('signal_id', id).order('seq', { ascending: false }).limit(HISTORY_LIMIT + 1),
    ]);
    if (cur.error && !isMissingTable(cur.error)) throw new Error(`opportunities-read drawer: ${cur.error.message}`);
    if (ev.error && !isMissingTable(ev.error)) throw new Error(`opportunities-read drawer: ${ev.error.message}`);
    const capped = capEvents(ev.data);
    const events = capped.events.map((e) => ({ seq: e.seq, kind: e.kind, at: e.at, edge: e.signal }));
    if (!cur.data && events.length === 0) return null;
    return {
      kind: 'statistical', signal: cur.data?.signal ?? events[0].edge, current: !!cur.data, firstSeenAt: cur.data?.first_seen_at ?? null,
      events, olderOmitted: capped.olderOmitted, absentScans: Number(cur.data?.absent_scans ?? 0) || 0, gaps: Number(cur.data?.gaps ?? 0) || 0,
    };
  }
  return null;
}
