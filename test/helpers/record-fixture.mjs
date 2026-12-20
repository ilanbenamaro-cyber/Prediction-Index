// test/helpers/record-fixture.mjs — a seeded signal-record world as PostgREST tables (edge/calibration events +
// anchors, signal_scores with legs, chains, anchors-then-qualified, exclusions) for the /track-record read tests.
// Also the fake record_counts() RPC (the JS reference over the raw tables) and the display rows the scorer would write.
import { buildDisplay, recordCounts } from '../../lib/record-display.mjs';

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
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const hex = (n) => n.toString(16).padStart(16, '0');
const pick = (R, xs) => xs[Math.floor(R() * xs.length)];

/** @returns {{T: Record<string, any[]>}} */
export function recordWorld(seed, { nEdges = 50, nCal = 40 } = {}) {
  const R = rng(seed);
  const T = { edge_events: [], edge_anchors: [], calibration_events: [], calibration_anchors: [], signal_scores: [] };
  let seq = 0;
  let sid = 0;
  const closed = (d) => `2026-12-${String(d).padStart(2, '0')} 10:00:00+00`;
  const score = (kind, signalId, basis, eventSeq, extra = {}) => {
    const row = {
      id: ++sid,
      kind,
      signal_id: signalId,
      basis,
      event_seq: eventSeq,
      status: 'scored',
      reason: null,
      legs: [],
      resolution_sha256: 'ab'.repeat(32),
      shares: String(r6(10 + R() * 90)),
      cost: '9.5',
      fees: '0.1',
      paid: '10',
      pnl: String(r6(R() * 4 - 1)),
      ret: String(r6(R() * 0.4 - 0.1)),
      promised_met: null,
      won: null,
      scored_at: new Date(Date.parse('2026-12-01T00:00:00Z') + sid * 3_600_000).toISOString(),
      supersedes: null,
      ...extra,
    };
    T.signal_scores.push(row);
    return row;
  };
  const scoreFor = (kind, id, basis, ev, legsOf) => {
    const roll = R();
    const legs = legsOf();
    if (roll < 0.12)
      return score(kind, id, basis, ev, {
        status: 'void',
        reason: 'not_clean_outcome',
        legs,
        pnl: null,
        ret: null,
        paid: null,
        cost: null,
        fees: null,
        shares: null,
      });
    if (roll < 0.2)
      return score(kind, id, basis, ev, {
        status: 'excluded',
        reason: pick(R, ['owner', 'classifier bug']),
        legs: [],
        pnl: null,
        ret: null,
        paid: null,
        cost: null,
        fees: null,
        shares: null,
      });
    const won = R() < 0.6;
    const row = score(kind, id, basis, ev, { legs, won: kind === 'calibration' ? won : null, promised_met: kind === 'edge' ? won : null });
    if (R() < 0.1) {
      // a correction chain: the original stays as history
      score(kind, id, basis, ev, { status: 'excluded', reason: 'owner', legs, supersedes: row.id, pnl: row.pnl, ret: row.ret });
    }
    return row;
  };
  for (let i = 0; i < nEdges; i++) {
    const id = hex(0xe00000 + i);
    const legs = [0, 1].map((k) => ({ marketId: `m${i}${k}`, token: `t${i}${k}`, side: k ? 'NO' : 'YES', question: R() < 0.1 ? null : `Q${i}-${k}?` }));
    const n = 1 + Math.floor(R() * 8);
    const countedMode = R();
    const evs = [];
    for (let k = 0; k < n; k++) {
      const net = countedMode < 0.6 && R() < 0.5 ? r6(1 + R() * 4) : r6(R() * 0.9);
      const edge = {
        id,
        family: R() < 0.1 ? null : pick(R, ['partition', 'threshold', 'exclusive']),
        eventTitle: R() < 0.15 ? '' : `Event ${i}`,
        legs,
        payout: 1,
        shares: r6(5 + R() * 100),
        perShareCost: 0.95,
        gross: r6(net + 0.1),
        net,
        tradable: R() < 0.75,
        booksSha256: R() < 0.1 ? null : `b${i}${k}`,
        booksUsed: legs.map(() => [{ price: 0.45, size: 200 }]),
        computedAt: new Date(Date.parse('2026-11-20T00:00:00Z') + k * 3_600_000).toISOString(),
        daysToResolution: 3,
      };
      const kind = k === 0 || R() < 0.4 ? 'opened' : R() < 0.8 ? 'resized' : 'closed';
      T.edge_events.push({ seq: ++seq, edge_id: id, kind, at: edge.computedAt, edge });
      evs.push({ seq, kind, edge });
    }
    const opened = evs.find((e) => e.kind === 'opened');
    if (R() < 0.95) T.edge_anchors.push({ edge_id: id, opened_seq: opened.seq });
    const q = evs.find((e) => e.kind !== 'closed' && e.edge.tradable === true && e.edge.net >= 1);
    const roll = R();
    const legsOf = () => legs.map((l, k) => ({ marketId: l.marketId, token: l.token, side: l.side, won: R() < 0.5, closedTime: closed(2 + ((i + k) % 20)) }));
    if (q && roll < 0.55) scoreFor('edge', id, 'qualified', q.seq, legsOf);
    else if (!q && roll < 0.5) scoreFor('edge', id, 'anchor', opened.seq, legsOf);
    else if (q && roll < 0.65) scoreFor('edge', id, 'anchor', opened.seq, legsOf); // anchor row, signal later qualified
  }
  for (let i = 0; i < nCal; i++) {
    const id = hex(0xc00000 + i);
    const n = 1 + Math.floor(R() * 8);
    const evs = [];
    for (let k = 0; k < n; k++) {
      const ev = R() < 0.5 ? r6(0.02 + R() * 0.2) : r6(R() * 0.005);
      const signal = {
        kind: 'calibration',
        id,
        marketId: `cm${i}`,
        question: R() < 0.1 ? '  ' : `C${i}?`,
        side: R() < 0.5 ? 'YES' : 'NO',
        token: `ct${i}`,
        binKey: R() < 0.1 ? null : pick(R, ['sports|2|H1', 'politics|1|H2']),
        binsVersion: k < 3 ? 'v1' : 'v2',
        bin: R() < 0.1 ? null : { n: 10, k: 3, rate: 0.3, lo: R() < 0.2 ? null : 0.1, hi: 0.5, meanPrice: 0.2 },
        shares: r6(5 + R() * 100),
        perShareCost: 0.2,
        perShareFee: 0.01,
        evPerShare: ev,
        tradable: R() < 0.75,
        booksSha256: `c${i}${k}`,
        booksUsed: [[{ price: 0.2, size: 50 }]],
        endDate: '2026-12-10T00:00:00Z',
      };
      const kind = k === 0 || R() < 0.4 ? 'opened' : R() < 0.8 ? 'resized' : 'closed';
      T.calibration_events.push({ seq: ++seq, signal_id: id, kind, at: '2026-11-20T00:00:00Z', signal });
      evs.push({ seq, kind, signal });
    }
    const opened = evs.find((e) => e.kind === 'opened');
    T.calibration_anchors.push({ signal_id: id, opened_seq: opened.seq });
    const q = evs.find((e) => e.kind !== 'closed' && e.signal.tradable === true && e.signal.evPerShare * e.signal.shares >= 1);
    const roll = R();
    const legsOf = () => [
      {
        marketId: `cm${i}`,
        token: `ct${i}`,
        side: R() < 0.9 ? (q?.signal.side ?? 'YES') : undefined,
        won: R() < 0.5,
        closedTime: R() < 0.1 ? 'garbage' : closed(3 + (i % 20)),
      },
    ];
    if (q && roll < 0.6) scoreFor('calibration', id, 'qualified', q.seq, legsOf);
    else if (!q && roll < 0.5) scoreFor('calibration', id, 'anchor', opened.seq, legsOf);
  }
  return { T };
}

/** The opened/resized logs of raw tables, as readSignalLogs groups them (payload = the whole stored jsonb). */
export function logsOf(T) {
  const by = new Map();
  for (const [kind, table, idCol, col] of [
    ['edge', 'edge_events', 'edge_id', 'edge'],
    ['calibration', 'calibration_events', 'signal_id', 'signal'],
  ]) {
    for (const e of T[table]) {
      if (e.kind === 'closed') continue;
      const key = `${kind}|${e[idCol]}`;
      if (!by.has(key)) by.set(key, { kind, signalId: e[idCol], events: [], anchorSeq: null });
      by.get(key).events.push({ seq: e.seq, kind: e.kind, payload: e[col] });
    }
  }
  for (const l of by.values()) l.events.sort((a, b) => a.seq - b.seq);
  return [...by.values()];
}

/** The display rows the scorer / back-fill would write for every score row. */
export function displayRowsOf(T) {
  const payload = new Map([...T.edge_events.map((e) => [`edge|${e.seq}`, e.edge]), ...T.calibration_events.map((e) => [`calibration|${e.seq}`, e.signal])]);
  return T.signal_scores.map((r) => ({ score_id: r.id, display: buildDisplay(r, payload.get(`${r.kind}|${r.event_seq}`)) }));
}

/** fake-postgrest rpcs: record_counts() computed by the JS reference over the raw tables (the SQL's twin). */
export const recordRpcs = {
  record_counts: (T) => {
    const c = recordCounts(logsOf(T), T.signal_scores, new Set((T.signal_score_display ?? []).map((d) => Number(d.score_id))));
    return [
      {
        edge_open: c.edgeOpen,
        calibration_open: c.calibrationOpen,
        not_counted_logged: c.notCountedLogged,
        missing_display: c.missingDisplay,
        counted_anchor_keys: c.countedAnchorKeys,
      },
    ];
  },
};
