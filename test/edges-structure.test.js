import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyEventStructure, sameRules } from '../core/edges/structure.js';

let n = 0;
function mk(question, over = {}) {
  n += 1;
  return {
    id: `m${n}`, question, description: 'generic', resolutionSource: 'https://src.example',
    active: true, closed: false, acceptingOrders: true, endDate: '2026-12-31T00:00:00Z',
    clobTokenIds: JSON.stringify([`y${n}`, `n${n}`]), outcomes: '["Yes","No"]', ...over,
  };
}
const ev = (markets, extra = {}) => ({ id: 'e1', slug: 's', title: 't', negRisk: false, markets, ...extra });
const dl = (d) => `Resolves YES if X happens by ${d}. Otherwise NO.`;

const deadlineEvent = () => ev([
  mk('Will X happen by December 31, 2026?', { description: dl('December 31, 2026') }),
  mk('Will X happen by March 31, 2026?', { description: dl('March 31, 2026') }),
  mk('Will X happen by June 30, 2026?', { description: dl('June 30, 2026') }),
]);

test('deadline board → family deadline, legs sorted by deadline', () => {
  const s = classifyEventStructure(deadlineEvent());
  assert.equal(s.family, 'deadline');
  assert.equal(s.eventId, 'e1');
  const keys = s.legs.map((l) => l.key);
  assert.ok(keys.every((k, i) => i === 0 || k > keys[i - 1]));
  assert.equal(s.legs[0].question, 'Will X happen by March 31, 2026?');
  assert.match(s.legs[0].yesToken, /^y/);
  assert.match(s.legs[0].noToken, /^n/);
});

test('contradicting prices do not change the verdict (classifier is text-only)', () => {
  const e = deadlineEvent();
  const a = classifyEventStructure(e);
  e.markets.forEach((m, i) => { m.outcomePrices = JSON.stringify([i === 0 ? '0.9' : '0.1', '0.5']); });
  assert.deepEqual(classifyEventStructure(e), a);
});

const thr = (word, vals) => ev(vals.map((v) => mk(`Will BTC be ${word} $${v.toLocaleString('en-US')} on Dec 31?`,
  { description: `Resolves YES if BTC is ${word} $${v.toLocaleString('en-US')} on Dec 31, 2026.` })));

test('threshold above', () => {
  const s = classifyEventStructure(thr('above', [120000, 100000, 110000]));
  assert.equal(s.family, 'threshold');
  assert.equal(s.direction, 'above');
  assert.deepEqual(s.legs.map((l) => l.key), [100000, 110000, 120000]);
});

test('threshold below', () => {
  const s = classifyEventStructure(thr('below', [90000, 80000, 70000]));
  assert.equal(s.family, 'threshold');
  assert.equal(s.direction, 'below');
  assert.deepEqual(s.legs.map((l) => l.key), [70000, 80000, 90000]);
});

const board = (qs) => ev(qs.map((q) => mk(q, { description: 'Touch/level rules.' })));

test('touch / marker-less / mixed-direction boards are NOT threshold (live wording)', () => {
  const boards = {
    gold: ['Will Gold (XAUUSD) hit (LOW) $3,300 in December?', 'Will Gold (XAUUSD) hit (LOW) $3,600 in December?'],
    meta: ['Will META hit (LOW) $590 Week of November 30?', 'Will META hit (LOW) $650 Week of November 30?'],
    high: ['Will Gold (XAUUSD) hit (HIGH) $4,500 in December?', 'Will Gold (XAUUSD) hit (HIGH) $4,800 in December?'],
    reach: ['Will Bitcoin reach $110,000 in December?', 'Will Bitcoin reach $120,000 in December?'],
    hit: ['Will Bitcoin hit $110,000 in December?', 'Will Bitcoin hit $120,000 in December?'],
    mixed: ['Will BTC be above $100,000 on Dec 31?', 'Will BTC be below $90,000 on Dec 31?'],
  };
  for (const [name, qs] of Object.entries(boards)) {
    assert.equal(classifyEventStructure(board(qs)), null, name);
  }
});

test('"at least $X" ladder → threshold above', () => {
  const s = classifyEventStructure(board(['Will BTC be at least $100,000 on Dec 31?', 'Will BTC be at least $110,000 on Dec 31?']));
  assert.equal(s.family, 'threshold');
  assert.equal(s.direction, 'above');
});

test('direction words the parser does not share → right direction or null, never opposite', () => {
  const cases = [
    ['at most', 'below'], ['lower than', 'below'], ['or lower', 'below'], ['or less', 'below'],
    ['more than', 'above'], ['over', 'above'], ['higher than', 'above'], ['or higher', 'above'],
  ];
  for (const [w, want] of cases) {
    const lead = /^or /.test(w) ? '' : `${w} `;
    const tail = /^or /.test(w) ? ` ${w}` : '';
    const s = classifyEventStructure(board([
      `Will BTC close ${lead}$100,000${tail} on Dec 31?`, `Will BTC close ${lead}$110,000${tail} on Dec 31?`]));
    assert.ok(s === null || s.direction === want, `${w}: got ${s && s.direction}`);
  }
  for (const q of ['Will the underlying index be above $%d?', 'Will Thunder Inc close above $%d?']) {
    const s = classifyEventStructure(board([q.replace('%d', '100'), q.replace('%d', '110')]));
    assert.ok(s === null || s.direction === 'above', q);
  }
});

test('"cross above" board → null', () => {
  assert.equal(classifyEventStructure(board(['Will BTC cross above $100,000 in December?', 'Will BTC cross above $110,000 in December?'])), null);
});

test('negRisk board of (HIGH) touch levels → null; negRisk "between" buckets stay exclusive', () => {
  const touch = ev([mk('Will Gold hit (HIGH) $4,500 in December?'), mk('Will Gold hit (HIGH) $4,800 in December?')], { negRisk: true });
  assert.equal(classifyEventStructure(touch), null);
  const buckets = ev([
    mk('Will BTC be between $90,000 and $100,000?'), mk('Will BTC be between $100,000 and $110,000?'),
  ], { negRisk: true });
  assert.equal(classifyEventStructure(buckets).family, 'exclusive');
});

const thrBoard = (qs, ends) => ev(qs.map((q, i) => mk(q, { description: 'Level rules.', ...(ends ? { endDate: ends[i] } : {}) })));

test('negation → not threshold / not deadline', () => {
  assert.equal(classifyEventStructure(thrBoard(['Will BTC NOT close above $100,000 on Dec 31?', 'Will BTC NOT close above $110,000 on Dec 31?'])), null);
  assert.equal(classifyEventStructure(thrBoard(['Will BTC fail to stay above $100,000 on Dec 31?', 'Will BTC fail to stay above $110,000 on Dec 31?'])), null);
  assert.equal(classifyEventStructure(thrBoard(['Will X not happen by March 31, 2026?', 'Will X not happen by June 30, 2026?'])), null);
});

test('threshold legs with different endDate / missing endDate → null', () => {
  const qs = ['Will BTC close above $100,000 on Dec 31?', 'Will BTC close above $110,000 on Jan 31?'];
  assert.equal(classifyEventStructure(thrBoard(qs, ['2026-12-31T00:00:00Z', '2027-01-31T00:00:00Z'])), null);
  assert.equal(classifyEventStructure(thrBoard(qs, ['2026-12-31T00:00:00Z', undefined])), null);
  const same = ['Will BTC close above $100,000 on Dec 31?', 'Will BTC close above $110,000 on Dec 31?'];
  assert.ok(classifyEventStructure(thrBoard(same, ['2026-12-31T00:00:00Z', '2026-12-31T00:00:00Z'])));
  assert.equal(classifyEventStructure(thrBoard(same, ['2026-12-31T00:00:00Z', '2027-01-31T00:00:00Z'])), null);
  assert.equal(classifyEventStructure(thrBoard(same, ['2026-12-31T00:00:00Z', undefined])), null);
});

test('different question templates → null (threshold and deadline)', () => {
  for (const qs of [
    ['Will BTC close above $100,000 on Dec 31?', 'Will ETH close above $5,000 on Dec 31?'],
    ['Will NVDA market cap close above $5T on Dec 31?', 'Will NVDA share price close above $200 on Dec 31?'],
    ['Will BTC close above $100,000 on Dec 31?', 'Will BTC average above $110,000 on Dec 31?'],
    ['Will X happen by March 31, 2026?', 'Will Y happen by June 30, 2026?'],
  ]) assert.equal(classifyEventStructure(thrBoard(qs)), null, qs[0]);
});

test('positive direction: "or less" → below, "or more" → above', () => {
  const lo = classifyEventStructure(thrBoard(['Will BTC close at $100,000 or less on Dec 31?', 'Will BTC close at $110,000 or less on Dec 31?']));
  assert.equal(lo.family, 'threshold');
  assert.equal(lo.direction, 'below');
  const hi = classifyEventStructure(thrBoard(['Will BTC close at $100,000 or more on Dec 31?', 'Will BTC close at $110,000 or more on Dec 31?']));
  assert.equal(hi.direction, 'above');
});

test('no/nothing comparators are negation → null', () => {
  for (const w of ['no more than', 'no less than', 'nothing less than', 'no higher than', 'no greater than']) {
    assert.equal(classifyEventStructure(thrBoard([`Will BTC close ${w} $100,000 on Dec 31?`, `Will BTC close ${w} $110,000 on Dec 31?`])), null, w);
  }
});

test('deadline template: money/percent must match exactly; same strike still deadline', () => {
  for (const qs of [
    ['Will BTC be above $100,000 by March 31, 2026?', 'Will BTC be above $150,000 by June 30, 2026?'],
    ['Will CPI exceed 3% by March 31, 2026?', 'Will CPI exceed 4% by June 30, 2026?'],
    ['Will X acquire Y for $5B by March 31, 2026?', 'Will X acquire Y for $10B by June 30, 2026?'],
  ]) assert.equal(classifyEventStructure(thrBoard(qs)), null, qs[0]);
  const ok = classifyEventStructure(thrBoard(['Will BTC be above $100,000 by March 31, 2026?', 'Will BTC be above $100,000 by June 30, 2026?']));
  assert.equal(ok.family, 'deadline');
});

test('threshold template: one $ token, everything else exact', () => {
  for (const qs of [
    ['Will BTC close above $100,000 on Dec 30?', 'Will BTC close above $110,000 on Dec 31?'],
    ['Will BTC close above $100,000 on Dec 31, 2026?', 'Will BTC close above $110,000 on Dec 31, 2027?'],
    ['Will BTC close above $100,000 in Q1?', 'Will BTC close above $110,000 in Q2?'],
    ['Will BTC close above $100,000 if ETH above $5,000?', 'Will BTC close above $110,000 if ETH above $9,000?'],
    ['Will BTC close above $100,000 with 5% cap?', 'Will BTC close above $110,000 with 50% cap?'],
  ]) assert.equal(classifyEventStructure(thrBoard(qs)), null, qs[0]);
  const ok = classifyEventStructure(thrBoard(['Will BTC close above $100,000 on Dec 31?', 'Will BTC close above $110,000 on Dec 31?']));
  assert.equal(ok.family, 'threshold');
  assert.equal(ok.direction, 'above');
});

test('threshold: spaced money suffix → null; attached suffix keeps keys', () => {
  assert.equal(classifyEventStructure(thrBoard(['Will NVDA close above $900 B on Dec 31?', 'Will NVDA close above $1 T on Dec 31?'])), null);
  const s = classifyEventStructure(thrBoard(['Will NVDA close above $900B on Dec 31?', 'Will NVDA close above $1T on Dec 31?']));
  assert.equal(s.family, 'threshold');
  assert.deepEqual(s.legs.map((l) => l.key), [9e11, 1e12]);
});

test('deadline: persistence/window wording and multi-date legs → null; plain control → deadline', () => {
  for (const qs of [
    ['Will Powell remain Fed chair by March 31, 2026?', 'Will Powell remain Fed chair by June 30, 2026?'],
    ['Will BTC stay above $100,000 by March 31, 2026?', 'Will BTC stay above $100,000 by June 30, 2026?'],
    ['Will X happen after January 1, 2026 but by March 31, 2026?', 'Will X happen after April 1, 2026 but by June 30, 2026?'],
    ["Will X's 2025 revenue exceed $1B by June 30, 2026?", "Will X's 2026 revenue exceed $1B by December 31, 2026?"],
    ['Will Q1 GDP exceed 2% by June 30, 2026?', 'Will Q2 GDP exceed 2% by December 31, 2026?'],
  ]) assert.equal(classifyEventStructure(thrBoard(qs)), null, qs[0]);
  assert.equal(classifyEventStructure(thrBoard(['Will X happen by March 31, 2026?', 'Will X happen by June 30, 2026?'])).family, 'deadline');
});

const named = (extra = {}) => ev([
  mk('Will Alice win?', { volume: '1000', outcomePrices: '["0.3","0.7"]' }),
  mk('Will Bob win?', { volume: '1000', outcomePrices: '["0.4","0.6"]' }),
  mk('Will Carol win?', { volume: '1000', outcomePrices: '["0.2","0.8"]' }),
], { negRisk: true, ...extra });

test('negRisk without ladder → exclusive; negRisk false → null', () => {
  const s = classifyEventStructure(named());
  assert.equal(s.family, 'exclusive');
  assert.deepEqual(s.legs.map((l) => l.key), [0, 1, 2]);
  assert.equal(classifyEventStructure(named({ negRisk: false })), null);
});

test('yearless deadline mixed with dated → null', () => {
  const e = ev([
    mk('Will X happen by March 31?', { description: dl('March 31') }),
    mk('Will X happen by June 30, 2026?', { description: dl('June 30, 2026') }),
  ]);
  assert.equal(classifyEventStructure(e), null);
});

test('closed / not-accepting legs dropped; <2 remaining → null', () => {
  const e = deadlineEvent();
  e.markets[0].closed = true;
  assert.equal(classifyEventStructure(e).legs.length, 2);
  e.markets[1].acceptingOrders = false;
  assert.equal(classifyEventStructure(e), null);
});

test('duplicate deadline keys → null', () => {
  const e = ev([
    mk('Will X happen by March 31, 2026?', { description: dl('March 31, 2026') }),
    mk('Will X happen by March 31, 2026?', { description: dl('March 31, 2026') }),
  ]);
  assert.equal(classifyEventStructure(e), null);
});

test('differing resolutionSource → null; missing equals empty only if ALL missing/empty', () => {
  const e = deadlineEvent();
  e.markets[0].resolutionSource = 'https://other.example';
  assert.equal(classifyEventStructure(e), null);
  const e2 = deadlineEvent();
  e2.markets.forEach((m, i) => { if (i === 0) delete m.resolutionSource; else m.resolutionSource = ''; });
  assert.ok(classifyEventStructure(e2));
  const e3 = deadlineEvent();
  delete e3.markets[0].resolutionSource;
  assert.equal(classifyEventStructure(e3), null);
});

test('descriptions differing beyond masked tokens → null (Kraken IPO wording)', () => {
  const e = ev([
    mk('Will Kraken IPO by March 31, 2026?', { description: 'Resolves YES if kraken shares are listed on a public securities exchange by March 31, 2026.' }),
    mk('Will Kraken IPO by June 30, 2026?', { description: 'Resolves YES if kraken completes an initial public offering (ipo) by June 30, 2026.' }),
  ]);
  assert.equal(classifyEventStructure(e), null);
});

test('sameRules masks dates, money, percents; case/whitespace-insensitive', () => {
  const a = mk('q', { description: 'Pays if BTC is $1,000K by Q3 2026 or 5%  up on 6/30/2026' });
  const b = mk('q', { description: 'pays if btc is $2.5M by Jan 5th, 2027 or 7% up on 12/31/2027' });
  assert.equal(sameRules([a, b], 'deadline'), true);
  assert.equal(sameRules([a, mk('q', { description: 'different' })], 'threshold'), false);
});

test('leg without clobTokenIds is dropped', () => {
  const e = deadlineEvent();
  e.markets[0].clobTokenIds = undefined;
  assert.equal(classifyEventStructure(e).legs.length, 2);
});

test('placeholder legs are excluded from an exclusive structure', () => {
  const e = named();
  e.markets.push(mk('Will Person AC win?', { groupItemTitle: 'Person AC' }));
  e.markets.push(mk('Will Candidate C win?', { groupItemTitle: 'Candidate C' }));
  const s = classifyEventStructure(e);
  assert.equal(s.family, 'exclusive');
  assert.equal(s.legs.length, 3);
  assert.ok(!s.legs.some((l) => /Person AC|Candidate C/.test(l.question)));
});

test('"Other", "Person of the Year" and a priced-0.5 zero-volume real name are NOT placeholders', () => {
  const e = ev([
    mk('Will Other win?', { groupItemTitle: 'Other' }),
    mk('Will Person of the Year win?', { groupItemTitle: 'Person of the Year' }),
    mk('Will Gavin Newsom win?', { groupItemTitle: 'Gavin Newsom', volume: '0', outcomePrices: '["0.5","0.5"]' }),
  ], { negRisk: true });
  assert.equal(classifyEventStructure(e).legs.length, 3);
});

test('exclusive event with all but one leg placeholder → null', () => {
  const e = ev([
    mk('Will Alice win?', { groupItemTitle: 'Alice' }),
    mk('Will Person AA win?', { groupItemTitle: 'Person AA' }),
    mk('Will Person AB win?', { groupItemTitle: 'Person AB' }),
  ], { negRisk: true });
  assert.equal(classifyEventStructure(e), null);
});

test('YES/NO token guard drops 3-token, [No,Yes] and non-Yes/No legs', () => {
  const base = () => deadlineEvent();
  let e = base(); e.markets[0].clobTokenIds = JSON.stringify(['a', 'b', 'c']);
  assert.equal(classifyEventStructure(e).legs.length, 2);
  e = base(); e.markets[0].outcomes = '["No","Yes"]';
  assert.equal(classifyEventStructure(e).legs.length, 2);
  e = base(); e.markets[0].outcomes = '["Lakers","Celtics"]';
  assert.equal(classifyEventStructure(e).legs.length, 2);
  e = base(); e.markets[0].outcomes = ['yes', 'NO'];
  assert.equal(classifyEventStructure(e).legs.length, 3);
});

test('negRisk event with some closed legs → exclusive over open named legs only', () => {
  const e = named();
  e.markets[0].closed = true;
  const s = classifyEventStructure(e);
  assert.equal(s.family, 'exclusive');
  assert.equal(s.legs.length, 2);
});

test('deadline: mixed date granularity across legs → null; uniform granularity → deadline', () => {
  for (const qs of [
    ['Will X happen before 2027?', 'Will X happen before June 30, 2027?'],
    ['Will X happen before July 2027?', 'Will X happen before July 15, 2027?'],
    ['Will X happen by 2027?', 'Will X happen by March 31, 2027?'],
  ]) assert.equal(classifyEventStructure(thrBoard(qs)), null, qs.join(' | '));
  for (const qs of [
    ['Will X happen by March 31, 2026?', 'Will X happen by June 30, 2026?'],
    ['Will X happen by Q1 2026?', 'Will X happen by Q2 2026?'],
    ['Will X happen by end of 2026?', 'Will X happen by end of 2027?'],
  ]) assert.equal(classifyEventStructure(thrBoard(qs))?.family, 'deadline', qs.join(' | '));
});
