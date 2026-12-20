'use client';
// components/opportunities/AllRows.tsx — the ALL table's body (PR 5.3). A client component for one reason: page
// weight. A server-rendered row costs its markup AND its React element tree in the page's flight payload (≈ 2.4 KB of
// JSON per row); here the flight carries only the compact, already formatted row (AllRow below, built by the server in
// Opportunities.tsx from lib/fmt.mjs and lib/opportunities-format.mjs) and the browser renders the same markup. No
// number is formatted or computed here; sorting and paging happen on the server (the sort lives in the URL). Number
// cells take their alignment and figures from `.opp-rows` CSS by position, not a class per cell. A row's link carries
// data-opens="row:<key>" so the drawer can hand focus back to it (and not to the card of the same item).
import Link from 'next/link';
import { StateChip, type StateIcon } from '@/components/ui/StateChip';
import { LiveQuote } from './LiveQuote';
import { ROW_KEY_SLOT } from '@/lib/data-table.mjs';
import { POLYMARKET_ORIGIN } from '@/lib/live-quote.mjs';

/**
 * One row as a tuple (no key names repeated 25 times in the payload), every value a display string:
 * [key, guaranteed, title, trade, value, tone class, %/yr, per share, size, days, dim, chips, quote | null]
 * where a quote is [Polymarket path (after POLYMARKET_ORIGIN), tradable, stale, computedAt].
 */
export type AllRow = [
  k: string,
  g: boolean,
  t: string,
  tr: string,
  v: string,
  tone: string,
  a: string,
  p: string,
  s: string,
  d: string,
  dim: boolean,
  chips: [StateIcon, string, string][],
  q: [path: string, tradable: boolean, stale: boolean, at: string | null] | null,
];

export function AllRows({ rows, detailsHref }: { rows: AllRow[]; detailsHref: string }) {
  return (
    <tbody className="opp-rows">
      {rows.map(([k, g, t, tr, v, tone, a, p, sz, d, dim, chips, q]) => (
        <tr key={k} className={dim ? 'is-untradable' : undefined}>
          <td>
            <span className={`kind-badge kind-badge-${g ? 'g' : 's'}`} role="img" aria-label={g ? 'Guaranteed' : 'Statistical'}>
              {g ? 'G' : 'S'}
            </span>
          </td>
          <td>
            <Link href={detailsHref.replace(ROW_KEY_SLOT, encodeURIComponent(k))} scroll={false} className="opp-row-title" data-opens={`row:${k}`}>
              {t}
            </Link>
            <div className="opp-row-trade">
              {tr}
              <span className="opp-row-meta">{` · ${sz} · ${d}`}</span>
              {chips.map(([icon, text, field]) => (
                <span key={field}>
                  {' '}
                  <StateChip icon={icon} field={field}>
                    {text}
                  </StateChip>
                </span>
              ))}
            </div>
          </td>
          <td className={`opp-value-cell ${tone}`}>{v}</td>
          <td>{a}</td>
          <td>{p}</td>
          <td>{sz}</td>
          <td>{d}</td>
          <td>
            {q && (
              <LiveQuote href={POLYMARKET_ORIGIN + q[0]} kind={g ? 'guaranteed' : 'statistical'} tradable={q[1]} stale={q[2]} computedAt={q[3]} variant="ext" />
            )}
          </td>
        </tr>
      ))}
    </tbody>
  );
}
