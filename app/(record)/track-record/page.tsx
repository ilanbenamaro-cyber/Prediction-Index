// app/(record)/track-record/page.tsx — the signal record (plan 10.6, PR 5.7). Reads stored, insert-once scores only (no
// gamma) and renders components/record/TrackRecordView.tsx: the guaranteed and statistical panels (kept apart, never a
// dollar total, O4), then every row, filtered by ?kind= and ?status= and paged with ?p=. The data is the cached page
// model (lib/record-read.mjs: signal_scores + signal_score_display + record_counts(), never the event logs; 5-min
// cache), so the header says when it was read ("as of HH:MM UTC"). A read error shows ErrorState with a reference
// (lib/safe-error.mjs), never the raw message.
// Public view (plan 6.1, ruling R1): a signed-out visitor reaches this page only while flags.publicTrackRecord is on
// (middleware + app/(record)/layout.tsx). They get publicTrackRecordPage: settled rows and aggregates, no open-signal
// counts, no hypothetical rows (the status filter is clamped before the read), no links into gated pages. Same cache.
import type { Metadata } from 'next';
import { readTrackRecordPage } from '@/lib/record-read.mjs';
import { getSessionUser } from '@/lib/auth/session';
import { TITLES } from '@/lib/page-titles.mjs';
import { publicStatusParam, publicTrackRecordPage, type TrackRecordPage as Model } from '@/lib/record-format.mjs';
import { safeError } from '@/lib/safe-error.mjs';
import { TrackRecordView } from '@/components/record/TrackRecordView';
import { ErrorState } from '@/components/ui/ErrorState';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: TITLES.trackRecord, alternates: { canonical: '/track-record' } };

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function TrackRecordPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  const member = (await getSessionUser()) != null; // request-cached: the layout already read it

  let v: Model;
  try {
    const status = member ? one(raw.status) : publicStatusParam(one(raw.status));
    const page = await readTrackRecordPage(one(raw.p), one(raw.kind), status);
    v = member ? page : publicTrackRecordPage(page);
  } catch (e) {
    const { ref } = safeError(e, 'track-record');
    return (
      <div className="page-inner">
        <h1 className="page-title">Track record</h1>
        <ErrorState title="Track record unavailable" errorRef={ref} retryHref="/track-record" />
      </div>
    );
  }
  return <TrackRecordView v={v} />;
}
