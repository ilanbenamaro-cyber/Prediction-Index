// scripts/dry/egress-math.mjs — pure helpers for scripts/dry/measure-egress.mjs (no I/O, no env), so the
// read-only guard and the per-day projection are unit-tested hermetically (test/measure-egress.test.js).

const KIB = 1024, MIB = KIB * 1024, GIB = MIB * 1024;

/**
 * Throws unless the request is a read: GET/HEAD to anything, or POST to /rest/v1/rpc/<fn> for an allow-listed
 * read-only function. Everything else (POST to a table = insert/upsert, PATCH, PUT, DELETE, ...) is refused.
 * @param {string} method @param {string} url @param {string[]} [allowedRpc]
 */
export function assertReadOnly(method, url, allowedRpc = []) {
  const m = String(method ?? 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD') return;
  let path = '';
  try { path = new URL(url).pathname; } catch { /* fall through to refuse */ }
  const rpc = path.match(/^\/rest\/v1\/rpc\/([A-Za-z0-9_]+)$/);
  if (m === 'POST' && rpc && allowedRpc.includes(rpc[1])) return;
  throw new Error(`measure-egress READ-ONLY GUARD: refused ${m} ${path || url}`);
}

/** Rows in one PostgREST response from its Content-Range header ("0-999/*" -> 1000, "*\/0" -> 0). */
export function rowsFromContentRange(h) {
  const m = /^(\d+)-(\d+)\//.exec(String(h ?? ''));
  return m ? Number(m[2]) - Number(m[1]) + 1 : 0;
}

/**
 * Per-day projection. A result is { name, kind: 'cron'|'page', perDay, plain, gzip, error? }.
 * Cron calls are multiplied by perDay; page calls are reported per view. An errored call makes its section's
 * total (cron, or that page) a lower bound; `lowerBound` = any call errored.
 */
export function project(results) {
  const rows = results.map((r) => ({
    ...r,
    plainDay: r.kind === 'cron' ? (r.plain ?? 0) * r.perDay : 0,
    gzipDay: r.kind === 'cron' ? (r.gzip ?? 0) * r.perDay : 0,
  }));
  const cron = { plain: 0, gzip: 0, lowerBound: false };
  for (const r of rows) {
    cron.plain += r.plainDay; cron.gzip += r.gzipDay;
    if (r.kind === 'cron' && r.error) cron.lowerBound = true;
  }
  const pages = new Map(); // page group ("page.home") -> per-view bytes
  for (const r of rows.filter((x) => x.kind === 'page')) {
    const g = r.name.split('.').slice(0, 2).join('.');
    const p = pages.get(g) ?? { plain: 0, gzip: 0, lowerBound: false };
    p.plain += r.plain ?? 0; p.gzip += r.gzip ?? 0;
    if (r.error) p.lowerBound = true;
    pages.set(g, p);
  }
  return { rows, cron, pages, lowerBound: results.some((r) => r.error) };
}

export function fmtBytes(n) {
  if (n == null || !Number.isFinite(n)) return '-';
  if (n >= GIB) return `${(n / GIB).toFixed(2)} GiB`;
  if (n >= MIB) return `${(n / MIB).toFixed(2)} MiB`;
  if (n >= KIB) return `${(n / KIB).toFixed(1)} KiB`;
  return `${n} B`;
}

export const toMiB = (n) => n / MIB;
export const toGiB = (n) => n / GIB;
