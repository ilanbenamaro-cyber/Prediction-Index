// app/(app)/alerts/page.tsx — the alerts inbox and rule editor (plan 6.2). Reads the signed-in user's own alerts and
// rules through the session client (RLS, migration 0033) and renders components/alerts/AlertsView.tsx. Mutations are
// Server Actions (./actions.ts) that come back here with ?done= / ?e= (lib/alerts-format.mjs pageNotice). A read
// error shows ErrorState with a reference, never the raw message.
import type { Metadata } from 'next';
import { createClient } from '@/lib/supabase/server';
import { readAlertsPage } from '@/lib/alerts/inbox.mjs';
import { inboxRows, ruleRows, pageNotice } from '@/lib/alerts-format.mjs';
import { alertChannels } from '@/lib/flags.mjs';
import { TITLES } from '@/lib/page-titles.mjs';
import { safeError } from '@/lib/safe-error.mjs';
import { AlertsView, type AlertsModel } from '@/components/alerts/AlertsView';
import { ErrorState } from '@/components/ui/ErrorState';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: TITLES.alerts };

type SP = Record<string, string | string[] | undefined>;

export default async function AlertsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  let model: AlertsModel;
  try {
    const read = await readAlertsPage(await createClient());
    if (read.status === 'no_table') model = { status: 'no_table' };
    else {
      const ch = alertChannels(process.env, () => {});
      const channels = { email: ch.email != null, telegram: ch.telegram != null };
      model = { status: 'ok', rows: inboxRows(read.alerts), unread: read.unread, rules: ruleRows(read.rules, channels), channels };
    }
  } catch (e) {
    const { ref } = safeError(e, 'alerts');
    return (
      <div className="page-inner">
        <h1 className="page-title">Alerts</h1>
        <ErrorState title="Alerts unavailable" errorRef={ref} retryHref="/alerts" />
      </div>
    );
  }
  return <AlertsView model={model} notice={pageNotice(sp)} />;
}
