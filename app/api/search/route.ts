// app/api/search/route.ts — Zone 3 search: proxy Polymarket's public gamma search
// server-side. Why a proxy (not a direct browser→gamma fetch): avoids browser CORS
// fragility, keeps the gamma URL/response shape out of the client, and normalizes the
// heavy event payload down to the few fields the overlay needs. Read-only, public data,
// no secrets, no auth — but it IS behind the app's middleware like every other route.
import { routeEvent } from '@/core/shapes/index.js';
import { internalErrorBody } from '@/lib/safe-error.mjs';
import { requestJson } from '@/lib/ingest/http.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GAMMA_SEARCH = 'https://gamma-api.polymarket.com/public-search';
const MIN_Q = 2;
const LIMIT = 8;

interface GammaTag { label?: string; forceShow?: boolean }
interface GammaEvent {
  slug?: string;
  title?: string;
  closed?: boolean;
  active?: boolean;
  volume?: number;
  markets?: Array<Record<string, unknown> & { question?: string }>;
  tags?: GammaTag[];
}
export type MarketType = 'binary' | 'survival' | 'bucket_pmf' | 'directional_touch' | 'categorical' | 'deadline_cdf' | 'unsupported';
export interface SearchResult {
  slug: string;
  title: string;
  closed: boolean;
  active: boolean;
  volume: number | null;
  type: MarketType | null; // classified server-side from markets[] (Enh 5 — distinguish before add)
  category: string | null; // first forceShow tag label (e.g. "Bitcoin")
}

/** Fine market shape of a search result, or null if unclassifiable. Uses the SAME router compute uses
 *  (the shape registry, core/shapes/index.js: the D37 ladder proof first, then the text-only shapes) on the full event the search
 *  payload carries (closed legs, rules and creation times included) — so the badge matches the page. A fresh
 *  proof, never the stored sticky one: a badge, not a record. */
function classify(e: GammaEvent): MarketType | null {
  if (!Array.isArray(e?.markets) || e.markets.length === 0) return null;
  try {
    return routeEvent(e, null, Date.now()).shape as MarketType;
  } catch {
    return null; // a leg with no parseable question etc. — don't guess
  }
}

/** First operator-promoted tag label, the result's category chip. */
function category(tags: GammaTag[] | undefined): string | null {
  const t = (tags ?? []).find((x) => x.forceShow && x.label) ?? (tags ?? [])[0];
  return t?.label ?? null;
}

export async function GET(req: Request): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const q = (params.get('q') ?? '').trim();
  const includeClosed = params.get('closed') === '1'; // finished markets are hidden unless asked for (D31)
  if (q.length < MIN_Q) return json({ results: [] });

  let events: GammaEvent[] = [];
  try {
    // the shared client (one User-Agent, gzip); interactive, so a shorter timeout and no retry
    const data: unknown = await requestJson((u: string, init: RequestInit) => fetch(u, init), 'gamma /public-search',
      `${GAMMA_SEARCH}?q=${encodeURIComponent(q)}&limit_per_type=${LIMIT}`, {}, { timeoutMs: 6000 });
    const ev = (data as { events?: unknown })?.events;
    events = Array.isArray(ev) ? (ev as GammaEvent[]) : [];
  } catch (e) {
    // upstream non-2xx / timeout / network / bad JSON — surface, don't pretend success
    return json({ results: [], ...internalErrorBody(e, 'search') }, 502);
  }

  const results: SearchResult[] = events
    .map((e) => ({
      slug: e.slug ?? '',
      title: e.title ?? '',
      closed: !!e.closed,
      active: !!e.active,
      volume: typeof e.volume === 'number' ? e.volume : null,
      type: classify(e),
      category: category(e.tags),
    }))
    .filter((r) => r.slug && r.title && (includeClosed || !r.closed))
    .slice(0, LIMIT);

  return json({ results });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
