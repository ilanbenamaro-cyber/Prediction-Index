// lib/record-page-read.mjs — the /track-record data read, client injected (SERVER code; lib/record-read.mjs wraps it
// with the service-role client and the 5-min cache). No 'server-only' import so node --test can drive it with a fake.
//
// Display read (ruling R10, migration 0024): signal_scores LIGHT columns (no legs), every signal_score_display row and
// record_counts() — never the edge/calibration event logs. All three keyset-paged / one round trip.
// Degrade rules:
//  - signal_scores missing (0021 not applied) -> { scoresTableMissing: true } (the page says the table is not set up);
//  - display table or record_counts() missing (0024 not applied) -> the OLD read (full score rows + the event logs via
//    record-store readSignalLogs), logged loudly as TRACK RECORD FALLBACK; the page notes the source;
//  - any other error throws (the page shows ErrorState with a ref).
import { readAllPages } from './screener-format.mjs';
import { readSignalLogs } from './record-store.mjs';
import { keysetAll, readDisplays, readRecordCounts } from './record-display-store.mjs';

// Same rule as lib/opportunities-read.mjs: only a genuinely missing TABLE degrades.
const isMissingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205'
  || /relation "[^"]+" does not exist|Could not find the table/i.test(e.message ?? ''));

/** Every column the page reads from a score row, without legs (the display row carries what legs gave). */
export const SCORE_LIGHT_COLS = 'id, kind, signal_id, basis, event_seq, status, reason, resolution_sha256, shares, cost, '
  + 'fees, paid, pnl, ret, promised_met, won, scored_at, supersedes';
/** The old read's score columns (with legs). */
export const SCORE_FULL_COLS = 'id, kind, signal_id, basis, event_seq, status, reason, legs, resolution_sha256, shares, cost, '
  + 'fees, paid, pnl, ret, promised_met, won, scored_at, supersedes';

class ScoresMissing extends Error {}

async function readScores(client, cols, keyset) {
  try {
    return keyset
      ? await keysetAll(client, 'signal_scores', 'id', cols)
      : await readAllPages((from, to) => client.from('signal_scores').select(cols).order('id').range(from, to));
  } catch (e) {
    if (isMissingTable(e)) throw new ScoresMissing('signal_scores missing');
    throw new Error(`record-read signal_scores: ${e?.message ?? e}`);
  }
}

/** The old read (rollback path): full score rows + the opened/resized logs.
 *  @returns {Promise<{source:'events', scores:any[], logs:any[], displays:null, counts:null, scoresTableMissing:boolean}>} */
export async function readTrackRecordEvents(client) {
  const [scores, logs] = await Promise.all([readScores(client, SCORE_FULL_COLS, false), readSignalLogs(client)]);
  return { source: 'events', scores, logs, displays: null, counts: null, scoresTableMissing: false };
}

/**
 * @param {any} client supabase-js client (service role)
 * @param {{log?: (...a: unknown[]) => void, now?: () => number}} [opts]
 * @returns {Promise<{source:'display'|'events', scores:any[], logs:any[]|null, displays:Map<number, object>|null,
 *   counts:any|null, scoresTableMissing:boolean, asOf:string}>} asOf = when the read started (ISO)
 */
export async function readTrackRecordData(client, { log = console.error, now = Date.now } = {}) {
  const asOf = new Date(now()).toISOString();
  try {
    try {
      const [scores, displays, counts] = await Promise.all([
        readScores(client, SCORE_LIGHT_COLS, true), readDisplays(client), readRecordCounts(client),
      ]);
      return { source: 'display', scores, logs: null, displays, counts, scoresTableMissing: false, asOf };
    } catch (e) {
      if (!e?.displayMissing) throw e;
      log('[track-record] TRACK RECORD FALLBACK: display table or record_counts() missing (apply migration 0024);'
        + ' reading the full event logs instead:', e?.message ?? String(e));
      return { ...(await readTrackRecordEvents(client)), asOf };
    }
  } catch (e) {
    if (e instanceof ScoresMissing) {
      return { source: 'display', scores: [], logs: null, displays: new Map(), counts: null, scoresTableMissing: true, asOf };
    }
    throw e;
  }
}
