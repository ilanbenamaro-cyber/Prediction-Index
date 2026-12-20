// lib/welcome-format.mjs — the /welcome page model (plan 6.1, ruling R1), built from the committed static snapshot
// lib/welcome-snapshot.json (scripts/dry/welcome-snapshot.mjs) — never from a live read. Pure: every word and number the
// page shows is computed here from stored fields (D3), formatted through lib/fmt.mjs; TSX only places it.
// The example is labelled for what it is: the snapshot's project (dev = our test database) and whether the signal was
// counted in the track record. Nothing here claims a live market or a counted result it is not.
import { canonicalJson } from '../core/edges/detect.js';
import { fmtDay, fmtDateTime, fmtDec, fmtPct, fmtShares, fmtUsd, fmtCents } from './fmt.mjs';

/** "Will QFEX launch a token by ___?" → "Will QFEX launch a token by …?" (the stored gamma title keeps the blank). */
export const fillBlank = (t) => (typeof t === 'string' ? t.replace(/_{2,}/g, '…') : '');

/** The part of a leg's question after the shared event title: "…by February 28, 2027?" */
function legTail(question, title) {
  const stem = String(title ?? '')
    .replace(/\s*…\?$/, '')
    .replace(/\s*\S+$/, ''); // drop the shared last word ("by")
  return stem && question.startsWith(stem) ? `…${question.slice(stem.length).trimStart()}` : question;
}

const SOURCE_WORDS = { dev: 'our test database', prod: 'the live record database' };

/**
 * @param {any} snap the parsed lib/welcome-snapshot.json
 */
export function welcomeModel(snap) {
  const e = snap.edge;
  const s = snap.score;
  const t = snap.timing;
  const legs = e.legs.map((l, i) => {
    const won = s.legs[i]?.won;
    return {
      key: `${l.marketId}-${l.side}`,
      side: l.side,
      question: l.question,
      short: legTail(l.question, e.eventTitle),
      buy: `Buy ${fmtShares(e.shares)} ${l.side} at ${l.price == null ? '—' : fmtDec(l.price, 3)}`,
      outcome: won === true ? 'paid $1 a share' : won === false ? 'paid nothing' : 'not settled cleanly',
    };
  });
  const paidLegs = s.legs.filter((l) => l.won === true).length;
  const counted = s.basis === 'qualified' && e.tradable === true;
  const resolved = fmtDay(s.resolvedAt);
  const last = t.windows[t.windows.length - 1];
  return {
    edge: {
      title: e.eventTitle,
      kindNote: `Example: a real edge from ${SOURCE_WORDS[snap.source.project] ?? 'a stored record'}, scored after both legs settled on ${resolved}.`,
      legs,
      promise: `Buying both legs cost ${fmtUsd(e.perShareCost, { digits: 3 })} a share and had to pay at least $${e.payout} a share whichever way it went. ${paidLegs} of ${legs.length} legs paid out.`,
      receipt: [
        { key: 'cost', label: 'Cost of both legs', value: fmtUsd(s.cost) },
        { key: 'fees', label: 'Fees (the worse of two fee models)', value: fmtUsd(s.fees) },
        { key: 'paid', label: 'Paid out at settlement', value: fmtUsd(s.paid) },
        { key: 'pnl', label: 'Result', value: `${fmtUsd(s.pnl, { sign: true })} (${fmtPct(s.ret, { digits: 2, sign: true, floor: false })})` },
      ],
      met: s.promisedMet === true ? 'It paid at least what it promised.' : 'It did not pay what it promised.',
      perShare: `${fmtCents(e.netPerShare, { digits: 2 })} a share after fees: small, and exactly what the books said when it was found.`,
      counted,
      countedNote: counted
        ? 'This signal is part of the counted track record.'
        : 'Not counted in the track record: when it was found, the two dates were not yet proven to follow the same rules, so it was never shown as tradable.',
      booksSha256: e.booksSha256,
      booksCanonical: canonicalJson(e.booksUsed),
      resolutionSha256: s.resolutionSha256,
      foundAt: fmtDateTime(e.computedAt, { year: true }),
    },
    timeline: snap.timeline,
    timing: {
      title: fillBlank(t.title),
      legs: t.legs,
      windows: t.windows,
      hasCurve: true,
      asOf: String(t.fetchedAt).slice(0, 10),
      asOfText: fmtDateTime(t.fetchedAt, { year: true }),
      medianIdx: t.medianIdx,
      rawSha256: t.rawSha256,
      tail: last && last.to == null && last.from ? `${fmtPct(last.probability)} after ${fmtDay(last.from)}, or never.` : null,
    },
  };
}

/**
 * The record's headline for /welcome (shown only while flags.publicTrackRecord is on): counts and rates from the two
 * panels, kept apart, never a dollar total (O4). Pure.
 * @param {{ guaranteed: any, statistical: any }} v a track-record page model
 */
export function recordHeadline(v) {
  const g = v.guaranteed;
  const st = v.statistical;
  const [gk, gn] = g.promisedMetOrWon;
  return {
    guaranteed: gn ? `${gk} of ${gn} guaranteed edges paid at least what they promised.` : 'No guaranteed edge has settled yet.',
    statistical: st.scored ? `${st.scored} statistical signals settled. ${st.verdict?.text ?? 'Too early to call'}.` : 'No statistical signal has settled yet.',
  };
}
