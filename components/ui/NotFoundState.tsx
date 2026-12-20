// components/ui/NotFoundState.tsx — "nothing at this link" (VX P1-16, plan 10.6), rendered inside the app shell by
// app/(app)/not-found.tsx (unknown paths, unknown edge or calibration ids) and by the market page for a slug Polymarket
// does not know. A direction, not a mood: what happened, a search to find the market, and the way back to
// Opportunities. The search is the top bar's own component with its ⌘K binding off (that stays with the top bar).
// `search={false}` where no session exists (app/not-found.tsx): search needs one.
import { MarketSearch } from '@/components/zones/MarketSearch';
import { Button } from './Button';

export const NOT_FOUND_TITLE = 'No market or opportunity at this link';

export function NotFoundState({
  title = NOT_FOUND_TITLE,
  body = 'The link may be mistyped or cut short. Search for the market, or go back to the opportunities list.',
  search = true,
  field,
  level = 1,
}: {
  title?: string;
  body?: string;
  search?: boolean;
  field?: string;
  /** 1 on a page of its own; 2 where it sits under another h1 (the market page keeps none, the gallery does) */
  level?: 1 | 2;
}) {
  const H = level === 1 ? 'h1' : 'h2';
  const id = `${field ?? 'not-found'}-title`;
  return (
    <section className="not-found" data-field={field ?? 'not-found'} aria-labelledby={id}>
      <H className="page-title" id={id}>
        {title}
      </H>
      <p className="not-found-body">{body}</p>
      {search && (
        <div className="not-found-search">
          <MarketSearch hotkey={false} label="Find a market" />
        </div>
      )}
      <div className="not-found-actions">
        <Button href="/" field="not-found-home">
          Back to Opportunities
        </Button>
      </div>
    </section>
  );
}
