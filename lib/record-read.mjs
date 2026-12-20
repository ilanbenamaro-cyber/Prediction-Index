// lib/record-read.mjs — the /track-record page's reader (SERVER-ONLY, service role; tables are deny-all RLS).
// The read itself is lib/record-page-read.mjs (signal_scores light rows + signal_score_display + record_counts(), never
// the event logs; the old full read only as the loud fallback when migration 0024 is absent). This module adds the
// service-role client and Next's data cache: the built page model for one (p, kind, status) is cached for 5 minutes (scores
// change hourly). Only ONE page of the filtered rows is cached per entry, so an entry stays far below the 2 MB data-cache item
// limit (measured: see scripts/dry/measure-egress.mjs page.trackRecord). Errors are not cached (they throw).
import 'server-only';
import { unstable_cache } from 'next/cache';
import { serviceClient } from './db/service.mjs';
import { readTrackRecordData } from './record-page-read.mjs';
import { buildTrackRecord, trackRecordPage, pageParam, kindParam, statusParam } from './record-format.mjs';

export const TRACK_RECORD_REVALIDATE_S = 300;
export const TRACK_RECORD_TAG = 'track-record';

const db = () => serviceClient('record-read'); // the one service-role client (lib/db/service.mjs)

const cachedPage = unstable_cache(
  async (p, kind, status) => {
    const d = await readTrackRecordData(db());
    const v = buildTrackRecord({ scores: d.scores, logs: d.logs ?? [], displays: d.displays, counts: d.counts, tableMissing: d.scoresTableMissing });
    return trackRecordPage(v, p, { kind, status }, { asOf: d.asOf, source: d.source });
  },
  ['track-record-page-v3'] /* v3 (PR 6.3): rows carry binsVersion */,
  { revalidate: TRACK_RECORD_REVALIDATE_S, tags: [TRACK_RECORD_TAG] },
);

/** Server-only. The page model for ?p= / ?kind= / ?status= (clamped to a page number and the two enums, so the cache
 *  keys stay bounded). Throws on a real DB error. */
export async function readTrackRecordPage(p, kind, status) {
  return cachedPage(pageParam(p), kindParam(kind), statusParam(status));
}
