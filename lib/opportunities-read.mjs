// lib/opportunities-read.mjs — the Opportunities page's reader (SERVER-ONLY, service role; tables are deny-all RLS).
// Reads current edges + calibration signals, the last 24 h of `opened` events (stability), and the latest bins
// summary. Every read is paged with a stable order (PostgREST 1,000-row cap). A missing calibration table (migration
// not applied) degrades to "no statistical signals", never a crash; any other error throws (the page shows it).
import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { readAllPages } from './screener-format.mjs';
import { binsSummary } from './opportunities-format.mjs';
import { readEdge } from './edge-read.mjs';

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('opportunities-read: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

const DAY_MS = 86_400_000;
// Only a genuinely missing TABLE degrades to empty; a missing column or any other error must fail loudly.
const isMissingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205'
  || /relation "[^"]+" does not exist|Could not find the table/i.test(e.message ?? ''));

async function pagedOrEmpty(build) {
  try {
    return await readAllPages(build);
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

async function openedCounts(table, idCol, sinceIso) {
  const rows = await pagedOrEmpty((from, to) => db().from(table).select(`seq, ${idCol}`)
    .eq('kind', 'opened').gte('at', sinceIso).order('seq').range(from, to));
  const m = new Map();
  for (const r of rows) m.set(r[idCol], (m.get(r[idCol]) ?? 0) + 1);
  return m;
}

/** Server-only. Throws on a real DB error. */
export async function readOpportunities(nowMs = Date.now()) {
  const since = new Date(nowMs - DAY_MS).toISOString();
  const [edgeRows, calRows, openedEdges, openedCal, bins, lastEventAt] = await Promise.all([
    readAllPages((from, to) => db().from('edges_current').select('id, edge, first_seen_at, updated_at').order('id').range(from, to)),
    pagedOrEmpty((from, to) => db().from('calibration_current').select('id, signal, first_seen_at, updated_at').order('id').range(from, to)),
    openedCounts('edge_events', 'edge_id', since),
    openedCounts('calibration_events', 'signal_id', since),
    readBinsSummary(),
    readLastEventAt(),
  ]);
  return { edgeRows, calRows, openedEdges, openedCal, bins, lastEventAt };
}

/** Newest logged edge change (context for the scan status when no edge is open). */
async function readLastEventAt() {
  const { data, error } = await db().from('edge_events').select('at').order('seq', { ascending: false }).limit(1);
  if (error) throw new Error(`opportunities-read last event: ${error.message}`);
  return data?.[0]?.at ?? null;
}

async function readBinsSummary() {
  const { data, error } = await db().from('calibration_bins').select('version, market_count, bins').order('built_at', { ascending: false }).limit(1);
  if (error) {
    if (isMissingTable(error)) return null;
    throw new Error(`opportunities-read bins: ${error.message}`);
  }
  const r = data?.[0];
  return r ? { version: r.version, marketCount: r.market_count, ...binsSummary(r.bins) } : null;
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
      db().from('calibration_current').select('id, signal, first_seen_at, updated_at').eq('id', id).maybeSingle(),
      db().from('calibration_events').select('seq, kind, at, signal').eq('signal_id', id).order('seq', { ascending: false }).limit(200),
    ]);
    if (cur.error && !isMissingTable(cur.error)) throw new Error(`opportunities-read drawer: ${cur.error.message}`);
    if (ev.error && !isMissingTable(ev.error)) throw new Error(`opportunities-read drawer: ${ev.error.message}`);
    const events = (ev.data ?? []).map((e) => ({ seq: e.seq, kind: e.kind, at: e.at, edge: e.signal }));
    if (!cur.data && events.length === 0) return null;
    return { kind: 'statistical', signal: cur.data?.signal ?? events[0].edge, current: !!cur.data, firstSeenAt: cur.data?.first_seen_at ?? null, events };
  }
  return null;
}
