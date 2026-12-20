// scripts/operator-env.mjs — target resolution + client factory for every operator script and gate.
//
// resolveTarget(argv): which Supabase project (dev shell env, or --prod via .env.prod) + the public link base.
// It refuses the two clear mismatch signatures (--prod with a localhost link; dev with a non-localhost link),
// so a minted invite code can never carry a link to the WRONG environment.
//
// operatorClients(argv, { mode }) — the ONLY way a gate gets a Supabase client (CQ P1-10, test/read-only-gates):
//   mode 'read'      (gates, dry runs): ALWAYS read-only (lib/read-only-client.mjs, client + transport guard);
//                    `--apply` is refused (exit 2): a gate has nothing to apply.
//   mode 'apply'     (operator mutations with a dry run): read-only UNLESS `--apply` is passed, so a dry run is
//                    read-only by construction, not by convention.
//   mode 'dev-write' (fixture gates that create + clean up rows): raw clients on dev; a prod target (--prod, or a
//                    URL that is the prod project) gets read-only clients if `prodReadOnly`, else exit 2.
// assertDevTarget(url): for dev-only fixture scripts that build their own clients from the shell env: exit 2 when
// the URL is the prod project.
//
// Two targets:
//   default  → dev, from the shell env (same pattern as every verify script):
//              SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, link base from
//              PUBLIC_APP_URL (default http://localhost:3000).
//   --prod   → reads .env.prod (gitignored; operator-created, never committed):
//              PROD_SUPABASE_URL, PROD_SUPABASE_SERVICE_ROLE_KEY,
//              PROD_PUBLIC_APP_URL (all three required — fail loudly otherwise).

import { readFileSync, existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { createReadOnlyClient, readOnlyFetch } from '../lib/read-only-client.mjs';

/** Minimal KEY=VALUE parser (comments/blank lines skipped, optional `export `/quotes). */
function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.replace(/^export\s+/, '').match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

const die = (msg) => { console.error(msg); process.exit(2); };

/**
 * Resolve which Supabase project this mint targets + the public link base.
 * Returns { rest, url, serviceKey, appUrl, banner } — `rest` is argv minus --prod.
 */
export function resolveTarget(argv) {
  const prod = argv.includes('--prod');
  const rest = argv.filter((a) => a !== '--prod');
  let url, serviceKey, appUrl, label;

  if (prod) {
    if (!existsSync('.env.prod')) {
      die('--prod: no .env.prod found (run from the repo root). Create it (gitignored) with:\n'
        + '  PROD_SUPABASE_URL=https://<prod-ref>.supabase.co\n'
        + '  PROD_SUPABASE_SERVICE_ROLE_KEY=<prod service-role key>\n'
        + '  PROD_PUBLIC_APP_URL=https://<your deployed app domain>');
    }
    const env = parseEnvFile(readFileSync('.env.prod', 'utf8'));
    url = env.PROD_SUPABASE_URL; serviceKey = env.PROD_SUPABASE_SERVICE_ROLE_KEY;
    appUrl = env.PROD_PUBLIC_APP_URL;
    const missing = ['PROD_SUPABASE_URL', 'PROD_SUPABASE_SERVICE_ROLE_KEY', 'PROD_PUBLIC_APP_URL']
      .filter((k) => !env[k]);
    if (missing.length) die(`--prod: .env.prod is missing: ${missing.join(', ')}`);
    label = 'PROD (.env.prod)';
  } else {
    url = process.env.SUPABASE_URL; serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    appUrl = process.env.PUBLIC_APP_URL || 'http://localhost:3000';
    if (!url || !serviceKey) {
      die('Set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in the shell (dev), or use --prod with .env.prod.');
    }
    label = 'DEV (shell env)';
  }

  appUrl = appUrl.replace(/\/$/, '');
  const isLocalLink = /^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/.test(appUrl);
  // mismatch guard: a code is only as good as the link it ships in
  if (prod && isLocalLink) {
    die(`refusing: --prod would print a LOCALHOST link (${appUrl}) — set PROD_PUBLIC_APP_URL in .env.prod.`);
  }
  if (!prod && !isLocalLink) {
    die(`refusing: dev-targeted mint would print a NON-localhost link (${appUrl}) — a code minted on `
      + `dev is useless at that domain. Use --prod for prod, or unset PUBLIC_APP_URL for local links.`);
  }

  let ref;
  try { ref = new URL(url).hostname.split('.')[0]; }
  catch { die(`invalid Supabase URL for this target: "${url}"`); }
  return { rest, url, serviceKey, appUrl, banner: `Target: ${label} · project ${ref} · links → ${appUrl}` };
}

/** Prod project ref (CONTEXT.md: prod ref). */
export const PROD_REF = 'pcmdavmstcwxjpmpmhce';

const normUrl = (u) => String(u ?? '').trim().replace(/\/+$/, '').toLowerCase();
function hostOf(u) {
  try { return new URL(String(u)).hostname.toLowerCase(); } catch { return ''; }
}

/** PROD_SUPABASE_URL from .env.prod, or null (no file / no key). */
export function prodUrlFromEnvFile(file = '.env.prod') {
  if (!existsSync(file)) return null;
  return parseEnvFile(readFileSync(file, 'utf8')).PROD_SUPABASE_URL ?? null;
}

/**
 * Is this target the prod project? ON when --prod is passed, OR the URL's host starts with the prod ref, OR the
 * URL equals PROD_SUPABASE_URL from .env.prod. Pure.
 * @param {{argv?: string[], url?: string, prodUrl?: string | null}} a
 * @returns {{readOnly: boolean, reason: string | null}}
 */
export function isProdTarget({ argv = [], url, prodUrl = null }) {
  if (argv.includes('--prod')) return { readOnly: true, reason: '--prod flag' };
  if (hostOf(url).startsWith(PROD_REF)) return { readOnly: true, reason: `URL host matches the prod ref ${PROD_REF}` };
  if (prodUrl && url && normUrl(url) === normUrl(prodUrl)) return { readOnly: true, reason: 'URL equals PROD_SUPABASE_URL from .env.prod' };
  return { readOnly: false, reason: null };
}

/** Dev-only fixture scripts: exit 2 (not run) when `url` is the prod project. */
export function assertDevTarget(url, label = 'script') {
  const t = isProdTarget({ argv: process.argv.slice(2), url, prodUrl: prodUrlFromEnvFile() });
  if (t.readOnly) die(`[${label}] NOT RUN: dev-only (it writes fixture rows) and the target is prod (${t.reason}).`);
}

/** PROD_SUPABASE_ANON_KEY (--prod, from .env.prod) or NEXT_PUBLIC_SUPABASE_ANON_KEY (dev shell env). */
function anonKeyFor(prod) {
  if (!prod) return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!existsSync('.env.prod')) return undefined;
  return parseEnvFile(readFileSync('.env.prod', 'utf8')).PROD_SUPABASE_ANON_KEY;
}

const MODES = ['read', 'apply', 'dev-write'];

/**
 * Pure decision: does this run get read-only clients? Exported for the tests.
 * @returns {{ readOnly: boolean, refuse: string | null, reason: string }}
 */
export function clientPolicy({ mode, apply, prodTarget, prodReadOnly = false }) {
  if (!MODES.includes(mode)) throw new Error(`operatorClients: unknown mode "${mode}"`);
  if (mode === 'read') {
    if (apply) return { readOnly: true, refuse: 'this gate is read-only; --apply is not a flag it takes', reason: '' };
    return { readOnly: true, refuse: null, reason: 'read-only gate' };
  }
  if (mode === 'apply') {
    return apply ? { readOnly: false, refuse: null, reason: '--apply: WRITES ENABLED' }
      : { readOnly: true, refuse: null, reason: 'dry run (no --apply)' };
  }
  // dev-write
  if (apply) return { readOnly: true, refuse: 'this gate takes no --apply', reason: '' };
  if (!prodTarget) return { readOnly: false, refuse: null, reason: 'dev target: fixture writes enabled' };
  if (prodReadOnly) return { readOnly: true, refuse: null, reason: 'prod target: read-only' };
  return { readOnly: true, refuse: 'dev-only (it writes fixture rows) and the target is prod', reason: '' };
}

/**
 * Resolve the target and build its clients under the mode's policy.
 * @param {string[]} argv
 * @param {{ mode?: 'read'|'apply'|'dev-write', allowRpc?: string[], anon?: boolean, fetch?: typeof fetch,
 *           prodReadOnly?: boolean, label?: string, options?: object }} [o]
 * @returns {{ rest: string[], url: string, banner: string, apply: boolean, readOnly: boolean, reason: string,
 *             prod: boolean, sr: any, anon: any | null, anonKey: string | undefined,
 *             restGet: (path: string) => Promise<Response> }}
 */
export function operatorClients(argv, { mode = 'read', allowRpc = [], anon = false, fetch, prodReadOnly = false, label = 'gate', options = {} } = {}) {
  const apply = argv.includes('--apply');
  const target = resolveTarget(argv); // rest keeps --apply (scripts that parse their own flags see it)
  const prod = argv.includes('--prod');
  const prodTarget = isProdTarget({ argv, url: target.url, prodUrl: prodUrlFromEnvFile() });
  const policy = clientPolicy({ mode, apply, prodTarget: prodTarget.readOnly, prodReadOnly });
  if (policy.refuse) die(`[${label}] NOT RUN: ${policy.refuse}.`);
  const reason = policy.readOnly && prodTarget.readOnly && mode !== 'read' ? `${policy.reason} (${prodTarget.reason})` : policy.reason;
  const base = { auth: { persistSession: false, autoRefreshToken: false }, ...options };
  if (fetch) base.global = { ...(base.global ?? {}), fetch };
  const make = (key) => (policy.readOnly
    ? createReadOnlyClient(createClient, target.url, key, base, { allowRpc, label })
    : createClient(target.url, key, base));
  const anonKey = anon ? anonKeyFor(prod) : undefined;
  // a GET on the PostgREST root (/rest/v1/…) with the service key, through the read-only transport guard — e.g.
  // the OpenAPI document, which lists exposed functions without calling them. Always guarded, every mode.
  const restGet = (path) => readOnlyFetch(fetch ?? globalThis.fetch, { label })(`${target.url.replace(/\/+$/, '')}/rest/v1${path}`,
    { method: 'GET', headers: { apikey: target.serviceKey, authorization: `Bearer ${target.serviceKey}` } });
  return {
    restGet,
    rest: target.rest, url: target.url, apply, readOnly: policy.readOnly, reason, prod,
    banner: `${target.banner} · ${policy.readOnly ? `READ-ONLY (${reason}${allowRpc.length ? `; rpc: ${allowRpc.join(', ')}` : ''})` : reason}`,
    sr: make(target.serviceKey),
    anon: anon && anonKey ? make(anonKey) : null,
    anonKey,
  };
}
