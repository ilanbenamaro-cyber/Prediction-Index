// components/alerts/AlertsView.tsx — the /alerts page (plan 6.2): header, the outcome of the last action (from the URL),
// then the inbox beside the rule editor (stacked below 1120px, inbox first). `model` is the page read already shaped
// by lib/alerts-format.mjs; status 'no_table' (migration 0033 not applied) says so plainly instead of failing.
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { AlertsInbox, type InboxRow } from './AlertsInbox';
import { AlertRules, type RuleRow, type Channels } from './AlertRules';

export type AlertsModel = { status: 'ok'; rows: InboxRow[]; unread: number; rules: RuleRow[]; channels: Channels } | { status: 'no_table' };

export interface Notice {
  tone: 'ok' | 'error';
  text: string;
  ref: string | null;
}

const SUB = 'Rules you set run on every scan. A match lands here with the time and the books it was seen on.';

export function AlertsView({ model, notice }: { model: AlertsModel; notice: Notice | null }) {
  return (
    <div className="page-inner alerts-page" data-zone="alerts">
      <PageHeader title="Alerts" sub={SUB} field="alerts-header" />
      {notice && (
        <p className={`alerts-notice is-${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'} data-field="alerts-notice">
          {notice.text}
          {notice.ref && (
            <>
              {' '}
              Reference <code>{notice.ref}</code>.
            </>
          )}
        </p>
      )}
      {model.status === 'no_table' ? (
        <EmptyState title="Alerts are not set up yet" field="alerts-not-set-up">
          This server has not been upgraded for alerts. Nothing is lost: rules and alerts appear here once it is.
        </EmptyState>
      ) : (
        <div className="alerts-grid">
          <AlertsInbox rows={model.rows} unread={model.unread} hasRules={model.rules.some((r) => r.enabled)} />
          <AlertRules rules={model.rules} channels={model.channels} />
        </div>
      )}
    </div>
  );
}
