// scripts/deadline-allowlist-dry.mjs — READ-ONLY dry scan of the deadline allow-list (no env, no DB, no writes).
// Live gamma walk -> text-only classifier -> live /books -> detectEdges, then reports what the allow-list verifies.
// Usage: node scripts/deadline-allowlist-dry.mjs [--json out.json] [--samples N]
// Design: docs/2026-12-deadline-allowlist-design-review.md
import { writeFileSync } from 'node:fs';
import { createPoller } from '../lib/ingest/poller.mjs';
import { classifyEventStructure, primaryYesSentence } from '../core/edges/structure.js';
import { detectEdges, deadlinePairVerified } from '../core/edges/detect.js';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const samples = Number(arg('--samples') ?? 10);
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
const report = {
  at: new Date(now).toISOString(), walkMs: now - t0, events: events.length,
  deadlineBoards: boards.length, rulesWindow: allowed.length, rulesRejected: rejected.length,
  boardsWithAVerifiedPair: boards.filter((s) => s.legs.some((a, i) => s.legs.slice(i + 1).some((b) => deadlinePairVerified(s, b, a)))).length,
  pairs, pairsVerified,
  edges: edges.length, edgesByReason: byReason,
  verifiedEdges: edges.filter((e) => e.deadlineVerified).map((e) => ({ title: e.title, tradable: e.tradable, reason: e.reason, net: e.net, shares: e.shares, legs: e.legs.map((l) => `${l.side} ${l.question}`) })),
  sampleAllowed: allowed.slice(0, samples).map((s) => ({ title: s.eventTitle, rule: sentenceOf(s) })),
  sampleRejected: rejected.slice(0, samples).map((s) => ({ title: s.eventTitle, rule: sentenceOf(s) })),
};
const out = arg('--json');
if (out) writeFileSync(out, JSON.stringify({ ...report, allowedTitles: allowed.map((s) => s.eventTitle) }, null, 1));
console.log(JSON.stringify(report, null, 1));
