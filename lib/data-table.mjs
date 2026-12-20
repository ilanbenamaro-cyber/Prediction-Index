// lib/data-table.mjs — the pure half of components/ui/DataTable.tsx (PR 5.3; plan 10.4, audit VX P1-6): sort state in
// the URL (`?sort=`), the header links that change it, a stable sort that never ranks across groups, and the "first
// 25, then Show all N" cut. CLIENT-SAFE, no React.
//
// URL form: `sort=<key>` ascending, `sort=-<key>` descending; absent → the table's default order (the caller's own
// order, untouched). An unknown key or a non-sortable column is ignored (default order), never an error.

export const DEFAULT_PAGE_ROWS = 25;
/** Placeholder for a row's key in one shared row link (a client table body fills it in per row). */
export const ROW_KEY_SLOT = '__KEY__';
export const ALL_ROWS = 'all';

/**
 * @typedef {{ key: string, sortable?: boolean, firstDir?: 'asc' | 'desc' }} SortColumn
 * @typedef {{ key: string, dir: 'asc' | 'desc' } | null} SortState
 */

/**
 * `?sort=` → { key, dir } for a sortable column, else null (default order).
 * @param {unknown} raw @param {SortColumn[]} columns @returns {SortState}
 */
export function parseSort(raw, columns) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  const m = /^(-?)([a-z][a-z0-9]{0,23})$/.exec(s);
  if (!m) return null;
  const col = columns.find((c) => c.key === m[2] && c.sortable);
  return col ? { key: col.key, dir: m[1] ? 'desc' : 'asc' } : null;
}

/** The URL value for a sort state ("-value", "days"); null clears it. @param {SortState} s */
export const sortParam = (s) => (s ? `${s.dir === 'desc' ? '-' : ''}${s.key}` : null);

/**
 * What clicking a column's header sets: the column's first direction (money and size columns start descending, so
 * the biggest is on top; time columns ascending), then the other direction, then back.
 * @param {SortState} current @param {SortColumn} col @returns {SortState}
 */
export function nextSort(current, col) {
  const first = col.firstDir ?? 'desc';
  if (!current || current.key !== col.key) return { key: col.key, dir: first };
  return { key: col.key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
}

/** aria-sort for a header cell. @param {SortState} s @param {string} key */
export const ariaSort = (s, key) => (s && s.key === key ? (s.dir === 'asc' ? 'ascending' : 'descending') : undefined);

/**
 * Stable sort by `valueOf(item, key)` within each group (`groupOf`, e.g. the opportunity kind), groups kept in the
 * order they first appear: a sorted table never ranks a guaranteed edge against a statistical signal (D31). Missing
 * values (null, NaN) sort last in either direction. No sort state → the input order.
 * @template T
 * @param {T[]} items @param {SortState} s @param {(it: T, key: string) => number | null | undefined} valueOf
 * @param {(it: T) => string} [groupOf]
 * @returns {T[]}
 */
export function sortRows(items, s, valueOf, groupOf = () => '') {
  const list = Array.isArray(items) ? items : [];
  if (!s) return [...list];
  const sign = s.dir === 'asc' ? 1 : -1;
  const groups = new Map();
  list.forEach((it, i) => {
    const g = groupOf(it);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push({ it, i });
  });
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const out = [];
  for (const rows of groups.values()) {
    rows.sort((a, b) => {
      const x = num(valueOf(a.it, s.key));
      const y = num(valueOf(b.it, s.key));
      if (x === null && y === null) return a.i - b.i;
      if (x === null) return 1;
      if (y === null) return -1;
      return (x - y) * sign || a.i - b.i;
    });
    out.push(...rows.map((r) => r.it));
  }
  return out;
}

/**
 * The first `limit` rows unless `rows=all`. @template T
 * @param {T[]} items @param {unknown} rowsParam @param {number} [limit]
 * @returns {{ rows: T[], total: number, shown: number, cut: boolean }}
 */
export function pageRows(items, rowsParam, limit = DEFAULT_PAGE_ROWS) {
  const list = Array.isArray(items) ? items : [];
  const all = rowsParam === ALL_ROWS || list.length <= limit;
  const rows = all ? list : list.slice(0, limit);
  return { rows, total: list.length, shown: rows.length, cut: !all };
}

/** Phone list layout per slot (see components/ui/DataTable.tsx). */
const SLOT_CSS = {
  lead: 'grid-area:lead;padding-top:1px',
  title: 'grid-area:title;min-width:0',
  value: 'grid-area:value;text-align:right;font-weight:600',
  // the Trade target keeps its full (44px coarse) height but overlaps the row padding, so rows stay two lines tall
  action: 'grid-area:action;justify-self:end;align-self:center;margin:-6px 0',
  hide: 'display:none',
};
export const LIST_MAX_PX = 640;

/** Columns the static phone layout covers (the widest table, the home's, has 8). */
export const LIST_MAX_COLS = 10;

/**
 * The list layout's cell placement for one table, as attributes on its wrapper: `data-l<n>="<slot>"` for column n.
 * The rules that read them are static CSS in app/globals.css (listModeStaticCss, between DT-LIST markers), so the
 * table needs no inline <style> (PR 5.9: the nonce CSP allows no un-nonced style element) and rows carry no per-cell
 * attribute. Slots are fixed strings from the code.
 * @param {string[]} slots @returns {Record<string, string>}
 */
export function listModeAttrs(slots) {
  if (slots.length > LIST_MAX_COLS) throw new Error(`listModeAttrs: more than ${LIST_MAX_COLS} columns`);
  /** @type {Record<string, string>} */
  const out = {};
  slots.forEach((slot, i) => {
    if (!SLOT_CSS[slot]) throw new Error(`listModeAttrs: unknown slot ${slot}`);
    out[`data-l${i + 1}`] = slot;
  });
  return out;
}

/** The static rules for listModeAttrs, exactly as app/globals.css holds them (test/a11y-sweep.test.js compares). */
export function listModeStaticCss() {
  const rules = [];
  for (const slot of Object.keys(SLOT_CSS)) {
    const sel = [];
    for (let n = 1; n <= LIST_MAX_COLS; n++) sel.push(`.dt-wrap[data-l${n}="${slot}"] td:nth-child(${n})`);
    rules.push(`  ${sel.join(',\n  ')} { ${SLOT_CSS[slot]}; }`);
  }
  return `@media (max-width: ${LIST_MAX_PX}px) {\n${rules.join('\n')}\n}`;
}
