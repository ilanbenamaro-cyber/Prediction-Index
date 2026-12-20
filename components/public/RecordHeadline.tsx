// components/public/RecordHeadline.tsx — the track record's headline on /welcome (plan 6.1). Rendered ONLY while
// flags.publicTrackRecord is on (owner item O5): app/(public)/welcome/page.tsx checks the flag before it renders this.
// It reads through the 5-minute cached page model (lib/record-read.mjs, unstable_cache) under the page's ISR window,
// so the database is read at most once per revalidation, never per request. A read error renders nothing (the landing
// page must not fail because the record is unavailable); the error is logged with a reference.
import { readTrackRecordPage } from '@/lib/record-read.mjs';
import { recordHeadline } from '@/lib/welcome-format.mjs';
import { safeError } from '@/lib/safe-error.mjs';
import { RecordHeadlineCard } from './Welcome';

export async function RecordHeadline() {
  try {
    const v = await readTrackRecordPage(1, 'all', 'counted');
    if (v.tableMissing) return null;
    return <RecordHeadlineCard lines={recordHeadline(v)} />;
  } catch (e) {
    safeError(e, 'welcome-record');
    return null;
  }
}
