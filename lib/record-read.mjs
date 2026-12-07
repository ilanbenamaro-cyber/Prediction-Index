// lib/record-read.mjs — the /track-record page's reader (SERVER-ONLY, service role; tables are deny-all RLS).
// Reads every signal_scores row (live rows AND superseded history; the view model picks chain tails) and the
// opened/resized signal logs (to find each row's qualifying payload and the counted-but-open signals). No gamma, no
// bins table (ruling R4: a bin's predicted rate comes from the qualifying payload). Paged with a stable order. A
// missing signal_scores table (migration 0021 not applied) degrades to "no scores" with scoresTableMissing: true (the
// page says the table is not set up, not "Collecting"), never a crash; any other error throws (the page shows it).
import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { readAllPages } from './screener-format.mjs';
import { readSignalLogs } from './record-store.mjs';

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('record-read: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

// Same rule as lib/opportunities-read.mjs: only a genuinely missing TABLE degrades to empty.
const isMissingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205'
  || /relation "[^"]+" does not exist|Could not find the table/i.test(e.message ?? ''));

const SCORE_COLS = 'id, kind, signal_id, basis, event_seq, status, reason, legs, resolution_sha256, shares, cost, '
  + 'fees, paid, pnl, ret, promised_met, won, scored_at, supersedes';

/** @returns {Promise<{rows: any[], missing: boolean}>} */
async function readScores() {
  try {
    return { rows: await readAllPages((from, to) => db().from('signal_scores').select(SCORE_COLS).order('id').range(from, to)), missing: false };
  } catch (e) {
    if (isMissingTable(e)) return { rows: [], missing: true };
    throw new Error(`record-read signal_scores: ${e?.message ?? e}`);
  }
}

/** Server-only. Throws on a real DB error. */
export async function readTrackRecord() {
  const [scores, logs] = await Promise.all([readScores(), readSignalLogs(db())]);
  return { scores: scores.rows, scoresTableMissing: scores.missing, logs };
}
