// test/helpers/fixture-records.mjs — compute a market record hermetically from a captured live fixture
// (test/fixtures/*-live*.json: gamma events + CLOB mid/book/last). The global fetch is stubbed for the duration of
// the compute; any request the fixture does not hold throws. Used by the detail-view render smoke tests (PR 3.6).
import { readFileSync } from 'node:fs';
import { computeMarketRecord } from '../../lib/compute.mjs';

export const loadFixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'));

/** @param {{events: Record<string, unknown>, clob: Record<string, {mid: unknown, book: unknown, last: Record<string, unknown>}>}} fx */
export async function computeFromFixture(fx, slug) {
  const { mid, book, last } = fx.clob[slug];
  const orig = globalThis.fetch;
  const warn = console.warn;
  console.warn = () => {};
  globalThis.fetch = /** @type {typeof fetch} */ (
    /** @type {unknown} */ (
      async (url) => {
        const u = String(url);
        let body;
        if (u.startsWith('https://gamma-api.polymarket.com/events')) body = [fx.events[slug]];
        else if (u.endsWith('/midpoints')) body = mid;
        else if (u.endsWith('/prices')) body = book;
        else if (u.includes('/last-trade-price')) body = last[new URL(u).searchParams.get('token_id')] ?? { price: null };
        else throw new Error(`unexpected fetch ${u}`);
        return { ok: true, status: 200, statusText: 'OK', json: async () => body };
      }
    )
  );
  try {
    return (await computeMarketRecord({ id: slug, prior: null })).record;
  } finally {
    globalThis.fetch = orig;
    console.warn = warn;
  }
}
