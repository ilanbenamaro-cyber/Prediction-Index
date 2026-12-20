// components/ui/FilterChips.tsx — a row of filter links. State lives in the URL (D31): every chip is a plain link to
// the filtered URL, so back, reload and shared links work with no client JS. The selected chip is filled and carries
// aria-current; the row scrolls sideways inside itself on a phone instead of widening the page.
import Link from 'next/link';
import type { ReactNode } from 'react';

export interface Chip {
  label: ReactNode;
  href: string;
  on: boolean;
  key?: string;
}

export function FilterChips({
  label,
  chips,
  groups,
  field,
  lead,
}: {
  /** accessible name of the row, e.g. "Filters" */
  label: string;
  chips?: Chip[];
  /** several groups separated by a divider (alternative to chips) */
  groups?: Chip[][];
  field?: string;
  /** a short text before the chips (e.g. "Your hurdle:") */
  lead?: ReactNode;
}) {
  const sets = groups ?? [chips ?? []];
  return (
    <nav className="filter-chips" aria-label={label} data-field={field ?? 'filter-chips'}>
      {lead && <span className="filter-chips-lead">{lead}</span>}
      {sets.map((set, gi) => [
        gi > 0 ? <span key={`sep${gi}`} className="chip-sep" aria-hidden="true" /> : null,
        ...set.map((c, i) => (
          <Link
            key={c.key ?? `${gi}-${i}`}
            href={c.href}
            className={c.on ? 'chip is-on' : 'chip'}
            {...(c.on ? { 'aria-current': 'true' as const } : {})}
            scroll={false}
          >
            {c.label}
          </Link>
        )),
      ])}
    </nav>
  );
}
