// components/ui/AlertBell.tsx — the top bar's alerts bell (plan 6.2): a link to /alerts with the unread count. The count
// is server-rendered (components/alerts/AlertBellLive.tsx reads it; the gallery passes a fixture), so it needs no
// client JS. null = the count is unknown (still streaming, no session, alerts not set up): the bell shows no number
// rather than a made-up zero. The number is neutral (text on its own colour), never a kind colour.
import Link from 'next/link';
import { bellLabel, bellCount } from '@/lib/alerts-format.mjs';

export function AlertBell({ count }: { count: number | null }) {
  const shown = count != null && count > 0;
  return (
    <Link href="/alerts" className="alert-bell" data-field="alert-bell" aria-label={bellLabel(count)}>
      <svg className="alert-bell-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
        <path d="M10 2.5a5 5 0 0 0-5 5v3.1l-1.4 2.6c-.3.6.1 1.3.8 1.3h11.2c.7 0 1.1-.7.8-1.3L15 10.6V7.5a5 5 0 0 0-5-5Z" />
        <path d="M8 16.5a2 2 0 0 0 4 0" />
      </svg>
      {shown && (
        <span className="alert-bell-count" data-field="alert-bell-count" aria-hidden="true">
          {bellCount(count)}
        </span>
      )}
    </Link>
  );
}
