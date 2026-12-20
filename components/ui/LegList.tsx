// components/ui/LegList.tsx — an edge's legs as a numbered list (plan 10.4): side, question, the best walked ask and
// a link to that market on Polymarket (or its market id, for edges recorded before slugs were stored). Server
// component; rows come from lib/detail-view.mjs legRows.
import { LinkOut } from './LinkOut';

export interface LegRow {
  key: string;
  n: number;
  side: 'YES' | 'NO';
  question: string;
  marketId: string;
  ask: string;
  href: string | null;
}

export function LegList({ legs }: { legs: LegRow[] }) {
  return (
    <ol className="leglist" data-field="leg-list">
      {legs.map((l) => (
        <li key={l.key} className="leglist-row">
          <span className="leglist-n num" aria-hidden="true">
            {l.n}
          </span>
          <span className="leglist-main">
            <span className="leglist-q">
              <b className="leglist-side">Buy {l.side}</b> {l.question}
            </span>
            <span className="leglist-meta">
              <span className="num">best ask {l.ask}</span>
              {l.href ? (
                <LinkOut href={l.href} field="polymarket-leg">
                  {l.side} on Polymarket
                </LinkOut>
              ) : (
                <span className="faint" title="Recorded before market slugs were stored, so only the market id is known">
                  market id {l.marketId}
                </span>
              )}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}
