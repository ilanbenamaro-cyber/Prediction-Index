// components/alerts/AlertsInbox.tsx — the alerts inbox (plan 6.2): newest first, unread marked, each alert with what
// fired, what it is about, the proof line (as of, books / resolution / record hash) and a link to the full page. Mark
// read and mark all read are plain <form>s on Server Actions (no client JS). Rows come from lib/alerts-format.mjs
// inboxRows; nothing here formats a number.
import Link from 'next/link';
import { KindBadge } from '@/components/ui/KindBadge';
import { EmptyState } from '@/components/ui/EmptyState';
import { SrOnly } from '@/components/ui/SrOnly';
import { markAlertRead, markAllAlertsRead } from '@/app/(app)/alerts/actions';
import type { inboxRows } from '@/lib/alerts-format.mjs';

export type InboxRow = ReturnType<typeof inboxRows>[number];

export function AlertsInbox({ rows, unread, hasRules }: { rows: InboxRow[]; unread: number; hasRules: boolean }) {
  return (
    <section className="alerts-inbox" id="inbox" aria-labelledby="inbox-title" data-field="alerts-inbox">
      <div className="alerts-section-head">
        <h2 className="alerts-h2" id="inbox-title">
          Inbox
          <span className="alerts-count" data-field="alerts-unread">
            {unread > 0 ? `${unread} unread` : 'all read'}
          </span>
        </h2>
        {unread > 0 && (
          <form action={markAllAlertsRead}>
            <button className="btn btn-quiet" type="submit" data-field="alerts-mark-all">
              Mark all as read
            </button>
          </form>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState title="No alerts yet" field="alerts-empty">
          {hasRules
            ? 'Your rules are on. When a scan finds a match, it lands here within a minute.'
            : 'Add a rule and the next scan that matches it lands here, with the books it saw.'}
        </EmptyState>
      ) : (
        <ol className="alerts-list">
          {rows.map((r) => (
            <li key={r.id} className={`alert-row${r.unread ? ' is-unread' : ''}`} data-field="alert-row" data-unread={r.unread ? 'true' : 'false'}>
              <div className="alert-row-main">
                <p className="alert-headline">
                  {r.unread && <SrOnly>Unread. </SrOnly>}
                  {r.badge && <KindBadge kind={r.badge} short />}
                  <span className="alert-headline-text">{r.headline}</span>
                </p>
                <p className="alert-subject">{r.subject}</p>
                <p className="alert-proof" data-field="alert-proof">
                  <span>as of {r.asOfIso ? <time dateTime={r.asOfIso}>{r.asOf}</time> : r.asOf}</span>
                  {r.hashShort && (
                    <span className="alert-hash" title={r.hashFull ?? undefined}>
                      {r.hashLabel} <code>{r.hashShort}</code>
                    </span>
                  )}
                </p>
              </div>
              <div className="alert-row-actions">
                {r.link && (
                  <Link className="btn btn-neutral" href={r.link} data-field="alert-open">
                    Open<SrOnly>: {r.subject}</SrOnly>
                  </Link>
                )}
                {r.unread && (
                  <form action={markAlertRead}>
                    <input type="hidden" name="id" value={r.id} />
                    <button className="btn btn-quiet" type="submit" data-field="alert-mark-read">
                      Mark read<SrOnly>: {r.headline}</SrOnly>
                    </button>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
