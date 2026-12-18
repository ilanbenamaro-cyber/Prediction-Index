// app/(app)/track-record/page.tsx — the signal record (phase 3, spec §6, layout A). Reads stored, insert-once scores
// only (no gamma): summary cards first (guaranteed and statistical kept apart, never a dollar total, O4), then "did the
// bins hold", the scored table (newest first, paged with ?p=) and the collapsed "not counted" list (paged with ?np=).
// The data is the cached page model (lib/record-read.mjs: signal_scores + signal_score_display + record_counts(), never
// the event logs; 5-min cache), so the sub-line says when it was read ("as of HH:MM UTC"). A read error shows ErrorState
// with a reference (lib/safe-error.mjs), never the raw message.
import { readTrackRecordPage } from '@/lib/record-read.mjs';
import { RECORD_SUB_LEAD, NOT_COUNTED_NOTE, TABLE_MISSING_NOTE, asOfUtc } from '@/lib/record-format.mjs';
import type { TrackRecordPage as Model } from '@/lib/record-format.mjs';
import { fmtUtc } from '@/lib/edge-format.mjs';
import { safeError } from '@/lib/safe-error.mjs';
import { RecordCard, BinsHeld, RecordTable, Pager } from '@/components/record/TrackRecord';
import { ErrorState } from '@/components/ui/ErrorState';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function TrackRecordPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  const npRaw = one(raw.np);

  let v: Model;
  try {
    v = await readTrackRecordPage(one(raw.p), npRaw);
  } catch (e) {
    const { ref } = safeError(e, 'track-record');
    return (
      <div className="page-inner">
        <h1 className="page-title">Track record</h1>
        <ErrorState title="Track record unavailable" errorRef={ref} retryHref="/track-record" />
      </div>
    );
  }

  if (v.tableMissing) {
    return (
      <div className="page-inner">
        <h1 className="page-title">Track record</h1>
        <div className="opp-state" data-field="record-table-missing"><div className="muted">{TABLE_MISSING_NOTE}</div></div>
      </div>
    );
  }
  const { scored, notCounted } = v;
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
        {' · '}<span data-field="record-as-of">as of {asOfUtc(v.asOf) ?? '—'}</span>
      </div>
      {v.missingDisplay > 0 && (
        <div className="rec-note" data-field="record-display-pending">
          {v.missingDisplay} recently scored row{v.missingDisplay === 1 ? '' : 's'} still being indexed: shown by id until the next hourly run.
        </div>
      )}
      {v.source === 'events' && (
        <div className="rec-note" data-field="record-fallback">Read from the full signal log (the faster record index is not set up yet).</div>
      )}

      <div className="rec-cards">
        <RecordCard kind="guaranteed" c={v.guaranteed} />
        <RecordCard kind="statistical" c={v.statistical} />
      </div>
      <BinsHeld bins={v.binsHeld} />

      <section className="opp-sec">
        <div className="opp-sec-head"><span>Scored · {v.scoredTotal}</span>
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
