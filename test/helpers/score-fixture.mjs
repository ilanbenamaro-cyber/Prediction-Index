// test/helpers/score-fixture.mjs — the randomized signal-record fixture shared by the score read equivalence tests
// (test/score-projection-equivalence.test.js, test/score-settled-first.test.js): fake PostgREST tables + gamma markets.
export const NOW = Date.parse('2026-12-18T12:00:00Z');
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const r6 = (x) => Math.round(x * 1e6) / 1e6;
export const hex = (n) => n.toString(16).padStart(16, '0');

/** A log with flicker (many events per signal), counted and never-counted signals, final / pending-exclusion /
 *  superseded live rows, anchor-less orphans, and markets final / void / open. */
export function fixture(seed, nEdges = 60, nCal = 40) {
  const R = rng(seed);
  const T = { edge_events: [], edge_anchors: [], calibration_events: [], calibration_anchors: [], signal_scores: [] };
  let seq = 0;
  let sid = 0;
  const markets = new Map();
  const market = (id) => {
    if (!markets.has(id)) {
      const roll = R();
      markets.set(
        id,
        roll < 0.5
          ? {
              id,
              closed: true,
              umaResolutionStatus: 'resolved',
              outcomes: '["Yes","No"]',
              outcomePrices: R() < 0.5 ? '["1","0"]' : '["0","1"]',
              closedTime: '2026-12-10 00:00:00+00',
            }
          : roll < 0.6
            ? {
                id,
                closed: true,
                umaResolutionStatus: 'resolved',
                outcomes: '["Yes","No"]',
                outcomePrices: '["0.5","0.5"]',
                closedTime: '2026-12-10 00:00:00+00',
              }
            : { id, closed: false },
      );
    }
    return id;
  };
  const scoreRow = (kind, signalId, basis, extra = {}) => ({
    id: ++sid,
    kind,
    signal_id: signalId,
    basis,
    event_seq: 1,
    status: 'scored',
    reason: null,
    legs: [{ marketId: 'x' }, { marketId: 'y' }],
    resolution_sha256: 'h',
    pnl: 1,
    supersedes: null,
    ...extra,
  });
  const liveFor = (kind, id) => {
    const roll = R();
    if (roll < 0.25)
      T.signal_scores.push(scoreRow(kind, id, R() < 0.5 ? 'qualified' : 'anchor')); // final
    else if (roll < 0.35)
      T.signal_scores.push(scoreRow(kind, id, 'anchor', { status: 'excluded', reason: 'owner', pnl: null, legs: [] })); // pending exclusion
    else if (roll < 0.4) {
      // superseded chain: tail is a legs-bearing exclusion
      const first = scoreRow(kind, id, 'qualified', { status: 'excluded', reason: 'r', pnl: null, legs: [] });
      T.signal_scores.push(first, scoreRow(kind, id, 'qualified', { status: 'excluded', reason: 'r', supersedes: first.id }));
    }
  };
  for (let i = 0; i < nEdges; i++) {
    const id = hex(0xe00000 + i);
    const legs = [0, 1].map((k) => ({ marketId: market(`m${i % 25}${k}`), token: `t${i}${k}`, side: k ? 'NO' : 'YES', question: `Q${i}${k}` }));
    const n = 1 + Math.floor(R() * 12);
    const counted = R();
    let first = null;
    for (let k = 0; k < n; k++) {
      const shares = r6(5 + R() * 100);
      const net = counted < 0.6 && R() < 0.5 ? r6(1 + R() * 4) : r6(R() * 0.9);
      const edge = {
        id,
        family: 'partition',
        eventId: `ev${i}`,
        eventSlug: `ev-${i}`,
        eventTitle: `Event ${i}`,
        legs,
        payout: 1,
        maxLevels: 2,
        shares,
        perShareCost: r6(0.9 + R() * 0.09),
        gross: r6(net + 0.1),
        net,
        netPerShare: r6(net / shares),
        annualized: null,
        daysToResolution: R() < 0.1 ? null : r6(R() * 30 - 10),
        minOrderShares: null,
        tradable: R() < 0.7,
        reason: null,
        booksSha256: `b${i}${k}`,
        booksUsed: legs.map(() => [{ price: 0.45, size: 200 }]),
        computedAt: new Date(NOW - (20 - k) * 86_400_000).toISOString(),
      };
      const kind = k === 0 || R() < 0.3 ? 'opened' : R() < 0.8 ? 'resized' : 'closed';
      T.edge_events.push({ seq: ++seq, edge_id: id, kind, at: edge.computedAt, edge, books: edge.booksUsed, books_sha256: edge.booksSha256 });
      if (kind === 'opened' && first === null) first = seq;
    }
    if (R() < 0.93) T.edge_anchors.push({ edge_id: id, opened_seq: first, per_share_cost: 0.9, shares: 10 });
    liveFor('edge', id);
  }
  for (let i = 0; i < nCal; i++) {
    const id = hex(0xc00000 + i);
    const n = 1 + Math.floor(R() * 15);
    let first = null;
    for (let k = 0; k < n; k++) {
      const shares = r6(5 + R() * 100);
      const ev = R() < 0.5 ? r6(0.02 + R() * 0.2) : r6(R() * 0.005);
      const signal = {
        id,
        kind: 'calibration',
        marketId: market(`cm${i % 20}`),
        eventId: null,
        question: `C${i}?`,
        slug: `c-${i}`,
        side: R() < 0.5 ? 'YES' : 'NO',
        token: `ct${i}`,
        category: 'sports',
        band: 2,
        horizon: 'H1',
        binKey: 'sports|2|H1',
        binsVersion: k < 3 ? 'v1' : 'v2',
        bin: { n: 10, k: 3, rate: 0.3, lo: 0.1, hi: 0.5, meanPrice: 0.2, direction: null },
        ask: 0.2,
        impliedYes: 0.2,
        shares,
        perShareCost: 0.2,
        perShareFee: 0.01,
        evPerShare: ev,
        netPerShare: ev,
        edgeAtBound: 0.01,
        daysToEnd: 2,
        endDate: R() < 0.1 ? null : new Date(NOW + (R() * 20 - 10) * 86_400_000).toISOString(),
        minOrderShares: null,
        tradable: R() < 0.7,
        reason: null,
        feeInfo: null,
        booksSha256: `c${i}${k}`,
        booksUsed: [[{ price: 0.2, size: 50 }]],
        computedAt: new Date(NOW - k * 3_600_000).toISOString(),
      };
      const kind = k === 0 || R() < 0.3 ? 'opened' : R() < 0.8 ? 'resized' : 'closed';
      T.calibration_events.push({
        seq: ++seq,
        signal_id: id,
        kind,
        reason: null,
        at: signal.computedAt,
        signal,
        books: signal.booksUsed,
        books_sha256: signal.booksSha256,
      });
      if (kind === 'opened' && first === null) first = seq;
    }
    T.calibration_anchors.push({ signal_id: id, opened_seq: first, per_share_cost: 0.2, shares: 10, bins_version: 'v1' });
    liveFor('calibration', id);
  }
  return { T, markets };
}
