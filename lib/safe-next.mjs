// lib/safe-next.mjs — the post-sign-in `next` target (FE P1-10). Pure, zero imports, client-safe.
//
// Middleware sends an unauthenticated deep link to `/login?next=<path+query>`; login and signup send the user back
// there after sign-in. `next` is attacker-controllable (anyone can mail a `/login?next=…` link), so it is accepted
// ONLY as a same-origin path. Everything else falls back:
//   • not a string, empty, or longer than MAX_NEXT;
//   • any layer (the raw value and each percent-decoded layer) that does not start with exactly one `/`, i.e.
//     absolute URLs (`https://evil`), schemes (`javascript:`), protocol-relative `//evil`, `/\evil` (browsers read
//     `\` as `/`), and encoded variants of all of these (`%2F%2Fevil`, `/%2F/evil`, `/%5Cevil`, double-encoded);
//   • a backslash or control character anywhere in any layer (URL parsers drop tab/newline: `/\t/evil` → `//evil`);
//   • any layer whose normalised form leaves the origin or starts with `//` (`/.//evil` normalises to `//evil`);
//   • a target on /login or /signup (no sign-in loops).
// The return value is the WHATWG-normalised `pathname + search + hash`, never the raw input.

export const MAX_NEXT = 2048;
const BASE = 'http://next.invalid';
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const AUTH_ROUTE = /^\/(login|signup)(\/|\?|#|$)/;
const MAX_DECODE_LAYERS = 4;

function layerIsSafe(s) {
  if (s[0] !== '/') return false;
  if (s[1] === '/' || s[1] === '\\') return false;
  if (s.includes('\\')) return false;
  if (CONTROL.test(s)) return false;
  let url;
  try {
    url = new URL(s, BASE);
  } catch {
    return false;
  }
  // dot segments can rebuild `//` (`/.//evil`, `/%2e/%2fevil` once decoded): the normalised path must stay single-slash
  return url.origin === BASE && url.pathname[1] !== '/' && url.pathname[1] !== '\\';
}

/** @param {unknown} raw @returns {string|null} the normalised same-origin path, or null when `raw` is not one */
export function sameOriginPath(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_NEXT) return null;
  let layer = raw;
  for (let i = 0; ; i++) {
    if (!layerIsSafe(layer)) return null;
    let decoded;
    try {
      decoded = decodeURIComponent(layer);
    } catch {
      break;
    } // a literal `%` (e.g. `?q=100%`): nothing more to decode
    if (decoded === layer) break;
    if (i >= MAX_DECODE_LAYERS) return null; // pathologically nested encoding
    layer = decoded;
  }
  let url;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  const out = url.pathname + url.search + url.hash;
  if (!layerIsSafe(out)) return null;
  if (AUTH_ROUTE.test(out)) return null;
  return out;
}

/** @param {unknown} raw @param {string} [fallback] @returns {string} a same-origin path, else `fallback` */
export function safeNext(raw, fallback = '/') {
  return sameOriginPath(raw) ?? fallback;
}

/** @param {string} pathname @param {string} [search] @returns {string|null}
 *  The `next` value middleware puts on the login redirect for an unauthenticated request, or null for none.
 *  `/` needs no `next` (it is the default); API paths get none (a JSON endpoint is not a page to land on);
 *  Next's internal `_rsc` cache-busting param is dropped. */
export function loginNextParam(pathname, search = '') {
  if (typeof pathname !== 'string' || pathname.startsWith('/api/') || pathname === '/api') return null;
  const params = new URLSearchParams(search);
  params.delete('_rsc');
  const qs = params.toString();
  if (pathname === '/' && !qs) return null;
  return sameOriginPath(pathname + (qs ? `?${qs}` : ''));
}
