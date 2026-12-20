// lib/csv.mjs — CSV writing for the exports (PR 6.3): RFC 4180 quoting, spreadsheet-formula injection guard, UTF-8
// streaming. Pure apart from the TextEncoder; no framework imports, so node --test drives it directly.
//
// Rules:
//  - a cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'` (OWASP "CSV injection"),
//    so a spreadsheet shows it as text instead of running it as a formula. Numbers are written by the exporter as JS
//    numbers and are never prefixed (a negative P&L stays a number); only STRINGS are guarded;
//  - a cell containing `"`, `,`, CR or LF is wrapped in double quotes with inner quotes doubled (RFC 4180 §2.5–2.7);
//  - records end with CRLF (RFC 4180 §2.1); null / undefined / non-finite numbers are empty cells (never "null", "NaN").

const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

/** One cell's text. @param {unknown} v */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  let s = String(v);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return NEEDS_QUOTES.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One record, CRLF-terminated. @param {readonly unknown[]} cells */
export function csvLine(cells) {
  return `${cells.map(csvCell).join(',')}\r\n`;
}

/**
 * A UTF-8 byte stream of `header` then every row `rows` yields (sync or async iterable of cell arrays), pulled lazily
 * one row per read. An error while iterating ERRORS the stream (the download fails visibly) after `onError` logs it;
 * it never ends the file early as if it were complete.
 * @param {readonly unknown[]} header
 * @param {Iterable<unknown[]> | AsyncIterable<unknown[]>} rows
 * @param {{onError?: (e: unknown) => void}} [opts]
 * @returns {ReadableStream<Uint8Array>}
 */
export function csvStream(header, rows, { onError = () => {} } = {}) {
  const enc = new TextEncoder();
  /** @type {any} */
  const src = rows;
  const it = typeof src[Symbol.asyncIterator] === 'function' ? src[Symbol.asyncIterator]() : src[Symbol.iterator]();
  let headerSent = false;
  return new ReadableStream({
    async pull(controller) {
      if (!headerSent) {
        headerSent = true;
        controller.enqueue(enc.encode(csvLine(header)));
        return;
      }
      try {
        const { value, done } = await it.next();
        if (done) controller.close();
        else controller.enqueue(enc.encode(csvLine(value)));
      } catch (e) {
        onError(e);
        controller.error(e);
      }
    },
    async cancel() {
      await it.return?.();
    },
  });
}

/** `<base>-YYYY-MM-DD.csv` for the UTC day of `nowMs`. @param {string} base @param {number} nowMs */
export function csvFilename(base, nowMs) {
  return `${base}-${new Date(nowMs).toISOString().slice(0, 10)}.csv`;
}
