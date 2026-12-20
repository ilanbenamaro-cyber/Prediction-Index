// app/(gallery)/dev/gallery/_lib/alerts-view.tsx — the UI gallery's alerts pages (plan 6.2): the real AlertsView on
// fixture rows (test/fixtures/gallery/alerts.mjs), shaped by the same lib/alerts-format.mjs the page uses. No DB: the
// forms render but are never submitted from here.
import { ALERT_ROWS, RULE_ROWS } from '@/test/fixtures/gallery/alerts.mjs';
import { inboxRows, ruleRows, pageNotice } from '@/lib/alerts-format.mjs';
import { AlertsView, type AlertsModel } from '@/components/alerts/AlertsView';

export type AlertsVariant = '' | 'delivery' | 'empty';

export function AlertsGalleryView({ variant = '' }: { variant?: AlertsVariant }) {
  const channels = variant === 'delivery' ? { email: true, telegram: true } : { email: false, telegram: false };
  if (variant === 'empty') {
    const model: AlertsModel = { status: 'ok', rows: [], unread: 0, rules: [], channels };
    return <AlertsView model={model} notice={null} />;
  }
  const alerts = ALERT_ROWS.map((a) => ({ ...a, payload: { ...a.payload } }));
  const unread = alerts.filter((a) => a.read_at == null).length;
  const model: AlertsModel = { status: 'ok', rows: inboxRows(alerts), unread, rules: ruleRows([...RULE_ROWS], channels), channels };
  const notice = variant === 'delivery' ? pageNotice({ e: 'bad_params' }) : pageNotice({ done: 'added' });
  return <AlertsView model={model} notice={notice as Parameters<typeof AlertsView>[0]['notice']} />;
}

/** The "alerts are not set up" state (migration 0033 missing), for the components page. */
export function AlertsNotSetUpView() {
  return <AlertsView model={{ status: 'no_table' }} notice={null} />;
}
