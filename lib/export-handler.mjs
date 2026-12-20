// lib/export-handler.mjs — the CSV export route logic (PR 6.3), dependencies injected so node --test drives it with a
// fake auth, a fake read and a fake clock (the route files only wire the real ones).
//
// Order: session (401 JSON) → per-user rate limit (429 JSON + Retry-After) → read (500 JSON with a ref on a read error;
// nothing is streamed before the read succeeded) → 200 text/csv streamed. Every response is `Cache-Control: no-store`.
// The middleware answers 401 JSON for an unauthenticated /api/ path before this runs (lib/api-auth.mjs); the handler's
// own check is the second line, never the only one.
import { csvStream, csvFilename } from './csv.mjs';
import { internalErrorBody, safeError } from './safe-error.mjs';

export const EXPORT_RATE_LIMIT = 10;
export const EXPORT_RATE_WINDOW_MS = 60_000;

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

const json = (body, status, extra = {}) => new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });

/**
 * @param {{
 *   name: string,                                   // filename base and log context, e.g. 'opportunities'
 *   columns: readonly string[],
 *   getUserId: () => Promise<string | null>,        // the signed-in user's id (live getUser()), null without a session
 *   limiter: {take: (key: string) => {ok: boolean, retryAfterS?: number}},
 *   read: (ctx: {nowMs: number, origin: string}) => Promise<Iterable<unknown[]> | AsyncIterable<unknown[]>>,
 *   now?: () => number,
 *   log?: (...a: unknown[]) => void,
 * }} deps
 * @returns {(req: Request) => Promise<Response>}
 */
export function makeExportHandler({ name, columns, getUserId, limiter, read, now = Date.now, log = console.error }) {
  return async function GET(req) {
    let uid = null;
    try {
      uid = await getUserId();
    } catch (e) {
      // an auth-server failure is not "signed out": say so with a ref
      return json(internalErrorBody(e, `export ${name} auth`, log), 500);
    }
    if (!uid) return json({ error: 'unauthorized' }, 401);

    const gate = limiter.take(uid);
    if (!gate.ok) {
      const retry = String(gate.retryAfterS ?? 60);
      return json({ error: 'rate_limited', retryAfterS: Number(retry) }, 429, { 'retry-after': retry });
    }

    const nowMs = now();
    let rows;
    try {
      rows = await read({ nowMs, origin: new URL(req.url).origin });
    } catch (e) {
      return json(internalErrorBody(e, `export ${name}`, log), 500);
    }
    const body = csvStream(columns, rows, { onError: (e) => safeError(e, `export ${name} stream`, log) });
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${csvFilename(name, nowMs)}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  };
}
