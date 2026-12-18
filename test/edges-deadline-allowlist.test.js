// Deadline allow-list (design notes/2026-12-deadline-allowlist-design-review.md): the text-only rules-window
// check and leg creation ranges. Fixtures are LIVE gamma descriptions (survey 2026-12-07), never invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyEventStructure, primaryYesSentence, deadlineRulesWindow, deadlineRulesForm, deadlineWindowEnd, legCreatedRange } from '../core/edges/structure.js';
import { deadlinePairVerified } from '../core/edges/detect.js';

const LIVE = JSON.parse(readFileSync(new URL('./fixtures/deadline-rules-live.json', import.meta.url), 'utf8'));

for (const [name, b] of Object.entries(LIVE.window)) {
  test(`live window rules verify: ${name}`, () => {
    assert.equal(deadlineRulesWindow(b.description), true, primaryYesSentence(b.description) ?? '(no primary sentence)');
  });
}

for (const [name, b] of Object.entries(LIVE.noWindow)) {
  test(`live non-window / point-in-time rules do NOT verify: ${name}`, () => {
    assert.equal(deadlineRulesWindow(b.description), false, primaryYesSentence(b.description) ?? '(no primary sentence)');
  });
}

test('primary sentence: Arena has two "Yes" sentences but only one says "Yes if"', () => {
  const s = primaryYesSentence(LIVE.window.arena.description);
  assert.match(s, /^This market will resolve to “Yes” if a model owned by a Chinese company/);
  assert.match(s, /at any point between market creation and the specified date, 11:59 PM ET\.$/);
});

test('primary sentence: ambiguous (two "resolve to Yes if" sentences) -> null and not verified', () => {
  const d = 'This market will resolve to "Yes" if X happens between market creation and the specified date. '
    + 'This market will also resolve to "Yes" if Y is announced by the specified date.';
  assert.equal(primaryYesSentence(d), null);
  assert.equal(deadlineRulesWindow(d), false);
});

test('primary sentence: empty / null / no Yes sentence', () => {
  for (const d of ['', null, undefined, 'Otherwise, this market will resolve to "No".']) {
    assert.equal(primaryYesSentence(d), null);
    assert.equal(deadlineRulesWindow(d), false);
  }
});

test('reject markers override a window (live ceasefire/Cloudflare forms inside a window sentence)', () => {
  assert.equal(deadlineRulesWindow('This market will resolve to "Yes" if a ceasefire goes into effect between market creation and the specified date and remains in effect.'), false);
  assert.equal(deadlineRulesWindow('This market will resolve to “Yes” if Cloudflare experiences any incident classified as Critical (red) as of the time it is marked as “Resolved” between market creation and the listed date (ET).'), false);
  assert.equal(deadlineRulesWindow('This market will resolve to "Yes" if the closing price is above $5 between market creation and the specified date.'), false);
  assert.equal(deadlineRulesWindow('This market will resolve to "Yes" if X is still CEO between market creation and the specified date.'), false);
  assert.equal(deadlineRulesWindow('This market will resolve to "Yes" if X holds the title on the specified date, between market creation and the specified date.'), false);
});

test('legCreatedRange: min/max of createdAt and startDate; missing or garbage -> null', () => {
  const m = { createdAt: '2026-10-20T21:48:38.605347Z', startDate: '2026-10-20T21:48:47Z' };
  assert.deepEqual(legCreatedRange(m), { lo: Date.parse(m.createdAt), hi: Date.parse(m.startDate) });
  assert.deepEqual(legCreatedRange({ createdAt: m.startDate, startDate: m.createdAt }), { lo: Date.parse(m.createdAt), hi: Date.parse(m.startDate) });
  assert.equal(legCreatedRange({ createdAt: m.createdAt }), null);
  assert.equal(legCreatedRange({ createdAt: 'garbage', startDate: m.startDate }), null);
  assert.equal(legCreatedRange({}), null);
});

let n = 0;
const mk = (question, description, over = {}) => {
  n += 1;
  return {
    id: `m${n}`, question, description, resolutionSource: '',
    active: true, closed: false, acceptingOrders: true, endDate: '2027-06-30T00:00:00Z',
    clobTokenIds: JSON.stringify([`y${n}`, `n${n}`]), outcomes: '["Yes","No"]',
    createdAt: '2026-11-24T02:14:01.1Z', startDate: '2026-11-24T02:14:30Z', ...over,
  };
};
const board = (qs, desc, over) => ({ id: 'e1', slug: 's', title: 't', negRisk: false, markets: qs.map((q) => mk(q, desc, over)) });

test('classifier: live diplomat board -> deadline with rulesWindow true and numeric creation ranges', () => {
  const b = LIVE.window.diplomat;
  const s = classifyEventStructure(board(b.questions, b.description));
  assert.equal(s.family, 'deadline');
  assert.equal(s.rulesWindow, true);
  for (const l of s.legs) {
    assert.equal(l.createdLo, Date.parse('2026-11-24T02:14:01.1Z'));
    assert.equal(l.createdHi, Date.parse('2026-11-24T02:14:30Z'));
  }
});

test('classifier: live Axiom board -> rulesWindow true', () => {
  const qs = ['Will Axiom launch a token by December 31, 2026?', 'Will Axiom launch a token by June 30, 2027?'];
  const s = classifyEventStructure(board(qs, LIVE.by.axiom.description));
  assert.equal(s.family, 'deadline');
  assert.equal(s.rulesWindow, true);
});

test('classifier: comparison wording in the question ("be above $5 by") -> rulesWindow false even with window rules', () => {
  const qs = ['Will X be above $5 by December 31, 2026?', 'Will X be above $5 by June 30, 2027?'];
  const s = classifyEventStructure(board(qs, LIVE.window.diplomat.description));
  assert.equal(s.family, 'deadline');
  assert.equal(s.rulesWindow, false);
});

test('classifier: one leg missing creation times -> that leg has null createdLo/createdHi', () => {
  const b = LIVE.window.diplomat;
  const e = board(b.questions, b.description);
  delete e.markets[1].startDate;
  const s = classifyEventStructure(e);
  const leg = s.legs.find((l) => l.marketId === e.markets[1].id);
  assert.equal(leg.createdLo, null);
  assert.equal(leg.createdHi, null);
});

test('classifier: threshold structures carry no deadline fields', () => {
  const qs = [100000, 110000].map((v) => `Will BTC be above $${v.toLocaleString('en-US')} on Dec 31?`);
  const e = { id: 'e2', negRisk: false, markets: qs.map((q) => mk(q, 'Resolves YES if BTC is above the level on Dec 31, 2026.', { endDate: '2026-12-31T00:00:00Z' })) };
  const s = classifyEventStructure(e);
  assert.equal(s.family, 'threshold');
  assert.equal('rulesWindow' in s, false);
  assert.ok(s.legs.every((l) => !('createdLo' in l) && !('createdHi' in l)));
});

// ── final-review repros (synthetic strings from the whole-branch review; each was a false allow) ──
const RS = (cond) => `This market will resolve to "Yes" if ${cond} Otherwise, this market will resolve to "No".`;
const FALSE_ALLOWS = {
  negatedNo: RS('no US bank fails between market creation and the listed date, 11:59 PM ET.'),
  doesNot: RS('Iran does not strike Israel between market creation and the specified date, 11:59 PM ET.'),
  notBroken: RS('the ceasefire is not broken between market creation and the specified date.'),
  holds: RS('the ceasefire holds between market creation and the specified date.'),
  everyDay: RS('Bitcoin trades below $50,000 every day between market creation and the specified date.'),
  average: RS('the average daily transit count between market creation and the specified date is at least 60.'),
  net: RS('the net change in BTC price between market creation and the specified date is positive.'),
  most: RS('Candidate A receives the most votes cast between market creation and the specified date.'),
  last: RS('the last reported reading between market creation and the specified date is above 50.'),
  onWrittenDate: RS('Putin is President of Russia on December 31, 2026, regardless of any changes between market creation and the specified date.'),
  atTimeOnDate: 'This market will resolve to "Yes" if X is CEO at 11:59 PM ET on December 31, 2026; any interim departure between market creation and the specified date is irrelevant.',
  writtenStart: RS('X happens between January 1, 2027 and March 31, 2027, 11:59 PM ET.'),
  conditionsBelow: RS('any of the conditions listed below are met between market creation and the specified date, 11:59 PM ET.'),
};
for (const [name, d] of Object.entries(FALSE_ALLOWS)) {
  test(`review repro is NOT verified: ${name}`, () => assert.equal(deadlineRulesWindow(d), false));
}

test('review repro: "full rules" pointer to external text -> not verified', () => {
  assert.equal(deadlineRulesWindow(RS('X happens between market creation and the specified date.') + '\n\nThe full rules can be found here: https://example.org/rules.pdf'), false);
});

test('the "No" of the Otherwise sentence is not a negation (live windows still verify)', () => {
  assert.equal(deadlineRulesWindow(LIVE.window.diplomat.description), true);
});

test('review repro: tranche boards (different written starts per leg) are not verified', () => {
  const e = { id: 'e3', negRisk: false, markets: [
    mk('Will X happen by March 31, 2027?', RS('X happens between January 1, 2027 and March 31, 2027, 11:59 PM ET.')),
    mk('Will X happen by June 30, 2027?', RS('X happens between April 1, 2027 and June 30, 2027, 11:59 PM ET.')),
  ] };
  const s = classifyEventStructure(e);
  assert.equal(s?.rulesWindow ?? false, false);
});

test('review repro: a written END date that differs from the leg\'s own question date -> rulesWindow false', () => {
  const e = { id: 'e4', negRisk: false, markets: [
    mk('Will X happen by March 31, 2027?', RS('X happens between market creation and June 30, 2027, 11:59 PM ET.')),
    mk('Will X happen by June 30, 2027?', RS('X happens between market creation and March 31, 2027, 11:59 PM ET.')),
  ] };
  const s = classifyEventStructure(e);
  assert.equal(s?.rulesWindow ?? false, false);
  // matching written ENDs still verify (live Hegseth / Pope form)
  const ok = { id: 'e5', negRisk: false, markets: [
    mk('Will X happen by March 31, 2027?', RS('X happens between market creation and March 31, 2027, 11:59 PM ET.')),
    mk('Will X happen by June 30, 2027?', RS('X happens between market creation and June 30, 2027, 11:59 PM ET.')),
  ] };
  assert.equal(classifyEventStructure(ok).rulesWindow, true);
});

// ── splitter fix + whole-description "Yes if" count (design notes/2026-12-deadline-by-rule-design-review.md, Step 0) ──
test('splitter keeps "U.S." / "J.D." / "H.W." inside the sentence', () => {
  for (const d of [LIVE.window.rubioSecState, LIVE.splitter.vanceAnnounces, LIVE.splitter.bushDeparts]) {
    assert.match(primaryYesSentence(d.description), /11:59 PM ET\.$/);
  }
});

test('"Inc." does not end a sentence', () => {
  assert.ok(primaryYesSentence(LIVE.splitter.dojAmd.description).includes('between market creation and the specified date'));
});

test('two "Yes if" in one sentence -> null', () => {
  const d = 'This market will resolve to "Yes" if A happens, or resolve to "Yes" if B happens, between market creation and the specified date.';
  assert.equal(primaryYesSentence(d), null);
  assert.equal(deadlineRulesWindow(d), false);
});

test('odd quote pair counts once (live Trump-impeached): sentence found, verdict stays false', () => {
  const d = LIVE.noWindow.trumpImpeached.description;
  assert.notEqual(primaryYesSentence(d), null);
  assert.equal(deadlineRulesWindow(d), false);
});

// ── D36 "by" form (design notes/2026-12-deadline-by-rule-design-review.md, "The rule", owner-approved 2026-12-08) ──
for (const [name, b] of Object.entries(LIVE.by)) {
  test(`live "by" rules verify: ${name}`, () => {
    assert.equal(deadlineRulesForm(b.description), 'by', primaryYesSentence(b.description) ?? '(no primary sentence)');
    assert.equal(deadlineRulesWindow(b.description), true);
  });
}

for (const [name, b] of Object.entries(LIVE.noBy)) {
  test(`live rules outside the "by" form do NOT verify: ${name}`, () => {
    assert.equal(deadlineRulesForm(b.description), null, primaryYesSentence(b.description) ?? '(no primary sentence)');
    assert.equal(deadlineRulesWindow(b.description), false);
  });
}

test('live window rules keep the window form; merz / marathon stay rejected', () => {
  for (const b of Object.values(LIVE.window)) assert.equal(deadlineRulesForm(b.description), 'window');
  for (const k of ['merz', 'marathon']) assert.equal(deadlineRulesForm(LIVE.noWindow[k].description), null);
});

test('"by" END value is the W_END capture', () => {
  assert.equal(deadlineWindowEnd(LIVE.by.axiom.description), '11:59 PM ET on the date specified in the title');
  assert.equal(deadlineWindowEnd(LIVE.by.saxonySnapElection.description), 'December 31, 2026');
});

test('synthetic: two "by <END>" -> null', () => {
  assert.equal(deadlineRulesForm('This market will resolve to "Yes" if X launches a token by the specified date, 11:59 PM ET, or by December 31, 2026.'), null);
});

test('synthetic: state copula rejects', () => {
  assert.equal(deadlineRulesForm('This market will resolve to "Yes" if Jane Doe is CEO of Acme and announces a merger by the specified date, 11:59 PM ET.'), null);
});

test('announcement content is exempt from the copula check (live Newsom: "announces that he is running")', () => {
  assert.match(primaryYesSentence(LIVE.by.newsomRun.description), /announces that he is running/);
  assert.equal(deadlineRulesForm(LIVE.by.newsomRun.description), 'by');
});

test('synthetic: non-ET timezone after the END verifies', () => {
  const d = LIVE.by.saxonySnapElection.description.replace('11:59 PM ET', '11:59 PM Syria Standard Time');
  assert.notEqual(d, LIVE.by.saxonySnapElection.description);
  assert.equal(deadlineRulesForm(d), 'by');
});

test('classifier: mixed forms (window leg + "by" leg) -> rulesWindow false', () => {
  const e = { id: 'e6', negRisk: false, markets: [
    mk('Will Axiom launch a token by December 31, 2026?', LIVE.window.diplomat.description),
    mk('Will Axiom launch a token by June 30, 2027?', LIVE.by.axiom.description),
  ] };
  assert.equal(deadlineRulesForm(e.markets[0].description), 'window');
  assert.equal(deadlineRulesForm(e.markets[1].description), 'by');
  // sameRules drops mixed descriptions before tryDeadline; its same-form check is defence in depth
  const s = classifyEventStructure(e);
  assert.equal(s?.rulesWindow ?? false, false);
});

test('classifier: "by" board with a written END != leg date -> rulesWindow false', () => {
  const d26 = LIVE.by.saxonySnapElection.description; // END "December 31, 2026"
  // live leg 2 of this board differs from leg 1 only in the written date
  const d27 = d26.replaceAll('December 31, 2026', 'March 31, 2027');
  const bad = { id: 'e7', negRisk: false, markets: [
    mk('Saxony-Anhalt snap election called by June 30, 2026?', d26),
    mk('Saxony-Anhalt snap election called by March 31, 2027?', d27),
  ] };
  const s = classifyEventStructure(bad);
  assert.equal(s.family, 'deadline');
  assert.equal(s.rulesWindow, false);
  const ok = { id: 'e8', negRisk: false, markets: [
    mk('Saxony-Anhalt snap election called by December 31, 2026?', d26),
    mk('Saxony-Anhalt snap election called by March 31, 2027?', d27),
  ] };
  assert.equal(classifyEventStructure(ok).rulesWindow, true);
});

test('pair: "by" board, legs created a day apart (either order) -> not verified; same batch -> verified', () => {
  const qs = ['Will Axiom launch a token by December 31, 2026?', 'Will Axiom launch a token by June 30, 2027?'];
  const early = { createdAt: '2026-11-24T02:14:01.1Z', startDate: '2026-11-24T02:14:30Z' };
  const late = { createdAt: '2026-11-25T02:14:01.1Z', startDate: '2026-11-25T02:14:30Z' };
  const pair = (o1, o2) => {
    const s = classifyEventStructure({ id: 'e9', negRisk: false, markets: [mk(qs[0], LIVE.by.axiom.description, o1), mk(qs[1], LIVE.by.axiom.description, o2)] });
    assert.equal(s.rulesWindow, true);
    const [a, b] = [...s.legs].sort((x, y) => x.key - y.key);
    return deadlinePairVerified(s, b, a);
  };
  assert.equal(pair(early, late), false);
  assert.equal(pair(late, early), false);
  assert.equal(pair(early, early), true);
});

test('synthetic: the noun "launch" is not an event verb (list says "launches")', () => {
  assert.equal(deadlineRulesForm('This market will resolve to "Yes" if the launch of X happens by the specified date, 11:59 PM ET.'), null);
});

// ── controller ruling (task-2 review): persistence connectives and "and"-joined conditions reject the "by" form ──
const RS_BY = (cond) => `This market will resolve to "Yes" if ${cond} Otherwise, this market will resolve to "No".`;
for (const [name, c] of Object.entries({
  andJoinedState: 'X leads the polls and announces a run by the specified date, 11:59 PM ET.',
  keepsUntil: 'X launches a token by the specified date and keeps it listed until June 30, 2027.',
  stays: 'X launches a token by the specified date, 11:59 PM ET, and it stays tradable.',
})) {
  test(`synthetic "by" false allow is NOT verified: ${name}`, () => assert.equal(deadlineRulesForm(RS_BY(c)), null));
}

// ── task-2 review fix round 1: by-form tail allow-list; "No" overrides outside the primary sentence (both forms) ──
const REVIEW_FALSE_ALLOWS = {
  tailOnThatDate: 'This market will resolve to "Yes" if X launches a token by the specified date, 11:59 PM ET, and it trades on Binance on that date. Otherwise, this market will resolve to "No".',
  tailAtThatTime: 'This market will resolve to "Yes" if X announces a merger by the specified date, 11:59 PM ET, and Acme shareholders approve it at that time. Otherwise, this market will resolve to "No".',
  noOverrideParagraph: 'This market will resolve to "Yes" if X launches a token by the specified date, 11:59 PM ET. Otherwise, this market will resolve to "No".\n\nIf the token is delisted before the specified date, this market will resolve to "No".',
  noOverrideNewline: 'This market will resolve to "Yes" if X launches a token by the specified date, 11:59 PM ET. Otherwise, this market will resolve to "No".\nIf the token is delisted before the specified date, this market will resolve to "No".',
  noOverrideVetoed: 'This market will resolve to "Yes" if X launches a token by the specified date, 11:59 PM ET. Otherwise, this market will resolve to "No".\n\nIf the signing is reversed or the bill is vetoed by Congress before resolution, this market will resolve to "No".',
};
for (const [name, d] of Object.entries(REVIEW_FALSE_ALLOWS)) {
  test(`review fix round 1: NOT verified: ${name}`, () => assert.equal(deadlineRulesForm(d), null));
}

test('a "No" override outside the primary sentence also rejects the window form', () => {
  const d = `${LIVE.window.diplomat.description}\n\nIf the diplomat is later reinstated, this market will resolve to "No".`;
  assert.equal(deadlineRulesForm(LIVE.window.diplomat.description), 'window');
  assert.equal(deadlineRulesForm(d), null);
});

test('only the plain "Otherwise … No" default is exempt; "If no …" and a merged "No." + "If …" sentence are overrides', () => {
  const base = 'This market will resolve to "Yes" if X launches a token by the specified date, 11:59 PM ET.';
  for (const tail of [' Otherwise, this market will resolve to "No".', ' Otherwise, this market will resolve to “No.”', ' Otherwise this market will immediately resolve to \'No\'.']) {
    assert.equal(deadlineRulesForm(base + tail), 'by', tail);
  }
  assert.equal(deadlineRulesForm(`${base}\n\nIf no token is launched by the specified date, this market will resolve to "No".`), null);
  assert.equal(deadlineRulesForm(`${base} Otherwise, this market will resolve to "No." If the token is delisted, this market will resolve to "No".`), null);
});

// ── task-2 re-review fix round 2: any No-outcome wording outside the primary sentence is an override ──
const BASE_BY = 'This market will resolve to "Yes" if X launches a token by the specified date, 11:59 PM ET. Otherwise, this market will resolve to "No".';
for (const [name, extra] of Object.entries({
  resolveAsNo: '\n\nIf the token is delisted, this market will resolve as No.',
  settleToNo: '\n\nIf the token is delisted, this market will settle to "No".',
  outcomeIsNo: '\n\nIf delisted, the outcome is "No".',
  resolutionWillBeNo: '\n\nIf delisted, the resolution will be "No".',
  voidedNoOutcome: '\n\nIf delisted, this market will be voided and resolve to a "No" outcome.',
  otherwiseIfDelisted: '\n\nOtherwise, if the token is delisted, this market will resolve to "No".',
  ifNoOrDelisted: '\n\nIf no token is launched or it is delisted, this market will resolve to "No".',
  secondOtherwise: ' Otherwise if delisted this market will resolve to "No".',
})) {
  test(`review fix round 2: No override NOT verified: ${name}`, () => assert.equal(deadlineRulesForm(BASE_BY + extra), null));
}

// ── controller ruling: the default restatement may name the market as "this market", "the market" or "it" ──
test('live "Otherwise, the market will resolve to “No”." default is not an override (Russia/Dobropillia window)', () => {
  assert.match(LIVE.window.russiaDobropillia.description, /Otherwise, the market will resolve to “No”\./);
  assert.equal(deadlineRulesForm(LIVE.window.russiaDobropillia.description), 'window');
});

test('synthetic: "Otherwise, it will resolve to "No" unless …" is still an override', () => {
  assert.equal(deadlineRulesForm(`${BASE_BY}\n\nOtherwise, it will resolve to "No" unless the token is delisted.`), null);
});

// ── final review fix wave (F1–F3, M7): reviewer probe strings, every one a false allow at 80f9664 ──
const FR_BY = 'This market will resolve to "Yes" if Acme officially launches a token by 11:59 PM ET on the date specified in the title. Otherwise, this market will resolve to "No".';
const FR_WIN = 'This market will resolve to "Yes" if Acme officially launches a token between market creation and the specified date, 11:59 PM ET. Otherwise, this market will resolve to "No".';

// F1: a No clause inside the primary sentence (merged across "U.S." / "Inc." or joined by ";" / ", unless")
for (const [name, d] of Object.entries({
  mergedUS: 'This market will resolve to "Yes" if a qualifying deal is signed between market creation and the specified date, 11:59 PM ET, as confirmed by the U.S. If the deal is later revoked, this market will resolve to "No".',
  mergedInc: 'This market will resolve to "Yes" if a token is launched between market creation and the specified date, 11:59 PM ET, by Acme Inc. If the token is delisted before the specified date, this market will resolve to "No".',
  semicolonHowever: 'This market will resolve to "Yes" if Acme launches a token between market creation and the specified date, 11:59 PM ET; however, if the token is delisted before the specified date, it will resolve to "No".',
  unlessInWhichCase: 'This market will resolve to "Yes" if Acme launches a token between market creation and the specified date, 11:59 PM ET, unless the launch is reversed, in which case it will resolve to "No".',
  byMergedInc: 'This market will resolve to "Yes" if a token is launched by the specified date, 11:59 PM ET, by Acme Inc. If the token is delisted before the specified date, this market will resolve to "No".',
})) {
  test(`F1: No clause inside the primary sentence NOT verified: ${name}`, () => assert.equal(deadlineRulesForm(d), null));
}

// F2: overrides without a standalone "No" (50-50 / invalid / void / negatively / refund), both forms
const F2_EXTRA = {
  fiftyFifty: '\n\nIf the launch is postponed past the specified date due to a hack, this market will resolve 50-50.',
  toFiftyFifty: '\n\nIf the token launch is cancelled, this market will resolve to 50-50.',
  negatively: '\n\nIf the token is delisted before the specified date, this market will resolve negatively.',
  refunded: '\n\nIf the token is delisted, all positions will be refunded at 50-50.',
  resolvedAsInvalid: '\n\nIf the token is delisted before resolution, this market will be resolved as invalid.',
};
for (const [name, extra] of Object.entries(F2_EXTRA)) {
  test(`F2: override without a "No" NOT verified (by + window): ${name}`, () => {
    assert.equal(deadlineRulesForm(FR_BY + extra), null);
    assert.equal(deadlineRulesForm(FR_WIN + extra), null);
  });
}
test('F2: an override inside the primary sentence (after "Yes if") is NOT verified', () => {
  assert.equal(deadlineRulesForm('This market will resolve to "Yes" if Acme launches a token between market creation and the specified date, 11:59 PM ET, unless the launch is cancelled, in which case it will resolve 50-50.'), null);
});
test('F2: a bare "invalid" / "invalidation" outside resolution wording is not an override', () => {
  assert.equal(deadlineRulesForm(`${FR_WIN}\n\nA judicial invalidation of the deal after the specified date is irrelevant here.`), 'window');
  // R-A (owner 2026-12-08): inside a resolution sentence, "invalidation" is a non-Yes outcome token
  assert.equal(deadlineRulesForm(`${FR_WIN}\n\nA judicial invalidation of the deal after the specified date does not affect resolution.`), null);
});

// F3: point-in-time / persistence wording in another paragraph of the live Axiom rule (by form)
for (const [name, extra] of Object.entries({
  stayThrough: '\n\nThe token must stay tradable through the specified date.',
  mustOnDate: '\n\nThe token must be tradable on the specified date.',
  onDateInTitle: '\n\nThe token must be publicly tradable at 11:59 PM ET on the date specified in the title.',
  listedUntil: '\n\nThe token must be listed on a major exchange until the specified date.',
  secondYesPathOnDate: '\n\nA token trading on a major exchange at 11:59 PM ET on the specified date will also resolve this market to "Yes".',
})) {
  test(`F3: live Axiom + point-in-time paragraph NOT verified: ${name}`, () => {
    assert.equal(deadlineRulesForm(LIVE.by.axiom.description), 'by');
    assert.equal(deadlineRulesForm(`${LIVE.by.axiom.description.trimEnd()}${extra}`), null);
  });
}

// M7: "makes … available" must not match "unavailable"
test('M7: "makes the app unavailable" is not the event "makes … available"', () => {
  const d = (w) => `This market will resolve to "Yes" if Apple makes the app ${w} in the EU by the specified date, 11:59 PM ET. Otherwise, this market will resolve to "No".`;
  assert.equal(deadlineRulesForm(d('available')), 'by');
  assert.equal(deadlineRulesForm(d('unavailable')), null);
});

// ── residual gaps R1–R3 (gaps-brief 2026-12-08): structural resolution-sentence check (R-A) and wider
// point-in-time dates (R-B). Probe strings verbatim from the brief; bases are the live Axiom / diplomat rules. ──
const withPara = (base, extra) => `${base.trimEnd()}\n\n${extra}`;
const R_IF = 'If the token is delisted, this market will';
const R1_OUTCOMES = {
  fiftyFiftyWords: 'resolve fifty-fifty.',
  fiftyEnDash: 'resolve 50–50.',
  fiftyColon: 'resolve 50:50.',
  fiftyPercent: 'resolve to 50%.',
  quotedInvalid: 'resolve as "invalid".',
  voided: 'be voided.',
  resolveToVoid: 'resolve to void.',
  na: 'resolve to N/A.',
  unknown: 'resolve to Unknown.',
  tie: 'resolves as a tie.',
  equally: 'resolve equally.',
};
const R1_PROBES = {
  ...Object.fromEntries(Object.entries(R1_OUTCOMES).map(([k, v]) => [k, `${R_IF} ${v}`])),
  cancelledReturned: 'If the token is delisted, the market is cancelled and positions returned.',
};
for (const [name, extra] of Object.entries(R1_PROBES)) {
  test(`R-A: non-Yes override paragraph NOT verified (by + window): ${name}`, () => {
    assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, extra)), null);
    assert.equal(deadlineRulesForm(withPara(LIVE.window.diplomat.description, extra)), null);
  });
}
// the outcome-token path alone (no conditional word in the sentence)
for (const [name, v] of Object.entries(R1_OUTCOMES)) {
  test(`R-A: outcome token without a conditional NOT verified (by + window): ${name}`, () => {
    const extra = `In that case this market will ${v}`;
    assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, extra)), null);
    assert.equal(deadlineRulesForm(withPara(LIVE.window.diplomat.description, extra)), null);
  });
}
// Records the owner's 2026-12-08 decision (R-A token arm only): a conditional word alone (no outcome token) does not
// reject. A later tightening that adopts the conditional arm should flip this test to expect null.
test('R-A: a conditional resolution sentence without an outcome token still verifies (token arm only)', () => {
  for (const extra of ['When the token is delisted, the market resolves immediately.', 'Resolution will instead follow the exchange listing.']) {
    assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, extra)), 'by', extra);
    assert.equal(deadlineRulesForm(withPara(LIVE.window.diplomat.description, extra)), 'window', extra);
  }
});

// R2: point-in-time at the close / end of a date, or persistence to a numeric date (by form)
for (const [name, extra] of Object.entries({
  atCloseOfSpecified: 'The token must be listed at the close of the specified date.',
  atEndOfWritten: 'The token must be tradable at the end of December 31, 2026.',
  throughNumeric: 'The token must keep trading through 12/31/2026.',
})) {
  test(`R-B: live Axiom + point-in-time paragraph NOT verified: ${name}`, () => {
    assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, extra)), null);
  });
}
test('R-B: ISO / abbreviated-month dates and "at the start of" are point-in-time too (by + window)', () => {
  for (const extra of ['The token must keep trading through 2026-12-31.', 'The token must be tradable on Dec. 31, 2026.',
    'The token must stay listed until Sept 30, 2026.', 'The diplomat must be abroad at the start of the listed date.']) {
    assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, extra)), null, extra);
  }
  // window form: the point-in-time check reads the primary paragraph
  const winPara = (x) => LIVE.window.diplomat.description.replace('11:59 PM ET. Otherwise', `11:59 PM ET. ${x} Otherwise`);
  assert.equal(deadlineRulesForm(winPara('The diplomat must be abroad.')), 'window');
  assert.equal(deadlineRulesForm(winPara('The diplomat must be abroad at the end of the listed date.')), null);
  assert.equal(deadlineRulesForm(winPara('The diplomat must be abroad on 12/31/2026.')), null);
});

// R3: a No clause BEFORE "Yes if" in the primary sentence
test('R-A: window primary with a No clause before "Yes if" NOT verified (probe 16)', () => {
  const s = primaryYesSentence(LIVE.window.diplomat.description);
  const rest = s.slice(s.match(/resolve to "Yes" if /).index + 'resolve to "Yes" if '.length);
  const d = LIVE.window.diplomat.description.replace(s, `Unless the launch is later reversed, in which case it will resolve to "No", this market will resolve to "Yes" if ${rest}`);
  assert.notEqual(d, LIVE.window.diplomat.description);
  assert.equal(deadlineRulesForm(d), null);
});
test('R-A: by primary with a No clause before "Yes if" NOT verified (probe 17)', () => {
  const s = primaryYesSentence(LIVE.by.axiom.description);
  const d = LIVE.by.axiom.description.replace(s, 'Notwithstanding any reversal, which resolves the market to "No", this market will resolve to "Yes" if Axiom officially launches a token by 11:59 PM ET on the date specified in the title.');
  assert.notEqual(d, LIVE.by.axiom.description);
  assert.equal(deadlineRulesForm(d), null);
});

// keep-case: a plain resolution-source sentence (no conditional, no outcome token) still verifies
test('R-A: plain resolution-source sentence appended keeps both forms verified', () => {
  const src = 'The primary resolution source for this market will be official information from Axiom; however, a consensus of credible reporting may also be used.';
  assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, src)), 'by');
  assert.equal(deadlineRulesForm(withPara(LIVE.window.diplomat.description, src)), 'window');
});

// ── round 3 (review of d1abc43): I1 a quoted "No" / fifty-fifty with no resolution word; M2 more outcome tokens ──
for (const [name, extra] of Object.entries({
  consideredNo: 'If the token is delisted, this market will be considered "No".',
  defaultNo: 'If the token is delisted, this market will default to "No".',
  countAsNo: 'If the token is delisted, this market will count as "No".',
  beFiftyFifty: 'If the token is delisted, this market will be fifty-fifty.',
  curlyNo: 'If the token is delisted, this market will be considered “No”.',
  fiftySlash: 'If the token is delisted, positions will be 50 / 50.',
})) {
  test(`I1: quoted "No" / fifty-fifty without a resolution word NOT verified (by + window): ${name}`, () => {
    assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, extra)), null);
    assert.equal(deadlineRulesForm(withPara(LIVE.window.diplomat.description, extra)), null);
  });
}
test('I1: primary "Barring a "No" ruling, … resolve to "Yes" if …" NOT verified (by + window)', () => {
  for (const base of [LIVE.by.axiom.description, LIVE.window.diplomat.description]) {
    const s = primaryYesSentence(base);
    const d = base.replace(s, `Barring a "No" ruling, ${s.charAt(0).toLowerCase()}${s.slice(1)}`);
    assert.notEqual(d, base);
    assert.equal(deadlineRulesForm(d), null);
  }
});
for (const [name, v] of Object.entries({
  zero: 'resolve to zero.', numericZero: 'resolve at 0.', numericZeroDot: 'resolve at 0.00.', half: 'resolve at half.',
  pointFive: 'resolve at 0.5.', barePointFive: 'resolve at .5.', draw: 'resolve as a draw.', nullified: 'have its resolution nullified.',
  worthless: 'resolve worthless.', dottedNA: 'resolve to n.a.', notResolveYes: 'not resolve to "Yes".', notBeResolvedYes: 'not be resolved as Yes.',
})) {
  test(`M2: outcome token in a resolution sentence NOT verified (by + window): ${name}`, () => {
    const extra = `In that case this market will ${v}`;
    assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, extra)), null, extra);
    assert.equal(deadlineRulesForm(withPara(LIVE.window.diplomat.description, extra)), null, extra);
  });
}
test('M2: "K3.5" is not a half token; "against" is not a token', () => {
  for (const extra of ['The resolution source will include the K3.5 model card.', 'The resolution will weigh reports for and against.']) {
    assert.equal(deadlineRulesForm(withPara(LIVE.by.axiom.description, extra)), 'by', extra);
  }
});
