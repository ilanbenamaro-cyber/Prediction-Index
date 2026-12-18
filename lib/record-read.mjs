// lib/record-read.mjs — the /track-record page's reader (SERVER-ONLY, service role; tables are deny-all RLS).
// The read itself is lib/record-page-read.mjs (signal_scores light rows + signal_score_display + record_counts(), never
// the event logs; the old full read only as the loud fallback when migration 0024 is absent). This module adds the
// service-role client and Next's data cache: the built page model for one (p, np) is cached for 5 minutes (scores
// change hourly). Only ONE page of each table is cached per entry, so an entry stays far below the 2 MB data-cache item
// limit (measured: see scripts/dry/measure-egress.mjs page.trackRecord). Errors are not cached (they throw).
import 'server-only';
import { unstable_cache } from 'next/cache';
import { createClient } from '@supabase/supabase-js';
import { readTrackRecordData } from './record-page-read.mjs';
import { buildTrackRecord, trackRecordPage, pageParam } from './record-format.mjs';

export const TRACK_RECORD_REVALIDATE_S = 300;
export const TRACK_RECORD_TAG = 'track-record';

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('record-read: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

const cachedPage = unstable_cache(
  async (p, np) => {
    const d = await readTrackRecordData(db());
    const v = buildTrackRecord({ scores: d.scores, logs: d.logs ?? [], displays: d.displays, counts: d.counts, tableMissing: d.scoresTableMissing });
    return trackRecordPage(v, p, np, { asOf: d.asOf, source: d.source });
  },
  ['track-record-page-v1'],
  { revalidate: TRACK_RECORD_REVALIDATE_S, tags: [TRACK_RECORD_TAG] },
);

/** Server-only. The page model for ?p= / ?np= (clamped). Throws on a real DB error. */
export async function readTrackRecordPage(p, np) {
  return cachedPage(pageParam(p), pageParam(np));
}
