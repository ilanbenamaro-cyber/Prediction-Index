// components/record/TrackRecordView.tsx — the /track-record page body (plan 10.6, PR 5.7; split out of the page in
// PR 5.0 so the UI gallery renders it from fixtures). The page does the read (lib/record-read.mjs, cached) and its error
// state; this renders the page model: the header ("Every signal we logged, scored once it settled · since … · as of
// HH:MM UTC"), the guaranteed and statistical panels side by side (never mixed, never a dollar total, O4), then every
// row with kind and status filters (URL state: ?kind=&status=&p=) and how scoring works. "Download CSV" is the PR 6.3
// export (RECORD_CSV_HREF: every live row, not just this page or filter).
import { RECORD_LEAD, RECORD_SINCE, RECORD_CSV_HREF, TABLE_MISSING_NOTE, asOfUtc } from '@/lib/record-format.mjs';
import type { TrackRecordPage as Model } from '@/lib/record-format.mjs';
import { PageHeader } from '@/components/ui/PageHeader';
import { GuaranteedPanel, StatisticalPanel, RecordRows, HowScoring, WeekCard } from '@/components/record/TrackRecord';

export { recordHref } from '@/components/record/TrackRecord';

/** `base`: the route path the row filters link to (the UI gallery passes its own). */
export function TrackRecordView({ v, base = '/track-record' }: { v: Model; base?: string }) {
  if (v.tableMissing) {
    return (
      <div className="page-inner">
        <PageHeader title="Track record" />
        <div className="opp-state" data-field="record-table-missing">
          <div className="muted">{TABLE_MISSING_NOTE}</div>
        </div>
      </div>
    );
  }
  const csv: string | null = v.public ? null : RECORD_CSV_HREF; // the export is session-authed (PR 6.3)

  return (
    <div className="page-inner rec-page">
      <PageHeader
        title="Track record"
        field="record-header"
        sub={
          <span data-field="record-sub">
            {RECORD_LEAD} · since <time dateTime={RECORD_SINCE}>{RECORD_SINCE}</time> · <span data-field="record-as-of">as of {asOfUtc(v.asOf) ?? '—'}</span>
            {v.public && <span data-field="record-public-note"> · settled signals only; open signals are for members</span>}
          </span>
        }
        actions={
          csv ? (
            <a className="btn btn-neutral" href={csv} data-field="record-csv">
              Download CSV
            </a>
          ) : undefined
        }
      />
      {v.missingDisplay > 0 && (
        <p className="rec-line" data-field="record-display-pending">
          {v.missingDisplay} recently scored row{v.missingDisplay === 1 ? '' : 's'} still being indexed: shown by id until the next hourly run.
        </p>
      )}
      {v.source === 'events' && (
        <p className="rec-line" data-field="record-fallback">
          Read from the full signal log (the faster record index is not set up yet).
        </p>
      )}

      <WeekCard w={v.week} />

      <div className="rec-panels">
        <GuaranteedPanel c={v.guaranteed} />
        <StatisticalPanel c={v.statistical} bins={v.binsHeld} />
      </div>

      <RecordRows v={v} base={base} />
      <HowScoring />
    </div>
  );
}
