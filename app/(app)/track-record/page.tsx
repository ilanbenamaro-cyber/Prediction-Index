// app/(app)/track-record/page.tsx — the signal record (phase 3, spec §6, layout A). Reads stored, insert-once scores
// only (no gamma): summary cards first (guaranteed and statistical kept apart, never a dollar total, O4), then "did the
// bins hold", the scored table (newest first, paged with ?p=) and the collapsed "not counted" list (paged with ?np=).
import { readTrackRecord } from '@/lib/record-read.mjs';
import {
  buildTrackRecord, pageSlice, RECORD_SUB_LEAD, NOT_COUNTED_NOTE, TABLE_MISSING_NOTE,
} from '@/lib/record-format.mjs';
import { fmtUtc } from '@/lib/edge-format.mjs';
import { RecordCard, BinsHeld, RecordTable, Pager } from '@/components/record/TrackRecord';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function TrackRecordPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  const nowMs = Date.now();

  let data: Awaited<ReturnType<typeof readTrackRecord>> | null = null;
  let error: string | null = null;
  try {
    data = await readTrackRecord();
  } catch (e) {
    error = e instanceof Error ? e.message : 'unknown error';
  }
  if (error || !data) {
    return (
      <div className="page-inner">
        <h1 className="page-title">Track record</h1>
        <div className="opp-state" role="alert"><div className="tone-r">Track record unavailable</div><div className="muted">{error}</div></div>
      </div>
    );
  }

  const v = buildTrackRecord({ scores: data.scores, logs: data.logs, nowMs, tableMissing: data.scoresTableMissing });
  if (v.tableMissing) {
    return (
      <div className="page-inner">
        <h1 className="page-title">Track record</h1>
        <div className="opp-state" data-field="record-table-missing"><div className="muted">{TABLE_MISSING_NOTE}</div></div>
      </div>
    );
  }
  const scored = pageSlice(v.scored, one(raw.p));
  const npRaw = one(raw.np);
  const notCounted = pageSlice(v.notCounted, npRaw);
  const href = (p: number, np: number) => {
    const q = new URLSearchParams();
    if (p > 1) q.set('p', String(p));
    if (np > 1) q.set('np', String(np));
    const s = q.toString();
    return s ? `/track-record?${s}` : '/track-record';
  };

  return (
    <div className="page-inner">
      <h1 className="page-title">Track record</h1>
      <div className="muted rec-sub" data-field="record-sub">
        {RECORD_SUB_LEAD} Scored hourly · last {v.lastScoredAt ? fmtUtc(v.lastScoredAt) : '—'}
      </div>

      <div className="rec-cards">
        <RecordCard kind="guaranteed" c={v.guaranteed} />
        <RecordCard kind="statistical" c={v.statistical} />
      </div>
      <BinsHeld bins={v.binsHeld} />

      <section className="opp-sec">
        <div className="opp-sec-head"><span>Scored · {v.scored.length}</span>
          <span className="muted">each row is its own trade; rows share legs, so P&amp;L is never added up</span></div>
        {scored.rows.length ? <RecordTable rows={scored.rows} /> : <div className="opp-empty muted">Collecting: nothing has resolved yet.</div>}
        <Pager page={scored.page} pages={scored.pages} href={(p) => href(p, notCounted.page)} />
      </section>

      <section className="opp-sec">
        <details className="rec-fold" open={npRaw != null} data-field="not-counted">
          <summary>
            Not counted: {v.notCountedLogged} logged signals that weren&apos;t tradable ≥ $1 when published (hypothetical scores)
          </summary>
          <div className="rec-note">{NOT_COUNTED_NOTE}</div>
          {notCounted.rows.length ? <RecordTable rows={notCounted.rows} hypothetical />
            : <div className="opp-empty muted">Collecting: no uncounted signal has resolved yet.</div>}
          <Pager page={notCounted.page} pages={notCounted.pages} href={(np) => href(scored.page, np)} />
        </details>
      </section>
    </div>
  );
}
