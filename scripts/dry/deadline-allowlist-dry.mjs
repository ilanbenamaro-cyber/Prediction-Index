// scripts/dry/deadline-allowlist-dry.mjs — READ-ONLY dry scan of the deadline allow-list (no env, no DB, no writes).
// Live gamma walk -> text-only classifier -> live /books -> detectEdges, then reports what the allow-list verifies.
// Usage: node scripts/dry/deadline-allowlist-dry.mjs [--json out.json] [--baseline prev.json] [--samples N]
// --json also writes verdicts {eventId: 'window'|'by'|null}; --baseline adds lost (verified there, not now) and gained.
// Design: notes/2026-12-deadline-allowlist-design-review.md
import { readFileSync, writeFileSync } from 'node:fs';
import { createPoller } from '../../lib/ingest/poller.mjs';
import { classifyEventStructure, primaryYesSentence, deadlineRulesForm } from '../../core/edges/structure.js';
import { detectEdges, deadlinePairVerified } from '../../core/edges/detect.js';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const samples = Number(arg('--samples') ?? 10);
// fail loud BEFORE the ~70 s walk: a flag given without a value, or a baseline that is missing / not JSON
const die = (msg) => { console.error(`deadline-allowlist-dry: ${msg}`); process.exit(1); };
for (const k of ['--json', '--baseline', '--samples']) {
  const i = process.argv.indexOf(k);
  if (i > 0 && (process.argv[i + 1] == null || process.argv[i + 1].startsWith('--'))) die(`${k} needs a value`);
}
const basePath = arg('--baseline');
let base = null;
if (basePath) {
  try { base = JSON.parse(readFileSync(basePath, 'utf8')); } catch (e) { die(`cannot read baseline ${basePath}: ${e.message}`); }
  if (!base || typeof base !== 'object' || (!base.verdicts && !Array.isArray(base.allowedTitles))) {
    die(`baseline ${basePath} has neither "verdicts" nor "allowedTitles"`);
  }
}
const poller = createPoller({ userAgent: 'prediction-index/1.0 (deadline allow-list dry scan, read-only)' });

const t0 = Date.now();
const events = await poller.listUniverse();
const byId = new Map(events.map((e) => [String(e.id), e]));
const boards = events.map(classifyEventStructure).filter((s) => s && s.family === 'deadline');

let pairs = 0, pairsVerified = 0;
for (const s of boards) for (let i = 0; i < s.legs.length; i++) for (let j = i + 1; j < s.legs.length; j++) {
  pairs++; if (deadlinePairVerified(s, s.legs[j], s.legs[i])) pairsVerified++;
}
const tokens = [...new Set(boards.flatMap((s) => s.legs.flatMap((l) => [l.yesToken, l.noToken])))];
const books = await poller.getBooks(tokens);
const now = Date.now();
const edges = boards.flatMap((s) => detectEdges(s, books, { feeFnOf: poller.feeFnOf, now }).map((e) => ({ ...e, title: s.eventTitle })));
const byReason = {};
for (const e of edges) byReason[e.reason ?? 'tradable'] = (byReason[e.reason ?? 'tradable'] ?? 0) + 1;

const sentenceOf = (s) => primaryYesSentence(byId.get(String(s.eventId))?.markets?.[0]?.description) ?? '(no single "resolve to Yes if" sentence)';
const allowed = boards.filter((s) => s.rulesWindow), rejected = boards.filter((s) => !s.rulesWindow);
// a verified board's legs all share one rules form, so the first leg's description names it; unverified boards are null
const formOf = (s) => (s.rulesWindow ? deadlineRulesForm(byId.get(String(s.eventId))?.markets?.[0]?.description) : null);
const verdicts = Object.fromEntries(boards.map((s) => [String(s.eventId), formOf(s)]));
const boardsByForm = { window: 0, by: 0, none: 0 };
for (const f of Object.values(verdicts)) boardsByForm[f ?? 'none']++;
const report = {
  at: new Date(now).toISOString(), walkMs: now - t0, events: events.length,
  deadlineBoards: boards.length, rulesWindow: allowed.length, rulesRejected: rejected.length,
  boardsWithAVerifiedPair: boards.filter((s) => s.legs.some((a, i) => s.legs.slice(i + 1).some((b) => deadlinePairVerified(s, b, a)))).length,
  boardsByForm, pairs, pairsVerified,
  edges: edges.length, edgesByReason: byReason,
  verifiedEdges: edges.filter((e) => e.deadlineVerified).map((e) => ({ title: e.title, tradable: e.tradable, reason: e.reason, net: e.net, shares: e.shares, legs: e.legs.map((l) => `${l.side} ${l.question}`) })),
  sampleAllowed: allowed.slice(0, samples).map((s) => ({ title: s.eventTitle, rule: sentenceOf(s) })),
  sampleRejected: rejected.slice(0, samples).map((s) => ({ title: s.eventTitle, rule: sentenceOf(s) })),
};
if (base) {
  // title-matched; a baseline without `verdicts` (the pre-D36 script) is read from allowedTitles, all of them window form
  const was = new Map(base.verdicts
    ? Object.entries(base.verdicts).filter(([, f]) => f).map(([id, f]) => [base.titles?.[id] ?? id, f])
    : (base.allowedTitles ?? []).map((t) => [t, 'window']));
  const nowTitles = new Set(allowed.map((s) => s.eventTitle));
  report.lost = [...was].filter(([t]) => !nowTitles.has(t)).map(([title, w]) => ({ title, was: w,
    rule: sentenceOf(boards.find((s) => s.eventTitle === title) ?? {}) }));
  report.gained = allowed.filter((s) => !was.has(s.eventTitle)).map((s) => ({ title: s.eventTitle, form: formOf(s), rule: sentenceOf(s) }));
}
const out = arg('--json');
if (out) writeFileSync(out, JSON.stringify({ ...report, verdicts, titles: Object.fromEntries(boards.map((s) => [String(s.eventId), s.eventTitle])), allowedTitles: allowed.map((s) => s.eventTitle) }, null, 1));
console.log(JSON.stringify(report, null, 1));
