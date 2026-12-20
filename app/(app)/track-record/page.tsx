// app/(app)/track-record/page.tsx — the signal record (plan 10.6, PR 5.7). Reads stored, insert-once scores only (no
// gamma) and renders components/record/TrackRecordView.tsx: the guaranteed and statistical panels (kept apart, never a
// dollar total, O4), then every row, filtered by ?kind= and ?status= and paged with ?p=. The data is the cached page
// model (lib/record-read.mjs: signal_scores + signal_score_display + record_counts(), never the event logs; 5-min
// cache), so the header says when it was read ("as of HH:MM UTC"). A read error shows ErrorState with a reference
// (lib/safe-error.mjs), never the raw message.
import type { Metadata } from 'next';
import { readTrackRecordPage } from '@/lib/record-read.mjs';
import { TITLES } from '@/lib/page-titles.mjs';
import type { TrackRecordPage as Model } from '@/lib/record-format.mjs';
import { safeError } from '@/lib/safe-error.mjs';
import { TrackRecordView } from '@/components/record/TrackRecordView';
import { ErrorState } from '@/components/ui/ErrorState';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: TITLES.trackRecord };

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function TrackRecordPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;

  let v: Model;
  try {
    v = await readTrackRecordPage(one(raw.p), one(raw.kind), one(raw.status));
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
