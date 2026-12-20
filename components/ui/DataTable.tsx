// components/ui/DataTable.tsx — the data table (PR 5.3; plan 10.4, audit VX P1-6, P1-7, FE P2-4). Server component,
// no client JS: a <caption>, scope="col" headers, a sticky header row, sortable headers that are plain links to the
// sorted URL (`?sort=`, lib/data-table.mjs) with aria-sort, the first rows then a "Show all N" link, and below 640px
// a list layout from the SAME markup (each row becomes a two-line item: lead · title · value / action, the title cell
// carrying its own second line), so the page never ships the rows twice. Columns say where their cells go with `list`;
// the placement is a data-l<n> attribute per column on the wrapper read by static nth-child rules in globals.css
// (lib/data-table.mjs listModeAttrs; no inline <style>, PR 5.9 CSP), never an attribute per cell.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ariaSort, listModeAttrs, nextSort, type SortState } from '@/lib/data-table.mjs';

/** Where a cell sits in the phone list layout: lead (badge), title (both lines), value (line 1, right), action
 *  (line 2, right), or hide (not shown in the list layout; its header stays a sort link if sortable). */
export type ListSlot = 'lead' | 'title' | 'value' | 'action' | 'hide';

export interface Column {
  key: string;
  label: ReactNode;
  /** visually hidden header text (an icon column still needs a name) */
  srLabel?: boolean;
  align?: 'left' | 'right';
  sortable?: boolean;
  firstDir?: 'asc' | 'desc';
  list: ListSlot;
}

export interface Row {
  key: string;
  cells: ReactNode[];
  className?: string;
}

export function DataTable({
  caption,
  columns,
  rows,
  sort,
  sortHref,
  total,
  showAllHref,
  field,
  id,
  body,
}: {
  caption: ReactNode;
  columns: Column[];
  rows: Row[];
  /** a ready <tbody> (e.g. a client component rendering compact row data) in place of `rows`; `rows` then only
   *  gives the count for "Show all" */
  body?: ReactNode;
  sort?: SortState;
  /** the URL for a sort state (the page keeps its other params) */
  sortHref?: (s: SortState) => string;
  /** all rows (when only the first are shown, the "Show all" link names it) */
  total?: number;
  showAllHref?: string | null;
  field?: string;
  /** the wrapper's id (scopes the list-layout rules; also a link target) */
  id: string;
}) {
  const s = sort ?? null;
  return (
    <div className="dt-wrap" id={id} {...listModeAttrs(columns.map((c) => c.list))}>
      <table className="dt" data-field={field ?? 'data-table'}>
        <caption className="dt-caption">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => {
              const as = ariaSort(s, c.key);
              const cls = `${c.align === 'right' ? 'r' : ''}${c.sortable ? ' is-sortable' : ''}`.trim() || undefined;
              return (
                <th key={c.key} scope="col" className={cls} aria-sort={as}>
                  {c.sortable && sortHref ? (
                    <Link href={sortHref(nextSort(s, { key: c.key, sortable: true, firstDir: c.firstDir }))} scroll={false} className="dt-sort">
                      {c.label}
                      <span className="dt-arrow" aria-hidden="true">
                        {as === 'ascending' ? '▲' : as === 'descending' ? '▼' : '↕'}
                      </span>
                    </Link>
                  ) : c.srLabel ? (
                    <span className="sr-only">{c.label}</span>
                  ) : (
                    c.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        {body ?? (
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={r.className || undefined}>
                {r.cells.map((cell, i) => (
                  <td key={columns[i]?.key ?? i} className={columns[i]?.align === 'right' ? 'r' : undefined}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        )}
      </table>
      {showAllHref && total != null && total > rows.length && (
        <div className="dt-more">
          <span className="muted">
            {rows.length} of {total} shown
          </span>{' '}
          <Link href={showAllHref} scroll={false} data-field="show-all">
            Show all {total}
          </Link>
        </div>
      )}
    </div>
  );
}
