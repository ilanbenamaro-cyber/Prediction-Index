// scripts/dry/fee-worst-case-dry.mjs — READ-ONLY dry run for PR 4.2 (worst of two fee models, owner item O4).
//
//   node scripts/dry/fee-worst-case-dry.mjs [--prod]
//
// Reads the current edges (edges_current) and calibration signals (calibration_current), fetches each leg's live
// book (CLOB GET /book) and fee schedule (gamma GET /markets), and re-prices every row on the live books under the
// pre-4.2 rule (USDC fee only), the served 4.2 rule (worst of two fee models at top-up sizing: each leg bought
// 1/(1 − shareFee) over so it still delivers the basket if the fee is taken in shares) and, as a cross-check only,
// the equal-share worst of two. Prints how many rows tradable under the old rule stay tradable, at what net.
// See notes/2026-12-fee-model-active.md. Writes nothing anywhere.
// Exit (D19): 0 ran · 1 failure.

import { operatorClients } from '../operator-env.mjs';
import { normalizeAsks, walkBasket, walkBasketTopUp } from '../../core/edges/book.js';
import { walkSide } from '../../core/calibration/signal.js';
import { feeFnFromSchedule } from '../../lib/ingest/fees.mjs';

const UA = { 'User-Agent': 'prediction-index/1.0 (fee-worst-case-dry)', Accept: 'application/json' };
const r6 = (x) => Math.round(x * 1e6) / 1e6;

async function getJson(url) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: UA });
    if (r.ok) return r.json();
    if (r.status === 404) return null;
    await new Promise((res) => setTimeout(res, 500 * (i + 1)));
  }
  throw new Error(`GET ${url} failed`);
}
async function pool(items, n, fn) {
  const out = new Map();
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) {
        const it = items[i++];
        out.set(it, await fn(it));
      }
    }),
  );
  return out;
}

const { banner, sr } = operatorClients(process.argv.slice(2), { label: 'fee-worst-case-dry' });
console.log(`[fee-worst-case-dry] ${banner}`);

async function main() {
  const { data: edgeRows, error: e1 } = await sr.from('edges_current').select('id,edge').order('id');
  if (e1) throw new Error(`edges_current: ${e1.message}`);
  const { data: sigRows, error: e2 } = await sr.from('calibration_current').select('id,signal').order('id');
  if (e2) throw new Error(`calibration_current: ${e2.message}`);
  const edges = edgeRows.map((r) => r.edge),
    signals = sigRows.map((r) => r.signal);

  const marketIds = [...new Set(edges.flatMap((e) => e.legs.map((l) => String(l.marketId))))];
  const tokens = [...new Set([...edges.flatMap((e) => e.legs.map((l) => l.token)), ...signals.map((s) => s.token)])];
  const markets = await pool(marketIds, 8, (id) => getJson(`https://gamma-api.polymarket.com/markets/${id}`));
  const books = await pool(tokens, 8, (t) => getJson(`https://clob.polymarket.com/book?token_id=${t}`));

  // ── guaranteed edges: old rule vs the served 4.2 rule (top-up) vs the equal-share cross-check ──
  const er = { rows: edges.length, storedTradable: 0, feeKnown: 0, noBook: 0, feeEnabledLegs: 0, old: 0, topUp: 0, equal: 0, rows2: [] };
  for (const e of edges) {
    if (e.tradable) er.storedTradable++;
    const fns = e.legs.map((l) => {
      const m = markets.get(String(l.marketId));
      return m ? feeFnFromSchedule({ feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule }) : null;
    });
    if (fns.some((f) => typeof f !== 'function')) continue;
    er.feeKnown++;
    er.feeEnabledLegs += e.legs.filter((l) => markets.get(String(l.marketId))?.feesEnabled === true).length;
    const ls = e.legs.map((l) => normalizeAsks(books.get(l.token)));
    if (ls.some((l) => !l)) {
      er.noBook++;
      continue;
    }
    const oldW = walkBasket(ls, e.payout, fns);
    const eqW = walkBasket(ls, e.payout, fns, undefined, { worstOfTwo: true });
    const tuW = walkBasketTopUp(ls, e.payout, fns);
    // non-fee reasons are taken from the stored row (deadline verdict, end date, min order are not book facts)
    const otherReason = e.reason && e.reason !== 'net_not_positive';
    const ok = (w) => !!w && w.gross > 0 && w.net > 0 && !otherReason;
    if (ok(oldW)) er.old++;
    if (ok(tuW)) er.topUp++;
    if (ok(eqW)) er.equal++;
    if (ok(oldW))
      er.rows2.push({
        id: e.id,
        title: e.eventTitle ?? e.legs[0].question,
        legs: e.legs.map((l, i) => `${l.side}@${ls[i][0].price}`).join(' + '),
        old: oldW.net,
        equal: eqW?.net ?? null,
        topUp: tuW?.net ?? null,
        topUpShares: tuW?.shares ?? null,
        legShares: tuW?.legShares ?? null,
        topUpOk: ok(tuW),
        equalOk: ok(eqW),
      });
  }

  // ── calibration signals ──
  const sr2 = { rows: signals.length, storedTradable: 0, oldLive: 0, newLive: 0, flips: [], gone: 0 };
  for (const s of signals) {
    if (s.tradable) sr2.storedTradable++;
    const feeFn = feeFnFromSchedule(s.feeInfo);
    const ladder = normalizeAsks(books.get(s.token));
    if (typeof feeFn !== 'function' || !ladder) {
      sr2.gone++;
      continue;
    }
    const args = { ladder, side: s.side, band: s.band, bin: s.bin, feeFn };
    const o = walkSide(args),
      n = walkSide({ ...args, topUp: true });
    const minOk = (w) => !(s.minOrderShares != null && w.shares < s.minOrderShares);
    const oldOk = !!o && minOk(o),
      newOk = !!n && minOk(n);
    if (oldOk) sr2.oldLive++;
    if (newOk) sr2.newLive++;
    if (oldOk && !newOk)
      sr2.flips.push({ id: s.id, side: s.side, ask: ladder[0].price, q: s.question, rate: s.feeInfo?.feeSchedule?.rate, evOld: o.evPerShare });
  }

  console.log('\nGUARANTEED EDGES (edges_current, re-priced on live books)');
  console.log(
    `  rows ${er.rows} · stored tradable ${er.storedTradable} · fee known now ${er.feeKnown} (fee-enabled legs ${er.feeEnabledLegs}) · leg without a live ask ${er.noBook}`,
  );
  console.log(`  tradable on live books: old rule ${er.old} · 4.2 top-up (served) ${er.topUp} · equal-share cross-check ${er.equal}`);
  for (const r of er.rows2)
    console.log(
      `    ${r.topUpOk ? 'keeps' : 'FLIPS'} ${r.id} "${String(r.title).slice(0, 50)}" ${r.legs} · net old ${r.old} → top-up ${r.topUp} (${r.topUpShares} sh held, buy ${r.legShares?.join(' / ')}) · equal-share ${r.equal}${r.equalOk ? '' : ' (untradable)'}`,
    );
  console.log('\nCALIBRATION SIGNALS (calibration_current, re-walked on live books with the stored bin + feeInfo)');
  console.log(`  rows ${sr2.rows} · stored tradable ${sr2.storedTradable} · no live ask / fee ${sr2.gone}`);
  console.log(`  signal on live books: old rule ${sr2.oldLive} → 4.2 top-up ${sr2.newLive} (flips ${sr2.flips.length})`);
  for (const f of sr2.flips.slice(0, 10)) console.log(`    flip ${f.id} ${f.side}@${f.ask} rate ${f.rate} old EV ${f.evOld} "${String(f.q).slice(0, 60)}"`);
  return 0;
}

main().then(
  (c) => process.exit(c),
  (e) => {
    console.error(`[fee-worst-case-dry] FAIL ${e.message}`);
    process.exit(1);
  },
);
