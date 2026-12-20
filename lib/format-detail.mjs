// lib/format-detail.mjs — unit-aware money formatting for the 2c.3 detail view.
//
// Why: core/format.fmtT hardcodes "$X.XXT", which is correct for SpaceX (a cap-in-
// trillions ladder) but WRONG for a generalized ladder denominated in billions
// (Kraken IPO ">$28B") or millions. The ladder LABELS already carry the right
// denomination (the suffix letter), so we derive the scale from them and format the
// headline median/mean/ranges to match — the detail reads naturally for ANY market.
// Pure + server-side (the detail formats before render); unit-tested for T/B/M.
//
// Scope: this covers the numbers the detail formats itself (median/mean/iqr/ranges).
// The stored velocity delta (`analytics.velocity.change_24h.display`) is rendered
// VERBATIM as core produced it — not reformatted here (single source, no drift).
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed (tones, wording, what shows);
// number and date primitives come from lib/fmt.mjs.

import { tailMass, TAIL_MASS_MAX } from '../core/tail-mass.js';
import { fmtUsdCompact, fmtDay } from './fmt.mjs';
import { executableDepth } from '../core/depth.js';
import { ladderRows } from './market-opps-format.mjs';
import { eventTitle as legsTitle } from './screener-format.mjs';

const KNOWN_UNITS = new Set(['T', 'B', 'M', 'K']);

/** Derive the ladder's money unit from the first threshold label's suffix.
 *  Labels look like ">$1.8T" / "$2–2.2T" / ">$28B" / ">$500M" / ">$56K" / ">$90".
 *  The suffix must be ADJACENT to the number (so a trailing word can't be misread).
 *  Falls back to '' (DIMENSIONLESS — never $T: defaulting to T was Bug 1) when the label
 *  carries no recognized suffix, so a bare-dollar ladder (WTI "$90") reads as "$90.00". */
export function unitFromLadder(markets) {
  const label = markets?.[0]?.label ?? '';
  // Percentage-denominated buckets (UK GDP growth) label as ">2%" / "0%–1%" — no '$', no T/B/M/K.
  if (/-?\d[\d.]*\s*%/.test(label)) return '%';
  // The LAST unit letter that immediately follows a digit (so a range label like
  // "$2–2.2T" keys off the trailing "2T", and a bare ">$90" yields no suffix).
  const matches = [...label.matchAll(/\d([TBMK])/gi)];
  const u = matches.length ? matches[matches.length - 1][1].toUpperCase() : '';
  return u && KNOWN_UNITS.has(u) ? u : '';
}

/** "$2.10T" / "$28.00B" / "1.03%" / "n/a". `unit` from unitFromLadder. Percentages carry NO '$'
 *  prefix and no T/B/M/K scaling — the value IS the percentage-point magnitude. */
export function fmtMoney(value, unit) {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  if (unit === '%') return `${value.toFixed(2)}%`;
  return `$${value.toFixed(2)}${unit}`;
}

/** "$2.05–$2.15T" / "0.80%–1.20%" from a {low, high} range object, or null when absent/degenerate.
 *  FIX 6b: a range with lo === hi (a 2-bucket market can collapse the bid/ask or tail range to a
 *  single point) renders that ONE value, not a degenerate "range $100.00–$100.00". */
export function fmtRange(o, unit) {
  if (!o || o.low == null || o.high == null) return null;
  if (o.low === o.high) return fmtMoney(o.low, unit);
  if (unit === '%') return `${o.low.toFixed(2)}%–${o.high.toFixed(2)}%`;
  return `$${o.low.toFixed(2)}–$${o.high.toFixed(2)}${unit}`;
}

/**
 * FIX 2: the rounded NO% label for a binary market. probability_no is an INDEPENDENT NO-side
 * quote — not guaranteed 1−YES (a real overround must stay visible). Rounding YES and NO each to
 * the nearest integer independently can fabricate a false 101%/99% sum on quotes that were actually
 * consistent (e.g. YES 0.601, NO 0.399 → round(60.1)=60, round(39.9)=40 → 100, but YES 0.605/NO
 * 0.395 → 61/40 = 101 even though probability + probability_no = 1.000 exactly). When the two
 * quotes are consistent (sum within 0.5pp of 1) we complement off the rounded YES so the displayed
 * pair always sums to 100; when they genuinely disagree (a real overround), the true rounded NO is
 * shown so the discrepancy stays visible rather than being papered over.
 */
export function noProbLabel(probability, probabilityNo) {
  if (probability == null || !Number.isFinite(probability)) return null;
  if (probabilityNo == null || !Number.isFinite(probabilityNo)) return null;
  const consistent = Math.abs(probability + probabilityNo - 1) < 0.005;
  const pct = consistent ? 100 - Math.round(probability * 100) : Math.round(probabilityNo * 100);
  return `${pct}%`;
}

/**
 * Bug 5: the headline median label. When the adjusted CDF crosses 50% we show the value;
 * when it never does (the median falls OUTSIDE the quoted strike ladder) we say so honestly
 * — "< $lowest" / "> $highest" — instead of a bare "n/a" (mirrors touch boundLabel). The CDF
 * is P(value > X), decreasing: P(>highest) ≥ 0.5 ⇒ median above the top strike; P(>lowest)
 * < 0.5 ⇒ median below the bottom strike.
 */
export function impliedMedianLabel(markets, impliedMedian, unit) {
  if (impliedMedian != null && Number.isFinite(impliedMedian)) return fmtMoney(impliedMedian, unit);
  if (!Array.isArray(markets) || markets.length === 0) return 'n/a';
  const lo = markets[0], hi = markets[markets.length - 1];
  const pHi = hi.adjusted_prob ?? hi.prob;
  const pLo = lo.adjusted_prob ?? lo.prob;
  const pfx = unit === '%' ? '' : '$'; // percent: "> 5%"; dollar: "> $2.4T"
  if (pHi != null && pHi >= 0.5) return `> ${pfx}${hi.threshold}${unit}`;
  if (pLo != null && pLo < 0.5) return `< ${pfx}${lo.threshold}${unit}`;
  return 'n/a';
}

/** Enh 5: a compact human-readable dollar volume ($3.5M / $820K / $1.2B / $42); missing → '' (lib/fmt.mjs fmtUsdCompact). */
export function fmtVolHuman(v) {
  if (v == null || !Number.isFinite(v)) return '';
  return fmtUsdCompact(v);
}

/**
 * Phase 3: a per-threshold survival-probability change (deriveDeltas' d1/d7/d30, a value in
 * [-1,1]) as signed percentage points — "+7.0" / "-20.3" / "0.0". A null/NaN horizon (no
 * matching day in the series) renders as an em dash, NEVER a fabricated 0 (the never-dashes
 * rule cuts the other way here: a real "no data" must be visibly absent, not a false zero).
 */
export function fmtDeltaPp(delta) {
  if (delta == null || !Number.isFinite(delta)) return '—';
  const pp = delta * 100;
  if (pp === 0) return '0.0';
  return `${pp > 0 ? '+' : ''}${pp.toFixed(1)}`;
}

/** Phase 3: the colour class for a delta — 'is-up' / 'is-down' / '' — with a 0.05pp deadband
 *  so sub-tenth-of-a-point noise reads neutral rather than flickering green/red. */
export function deltaSign(delta) {
  if (delta == null || !Number.isFinite(delta)) return '';
  if (delta > 0.0005) return 'is-up';
  if (delta < -0.0005) return 'is-down';
  return '';
}

/**
 * v1 ITEM 3: how much to trust the implied mean at a glance, from |mean − median|. The mean is a
 * bucket-weighted EV with tail-midpoint assumptions; when it sits on top of the median the tails
 * don't move it (trust it), when it diverges, outlier rungs are pulling it (trust it less).
 *   < 0.5% of |median| → "tail-insensitive (≈0)"
 *   > 5%               → "tail-sensitive (+$X) — outlier rungs present"
 *   else               → "tail-insensitive (+$X)"
 */
export function meanRobustnessLabel(mean, median, unit) {
  if (mean == null || median == null || !Number.isFinite(mean) || !Number.isFinite(median)) return '';
  const diff = Math.abs(mean - median);
  const rel = Math.abs(median) > 1e-9 ? diff / Math.abs(median) : 0;
  if (rel < 0.005) return 'tail-insensitive (≈0)';
  const amt = `+$${diff.toFixed(2)}${unit}`;
  return rel > 0.05 ? `tail-sensitive (${amt}) — outlier rungs present` : `tail-insensitive (${amt})`;
}

/** 1.17.0: why a ladder record carries no mean — "can't estimate a mean: 99% of the market's probability is below
 *  $0.1B" — when implied_mean is null and an open tail holds more than TAIL_MASS_MAX; '' otherwise. */
export function tailMeanNote(markets, impliedMean, unit) {
  if (impliedMean != null) return '';
  const t = tailMass(markets);
  if (!t) return '';
  const pfx = unit === '%' ? '' : '$';
  const pct = (p) => `${Math.round(p * 100)}%`;
  if (t.below > TAIL_MASS_MAX && t.below >= t.above) return `can't estimate a mean: ${pct(t.below)} of the market's probability is below ${pfx}${t.lowest.threshold}${unit}`;
  if (t.above > TAIL_MASS_MAX) return `can't estimate a mean: ${pct(t.above)} of the market's probability is above ${pfx}${t.highest.threshold}${unit}`;
  return '';
}

/** v1 ITEM 1: the largest single concentration of probability — the density bucket with the most
 *  mass — as { prob, label } (label = density-panel style: "$A–$B" / "<$A" / ">$A"). Null on empty. */
export function modeBucket(markets, unit) {
  if (!Array.isArray(markets) || markets.length === 0) return null;
  const pfx = unit === '%' ? '' : '$'; // percent buckets carry no '$' prefix ("0–1%", not "$0–1%")
  const buckets = [{ prob: Math.max(0, 1 - (markets[0].adjusted_prob ?? markets[0].prob ?? 0)), label: `<${pfx}${markets[0].threshold}${unit}` }];
  for (let i = 0; i < markets.length; i++) {
    const lo = markets[i].threshold, hi = markets[i + 1]?.threshold;
    buckets.push({ prob: markets[i].bucket_prob ?? 0, label: hi != null ? `${pfx}${lo}–${hi}${unit}` : `>${pfx}${lo}${unit}` });
  }
  return buckets.reduce((top, b) => (b.prob > top.prob ? b : top), buckets[0]);
}

// The narrative sentences live in lib/narrative-format.mjs (PR 3.6); re-exported for existing callers.
export { confidenceSentence, detailNarrative, pointChange, jumpNarrative, synthesizeSignals, binaryNarrative, touchNarrative, categoricalNarrative } from './narrative-format.mjs';

/**
 * DISPLAY FIX (resolved-categorical banner): the winning outcome LABEL(s) for a RESOLVED
 * categorical board, derived from `derived.outcomes` — NOT from `lifecycle.resolved_outcome`.
 * That side channel carries entries shaped `{threshold, outcome:'Yes'|'No'}` with no label at
 * all, which is why the old banner printed the literal string "resolved: Yes" on every resolved
 * categorical board regardless of who actually won.
 *
 * The winner predicate is EXACT SETTLEMENT: a leg's probability (or raw_probability, the
 * guarded-record fallback, when probability is absent) must equal exactly 1. 1 means SETTLED
 * TRUTH — the core only writes 1 once a leg has actually resolved. A confident-but-OPEN leg
 * sitting at 0.99 must NEVER be crowned a winner here. Do NOT loosen this to a near-1 band
 * (e.g. `> 0.95`) — that would fabricate a settlement for a market that hasn't actually settled
 * that leg. If you are relaxing this predicate, you are about to fabricate a settlement.
 *
 * Returns the array of winning labels — empty (`[]`) when nothing has settled to exactly 1 (a
 * degraded/pre-final record still carrying open-market quotes, or a genuine all-No board).
 * Never a guess, never a fallback to a raw side channel. Pure.
 */
export function resolvedCategoricalWinners(outcomes) {
  if (!Array.isArray(outcomes) || outcomes.length === 0) return [];
  return outcomes
    .filter((o) => o && o.label && (o.probability ?? o.raw_probability) === 1)
    .map((o) => o.label);
}

/**
 * Increment 3: a "12d to expiry" label for the detail header, computed at RENDER time from the
 * resolution date already in the record (asset.resolves) — deliberately NOT stored in derived, since
 * the frozen SpaceX derived block is deep-equal'd byte-for-byte by the parity gate. Null when the
 * date is missing or already past (a RESOLVED market shows its resolved banner instead).
 */
export function daysToExpiryLabel(resolves, nowIso = null) {
  if (!resolves) return null;
  const end = Date.parse(resolves);
  const now = nowIso ? Date.parse(nowIso) : Date.now();
  if (!Number.isFinite(end) || !Number.isFinite(now)) return null;
  const days = Math.round((end - now) / 86_400_000);
  if (days < 0) return null;
  return days === 0 ? 'expires today' : `${days}d to expiry`;
}

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';

/** Repair date ranges that lost their punctuation in slug humanization (or a malformed gamma
 *  title): "June 22 28 2026" → "June 22–28, 2026", "June 22 2026" → "June 22, 2026". Conservative —
 *  only fires on a Month-name + bare day(s) + 4-digit year, so a well-formed title is untouched. */
export function humanizeDateRange(str) {
  if (!str) return str;
  return str
    .replace(new RegExp(`\\b(${MONTHS}) (\\d{1,2}) (\\d{1,2}) (\\d{4})\\b`, 'g'), '$1 $2–$3, $4')
    .replace(new RegExp(`\\b(${MONTHS}) (\\d{1,2}) (\\d{4})\\b`, 'g'), '$1 $2, $3');
}

/**
 * Increment 7: interpret a barrier range's WIDTH (as a fraction of the strike axis) as PATH
 * uncertainty — analytically meaningful for a barrier option in a way it is not for a settlement
 * distribution. Wide band → the market prices significant price movement; narrow → contained movement.
 * Returns { label, detail } or null when the fraction is unknown (e.g. a one-sided range).
 */
export function barrierPathUncertainty(widthFraction) {
  if (widthFraction == null || !Number.isFinite(widthFraction)) return null;
  if (widthFraction > 0.30) return { label: 'wide', detail: 'high path uncertainty — market expects significant price movement' };
  if (widthFraction >= 0.10) return { label: 'moderate', detail: 'moderate path uncertainty' };
  return { label: 'narrow', detail: 'low path uncertainty — market expects contained movement' };
}

/**
 * Increment 6: split a survival ladder's rungs into zones by P(>X) for the signal-to-noise collapse —
 * SETTLED_HIGH (≥ settledHigh, ~certain YES), ACTIVE (the signal zone), SETTLED_LOW (≤ settledLow,
 * ~certain NO). The adjusted survival curve is monotonic non-increasing, so high-P rungs lead, active
 * sit in the middle, low-P trail — the zones are contiguous runs. Returns { settledHigh, active,
 * settledLow } arrays of the ORIGINAL rows (ascending by threshold, as passed). Pure.
 */
export function classifyLadderZones(markets, { settledHigh = 0.95, settledLow = 0.05 } = {}) {
  const settledHighRows = [], active = [], settledLowRows = [];
  for (const m of (markets ?? [])) {
    const p = m.prob;
    if (p != null && p >= settledHigh) settledHighRows.push(m);
    else if (p != null && p <= settledLow) settledLowRows.push(m);
    else active.push(m);
  }
  return { settledHigh: settledHighRows, active, settledLow: settledLowRows };
}

/** Bug 7: a human title from an event slug, used ONLY as a fallback when no gamma title is
 *  stored ("how-many-fed-rate-cuts-in-2026" → "How Many Fed Rate Cuts In 2026").
 *  FIX 4: gamma appends a numeric UNIQUIFIER to some slugs to disambiguate duplicate titles
 *  ("strc-hits-100-by-20260618001620693", a millisecond-precision timestamp glued to the slug) —
 *  strip a TRAILING all-digit token of 13+ digits before title-casing so it never leaks into the
 *  display title. 13+ digits is deliberately well above any real year/price/date token (a 4-digit
 *  year, a 2026-06-18 style date fragment) so those are never touched. */
export function titleFromSlug(slug) {
  if (!slug || typeof slug !== 'string') return '';
  const cleaned = slug.trim().replace(/-\d{13,}$/, '');
  const words = cleaned.split(/[-_]+/).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  return humanizeDateRange(words);
}

/** Bug 7: the display title — the stored gamma name when present, else a cleaned slug. Date ranges
 *  are repaired in either case ("June 22 28 2026" → "June 22–28, 2026"). */
export function displayTitle(name, slug) {
  const n = (name ?? '').trim();
  if (n && n !== slug) return humanizeDateRange(n);
  return titleFromSlug(slug) || n || (slug ?? '');
}

/**
 * FIX 4: the display platform brand. Frozen records store the literal 'polymarket' (written
 * before the rebrand), so the subtitle's brand differed per record age depending on when it was
 * computed. This is presentation-only — the STORED record stays 'polymarket' as history/provenance;
 * only the rendered label is normalized to the current brand. Any other stored platform string
 * (a future integration) passes through unchanged.
 */
// ── market title (PR 5.4, VX P1-14) ──────────────────────────────────────────────────────────────────────────────
// Gamma titles of ladder boards carry a blank ("Ink FDV above ___ one day after launch?", "Will Noble launch a token by
// ___?", "by...?"): the blank is where the legs differ. The page fills it with the legs' range, read from the record.
const PLACEHOLDER = /\s*(?:_{2,}|\.{3}|…)\s*/;

/** Replace the first title blank ("___", "...", "…") with `range` (or an ellipsis when there is none). */
export function fillTitlePlaceholder(title, range) {
  if (typeof title !== 'string' || !PLACEHOLDER.test(title)) return title;
  return title
    .replace(PLACEHOLDER, ` ${range || '…'} `)
    .replace(/\s+([?.,!])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const levelText = (v, unit) => `${unit === '%' ? '' : '$'}${Number(v.toFixed(4))}${unit === '%' ? '%' : unit ?? ''}`;

/** The legs' range for the title blank: ladder thresholds, deadline dates or touch levels; null for other shapes. */
export function titleRangeOf(record) {
  const d = record?.snapshot?.derived ?? {};
  const span = (a, b, sep = '–') => (a == null ? null : a === b ? a : `${a}${sep}${b}`);
  if (d.kind === 'deadline_cdf') {
    const ds = (d.legs ?? []).map((l) => l.deadline).filter(Boolean).sort();
    return ds.length ? span(fmtDay(ds[0]), fmtDay(ds[ds.length - 1]), ' – ') : null;
  }
  if (d.kind === 'directional_touch') {
    const lv = [...(d.high_series ?? []), ...(d.low_series ?? [])].map((x) => x?.level).filter(Number.isFinite).sort((a, b) => a - b);
    return lv.length ? span(levelText(lv[0], d.unit), levelText(lv[lv.length - 1], d.unit)) : null;
  }
  if (d.kind == null || d.kind === 'threshold_ladder') {
    const rows = [...(d.markets ?? d.buckets_raw ?? [])].filter((m) => Number.isFinite(m?.threshold)).sort((a, b) => a.threshold - b.threshold);
    const lab = (m) => String(m.label ?? '').replace(/^[\s>≥<≤]+/, '').trim() || null;
    return rows.length ? span(lab(rows[0]), lab(rows[rows.length - 1])) : null;
  }
  return null;
}

/** The page title: the exchange's own title (asset.title), else a real stored name, else (legacy records only) the
 *  slug, humanized. A title blank is filled with the legs' range. */
export function marketTitle(record, slug) {
  const asset = record?.asset ?? {};
  const own = typeof asset.title === 'string' && asset.title.trim() ? asset.title.trim() : null;
  const base = own ?? displayTitle(asset.name, slug ?? asset.id);
  return humanizeDateRange(fillTitlePlaceholder(base, titleRangeOf(record)));
}

// ── edge title (VX P1-14) ────────────────────────────────────────────────────────────────────────────────────────
// An edge stores the gamma event title ("Ink FDV above ___ one day after launch?") and its own legs' questions. The
// blank is filled from the legs, like marketTitle fills it from the board: the words of each leg's question after the
// title's last word before the blank, minus the title's text after the blank ("$500M", "March 31, 2027").

const MAX_FILL = 40;

/** The part of one leg's question that stands in the title's blank; null when the title's anchor word is absent. */
function blankFill(question, before, after) {
  const anchor = before.split(/\s+/).filter(Boolean).pop();
  if (!anchor || typeof question !== 'string') return null;
  const re = new RegExp(`\\b${anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`, 'gi');
  let m, end = -1;
  while ((m = re.exec(question))) end = m.index + m[0].length; // the last occurrence
  if (end < 0) return null;
  let mid = question.slice(end).trim();
  const tail = after.trim();
  if (tail && mid.toLowerCase().endsWith(tail.toLowerCase())) mid = mid.slice(0, mid.length - tail.length).trim();
  mid = mid.replace(/[?.!,]+$/, '').trim();
  return mid && mid.length <= MAX_FILL ? mid : null;
}

/** The fill for an edge's title blank: the two legs of a threshold or deadline pair, low/early first; null otherwise
 *  (an exclusive basket's outcomes are not a range; the blank then becomes "…"). */
export function edgeTitleRange(edge, title) {
  const legs = Array.isArray(edge?.legs) ? edge.legs : [];
  const m = typeof title === 'string' ? title.match(PLACEHOLDER) : null;
  if (!m || legs.length !== 2 || (edge.family !== 'threshold' && edge.family !== 'deadline')) return null;
  const before = title.slice(0, m.index);
  const after = title.slice(m.index + m[0].length);
  const [a, b] = legs.map((l) => blankFill(l?.question, before, after));
  if (!a || !b) return null;
  // detect.js pair order is [YES, NO]: "above" [low, high]; "below" [high, low]; deadline [later, earlier]
  const below = edge.family === 'threshold' && legs.every((l) => /\b(below|under|less than|at most)\b/i.test(l.question));
  const [lo, hi] = edge.family === 'deadline' || below ? [b, a] : [a, b];
  return edge.family === 'deadline' ? `${lo} – ${hi}` : `${lo}–${hi}`;
}

/** An edge's heading: the stored event title (else the legs' shared words) with its blank filled; null when the edge has
 *  no title and no leg text. Cards, the drawer, /edge/[id] and its tab all use it, so "___" never shows. */
export function edgeHeading(edge) {
  const legs = Array.isArray(edge?.legs) ? edge.legs : [];
  const own = typeof edge?.eventTitle === 'string' && edge.eventTitle.trim() ? edge.eventTitle.trim() : null;
  const base = own ?? (legs.length ? legsTitle(legs) : '') ?? '';
  if (!base.trim()) return null;
  return humanizeDateRange(fillTitlePlaceholder(base, edgeTitleRange(edge, base)));
}

/** The table rows of a market page that an opportunity can trade (PR 5.4 two-way links), keyed the way each shape's
 *  table keys its rows: ladder `t<threshold>`, deadline `d:<leg id>`, categorical `o:<label>`, touch `v<level>`. */
export function marketRows(record) {
  const d = record?.snapshot?.derived ?? {};
  if (d.kind === 'deadline_cdf') return (d.legs ?? []).map((l) => ({ key: `d:${l.id}`, label: l.label ?? '', money: null }));
  if (d.kind === 'categorical') return (d.outcomes ?? []).map((o) => ({ key: `o:${o.label}`, label: o.label ?? '', money: null }));
  if (d.kind === 'directional_touch') {
    const mult = { '': 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[d.unit ?? ''] ?? null;
    const levels = [...new Set([...(d.high_series ?? []), ...(d.low_series ?? [])].map((x) => x?.level).filter(Number.isFinite))];
    return levels.map((level) => ({ key: `v${level}`, label: String(level), money: mult == null ? null : level * mult }));
  }
  if (d.kind == null || d.kind === 'threshold_ladder') return Array.isArray(d.markets) ? ladderRows(d.markets, unitFromLadder(d.markets)) : [];
  return [];
}

/** Why a market page has no price history yet, by its backfill status (PR 5.4, VX P1-1). Opening a market starts a
 *  rebuild of its daily history from Polymarket's price record (lib/trigger-backfill.mjs), so for a market nobody has
 *  opened before the history starts with this view. null = nothing to explain (the chart's own collecting copy). */
export function historyEmptyText(backfillStatus) {
  if (backfillStatus === 'done') return null;
  if (backfillStatus === 'no_history') return 'Polymarket has no price history for this market yet. Daily points are added from today.';
  if (backfillStatus === 'failed') return 'Polymarket’s price history could not be loaded for this market. It is tried again the next time this page opens.';
  return 'History starts when this market is first viewed: its past daily prices are being loaded from Polymarket now. Reload in a minute.';
}

/** The exchange the market trades on (VX P2-4): the data source is the platform, so the subtitle names it. Stored
 *  configs say 'polymarket' (older) or 'prediction index' (the product name, written into configs after the rebrand);
 *  both mean Polymarket. Other values pass through. */
export function platformLabel(p) {
  if (p == null || p === 'polymarket' || p === 'prediction index') return 'Polymarket';
  return p;
}

/**
 * Bug 6: the converged "settlement zone" of a near-settled ladder — the bucket holding the
 * most probability mass (where the value has essentially settled). Buckets mirror the density
 * panel: a '<lowest' complement, the interior $lo–$hi buckets, and a '>top' tail. Returns
 * { lo, hi, prob, kind:'below'|'between'|'above' } (lo/hi are thresholds; ±Infinity at the ends)
 * or null for an empty ladder. Pure — unit-tested; the label is formatted at the call site.
 */
export function settlementZone(markets) {
  if (!Array.isArray(markets) || markets.length === 0) return null;
  const buckets = [
    { lo: -Infinity, hi: markets[0].threshold, prob: Math.max(0, 1 - (markets[0].adjusted_prob ?? markets[0].prob ?? 0)), kind: 'below' },
  ];
  for (let i = 0; i < markets.length; i++) {
    const lo = markets[i].threshold;
    const hi = markets[i + 1]?.threshold ?? Infinity;
    buckets.push({ lo, hi, prob: markets[i].bucket_prob ?? 0, kind: hi === Infinity ? 'above' : 'between' });
  }
  return buckets.reduce((top, b) => (b.prob > top.prob ? b : top), buckets[0]);
}

/** Human label for a settlement zone in the ladder's unit: "$2.0–2.2T" / "< $1.4T" / "> $3.0T"
 *  (percent buckets carry no '$': "0–1%" / "< 0%"). */
export function settlementZoneLabel(zone, unit) {
  if (!zone) return 'n/a';
  const pfx = unit === '%' ? '' : '$';
  if (zone.kind === 'below') return `< ${pfx}${zone.hi}${unit}`;
  if (zone.kind === 'above') return `> ${pfx}${zone.lo}${unit}`;
  return `${pfx}${zone.lo}–${zone.hi}${unit}`;
}

/** The age of an acted-on price (PR 4.6, DQ P1-8): "as of 7 min ago" from the record's as-of instant, at minute
 *  resolution ("as of <1 min ago", "as of 3 h 12 min ago", "as of 2 d 4 h ago"), or null when either instant is
 *  unknown. A clock a little behind the server (negative age) reads "<1 min". */
export function priceAgeLabel(asOfIso, nowMs) {
  const t = Date.parse(asOfIso ?? '');
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return null;
  const min = Math.floor(Math.max(0, nowMs - t) / 60_000);
  if (min < 1) return 'as of <1 min ago';
  if (min < 60) return `as of ${min} min ago`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return m ? `as of ${h} h ${m} min ago` : `as of ${h} h ago`;
  const d = Math.floor(h / 24), rh = h % 24;
  return rh ? `as of ${d} d ${rh} h ago` : `as of ${d} d ago`;
}

/** Executable depth for the volume card (methodology 1.20.0): "±1¢ $1.2K · ±5¢ $40K" (the thinner half of the
 *  dominant leg's book at each band), or null when the record has no two-sided depth reading. */
export function depthLabel(liquidity) {
  const near = executableDepth(liquidity?.depth ?? null, '1c'), wide = executableDepth(liquidity?.depth ?? null, '5c');
  if (near == null || wide == null) return null;
  return `±1¢ ${fmtVolHuman(near)} · ±5¢ ${fmtVolHuman(wide)}`;
}
