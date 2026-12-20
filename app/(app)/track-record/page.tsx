// app/(app)/track-record/page.tsx — the signal record (phase 3, spec §6, layout A). Reads stored, insert-once scores
// only (no gamma) and renders components/record/TrackRecordView.tsx: summary cards first (guaranteed and statistical
// kept apart, never a dollar total, O4), then "did the bins hold", the scored table (newest first, paged with ?p=) and
// the collapsed "not counted" list (paged with ?np=). The data is the cached page model (lib/record-read.mjs:
// signal_scores + signal_score_display + record_counts(), never the event logs; 5-min cache), so the sub-line says
// when it was read ("as of HH:MM UTC"). A read error shows ErrorState with a reference (lib/safe-error.mjs), never the
// raw message.
import { readTrackRecordPage } from '@/lib/record-read.mjs';
import type { TrackRecordPage as Model } from '@/lib/record-format.mjs';
import { safeError } from '@/lib/safe-error.mjs';
import { TrackRecordView } from '@/components/record/TrackRecordView';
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
  return <TrackRecordView v={v} npOpen={npRaw != null} />;
}
