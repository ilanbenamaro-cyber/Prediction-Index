// core/edges/structure.js — TEXT-ONLY structure classifier + same-rules guard (pure, no I/O).
//
// Decides whether a Polymarket event is a nested-deadline board, a threshold ladder, or a
// mutually-exclusive (negRisk) board from question/description text ONLY — never prices.
// (assessExclusivity only calls a board nested when its prices are already monotone, so
// contradicting boards fall through it; this classifier is the price-independent verdict.)

import { parseByDeadline } from '../categorical.js';
import { parseBucketLeg } from '../bucket.js';
import { parseClobTokenIds, ladderShapeFromMarkets } from '../fetch.js';

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MASKS = [
  /\$\s?\d[\d,]*(?:\.\d+)?\s?[kmbt]?\b/g,                                   // money
  /-?\d+(?:\.\d+)?\s*%/g,                                                    // percent
  new RegExp(`\\b${MONTH}\\.?(?:\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d))?(?:,?\\s*\\d{4})?\\b`, 'g'), // month [day] [year]
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,                                     // numeric dates
  /\bq[1-4](?:\s*,?\s*\d{4})?\b/g,                                           // quarters
  /\b\d{4}\b/g,                                                              // bare years
];

function maskText(s) {
  let t = String(s ?? '').toLowerCase();
  for (const re of MASKS) t = t.replace(re, '§');
  return t.replace(/§(?:\s*§)+/g, '§').replace(/\s+/g, ' ').trim();
}

const rs = (m) => String(m?.resolutionSource ?? '').trim();

/** Same-rules guard. Every leg must share resolutionSource (missing == '' ); for deadline/threshold
 *  the descriptions must also be identical after masking dates/money/percents. For exclusive the
 *  descriptions name different outcomes by design, so only resolutionSource is compared. */
export function sameRules(markets, family) {
  if (!Array.isArray(markets) || markets.length < 2) return false;
  const src = rs(markets[0]);
  if (!markets.every((m) => rs(m) === src)) return false;
  if (family === 'exclusive') return true;
  const d0 = maskText(markets[0].description);
  return markets.every((m) => maskText(m.description) === d0);
}

function distinct(keys) {
  return new Set(keys).size === keys.length;
}

function toLeg(m, key, tokens) {
  return {
    marketId: m.id, question: m.question, key,
    yesToken: String(tokens[0]), noToken: String(tokens[1]),
    endDate: m.endDate ?? null,
    ...(m.slug ? { slug: String(m.slug) } : {}), // display only (Polymarket link), omitted when absent
  };
}

// Text-only placeholder rule (spike-measured on live data: "Person AC" etc.).
const PLACEHOLDER_LABEL = /^(person|candidate|option|team|player|company|outcome|party|choice|name)\s+[a-z0-9]{1,3}$/i;
const isPlaceholderLabel = (m) => PLACEHOLDER_LABEL.test(String(m.groupItemTitle ?? m.question ?? '').trim());

/** True only for exactly two tokens AND outcomes exactly [Yes, No] (case-insensitive). */
function isYesNo(m, tokens) {
  if (!tokens || tokens.length !== 2) return false;
  let o = m.outcomes;
  try { if (typeof o === 'string') o = JSON.parse(o); } catch { return false; }
  return Array.isArray(o) && o.length === 2 && String(o[0]).toLowerCase() === 'yes' && String(o[1]).toLowerCase() === 'no';
}

const NEGATION_RE = /\b(not|never|fail|fails|failed|no|nothing|neither|nor|cannot|can't|won't|doesn't|isn't|aren't|wasn't|without)\b|n't\b/i;
const hasNegation = (rows) => rows.some((r) => NEGATION_RE.test(String(r.m.question ?? '')));
const norm = (t) => t.replace(/§(?:\s*§)+/g, '§').replace(/\s+/g, ' ').trim();
/** DEADLINE template: mask ONLY date-like tokens; money/percent must match exactly across legs. */
const dateMask = (q) => norm(MASKS.slice(2).reduce((t, re) => t.replace(re, '§'), String(q ?? '').toLowerCase()));
const sameDeadlineTemplate = (rows) => rows.every((r) => dateMask(r.m.question) === dateMask(rows[0].m.question));
/** THRESHOLD template: exactly ONE $<number> token per leg, masked; everything else must match exactly. */
function thresholdTemplate(q) {
  const t = String(q ?? '').toLowerCase();
  const re = new RegExp(MASKS[0].source, 'g');
  if ((t.match(re) ?? []).length !== 1) return null;
  return norm(t.replace(re, '§'));
}
const sameThresholdTemplate = (rows) => {
  const t = rows.map((r) => thresholdTemplate(r.m.question));
  return t[0] != null && t.every((x) => x === t[0]);
};

// Persistence/window wording reverses or breaks nesting ("remain ... by", "after X but by Y").
const WINDOW_RE = /\b(remain|remains|still|stay|stays|keep|keeps|continue|continues|through|until|after|from|between|during|only)\b/i;
const dateTokenCount = (q) => {
  const t = MASKS.slice(2).reduce((x, re) => x.replace(re, '§'), String(q ?? '').toLowerCase());
  return (t.match(/§/g) ?? []).length;
};

/** Date FORM of a deadline question, mirroring parseByDeadline's precedence on the text after
 *  by/before: 'full' (month+day+year, or numeric), 'month' (month+year), 'quarter', 'year'
 *  ("before 2027", "end of 2026"). Mixed forms do not nest by key ("before 2027" keys to Dec 31). */
export function deadlineDateForm(question) {
  const m = String(question ?? '').toLowerCase().match(/\b(?:by|before)\b([^?]*)/);
  if (!m) return null;
  const s = m[1];
  if (/end of \d{4}/.test(s)) return 'year';
  const md = s.match(/(january|february|march|april|may|june|july|august|september|october|november|december)\s*(?:(\d{1,2})(?:st|nd|rd|th)?(?!\d))?(?:,?\s*(\d{4}))?/);
  if (md) return md[2] ? 'full' : 'month';
  const num = s.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (num && Number(num[1]) >= 1 && Number(num[1]) <= 12 && Number(num[2]) >= 1 && Number(num[2]) <= 31) return 'full';
  if (/q[1-4]/.test(s)) return 'quarter';
  if (/\d{4}/.test(s)) return 'year';
  return null;
}

// ── Deadline allow-list (design docs/2026-12-deadline-allowlist-design-review.md, owner-approved 2026-12-07) ──
// A deadline pair nests only if the RULES define a growing window. Text-only, reject-first: anything not
// recognised here is unverified. Fixtures: test/fixtures/deadline-rules-live.json (live wording).
const YES_IF_RE = /resolve to\s*["“”'‘’]?yes["“”'‘’]?\s+if\b/i;
// sentence ends at . ! ? + whitespace + capital/quote — but not after an initial ("U.S.") or a common abbreviation
const SENTENCE_SPLIT = /(?<!\b[A-Z]\.)(?<!\b(?:Inc|Corp|Ltd|Co|Jr|Sr|St|Mr|Mrs|Ms|Dr|vs|No)\.)(?<=[.!?])\s+(?=[A-Z"“'‘(])/;
const DATE_WORDS = String.raw`(?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}(?:st|nd|rd|th)?,? \d{4}`;
const TZ_ON = String.raw`(?:11:59 ?(?:pm|p\.m\.)(?: [a-z()]+){0,4} on )`;
// START = market creation only: a written start date can differ per leg (tranches, not nested windows) and the
// date mask in sameRules would hide it (final review, 2026-12-07).
const W_START = String.raw`(?:market creation|(?:the )?creation of (?:this|the) market|this market(?:'|’)s creation)`;
const W_END = String.raw`(${TZ_ON}?the (?:specified|listed|stated) date|${TZ_ON}?the date specified in the (?:title|question)|${DATE_WORDS})`;
const WINDOW_RES = [
  new RegExp(String.raw`\bbetween ${W_START},? and ${W_END}`, 'i'),
  new RegExp(String.raw`\bfrom ${W_START},? (?:until|to|through) ${W_END}`, 'i'),
];
const RULES_REJECT_RE = /\b(?:as of|remains?|still|continu\w*|at the time of|closing (?:price|value))\b/i;
// non-monotone conditions: negated, universal, aggregate or last-value (a decreasing condition breaks nesting)
const CONDITION_REJECT_RE = /\b(?:no|not|never|none|nothing|neither|nor|without|fails? to|every|each|all|average|mean|median|net|most|last|hold|holds|only)\b|n['’]t\b/i;
const QUOTED_NO_RE = /["“”'‘’]no\.?["“”'‘’]/gi;
// date forms for the point-in-time / persistence REJECT checks only (never an accepted END): D33's END forms plus
// abbreviated months, numeric "12/31/2026" and ISO "2026-12-31" (gaps-brief R-B)
const ABBR_DATE = String.raw`(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.? \d{1,2}(?:st|nd|rd|th)?,? \d{4}`;
const NUM_DATE = String.raw`\d{1,2}\/\d{1,2}\/\d{2,4}\b|\d{4}-\d{2}-\d{2}\b`;
const POINT_DATE = String.raw`(?:(?:the )?(?:specified|listed|stated|resolution) date|(?:the )?date specified(?: in the (?:title|question))?|${DATE_WORDS}|${ABBR_DATE}|${NUM_DATE})`;
// point-in-time on a date, outside the matched window END ("on December 31, 2026", "on the specified date",
// "at the close of the specified date", "on 12/31/2026")
const ON_DATE_RE = new RegExp(String.raw`\b(?:on|at the (?:close|end|start) of) ${POINT_DATE}`, 'i');
// rules that defer to text we cannot read (an external rules document, a sub-condition list)
const EXTERNAL_RULES_RE = /\bfull rules\b|\b(?:conditions|criteria) (?:listed|described|set out) below\b/i;
const WRITTEN_DATE_RE = new RegExp(String.raw`^${DATE_WORDS}$`, 'i');
// ── D36 "by" form (design docs/2026-12-deadline-by-rule-design-review.md, owner-approved 2026-12-08) ──
// "by <END>" with D33's END forms; the primary sentence must carry exactly one ("by law enforcement" doesn't count)
const BY_END_RE = new RegExp(String.raw`\bby ${W_END}`, 'gi');
// start words: a bare "by" has no start, so any start wording outside "by <END>" is unrecognised
const BY_START_RE = /\b(?:between|from|since|after|following|starting|beginning|before|prior to)\b/i;
// comparison words: a threshold condition is not a one-off event
const BY_COMPARE_RE = /\b(?:above|below|greater than|less than|more than|at least|at most|or more|or less|higher than|lower than|equal to)\b/i;
// state verbs: a condition that can stop being true breaks nesting
const BY_STATE_RE = /\b(?:ceases?|leaves?|left|dissolved|in effect|takes effect|unable|reinstated|scheduled|recognizes?|ends?|falls?|has been|have been|becomes?|is out|is ranked|controls?|is in office)\b/i;
// event verbs: one-off events that stay done once they happen (at least one required)
const BY_EVENT_RE = /\b(?:launches|is launched|completes|announces|is announced|releases|is released|is made available|makes (?:[\w ]{1,40} )?available|signs|is reached|withdraws|performs|grants|is declared|is called|agrees|commits|is passed|is sentenced|is convicted|enters|is arrested|is detained|delivers|has delivered|occurs|scores|pleads guilty|awards|is activated|adds|arrives|departs|is sworn in|confirms|is confirmed|designates|publishes|issues|files|submits|takes a qualifying|is traded|is impeached)\b/i;
// state copula: is/are/was/were/be/being not followed by an allow-listed participle ("is CEO", "is available")
const BY_COPULA_RE = /\b(?:is|are|was|were|be|being)\b(?!\s+(?:made|launched|announced|released|reached|declared|called|passed|sentenced|convicted|arrested|detained|confirmed|activated|sworn|traded|impeached)\b)/i;
// announcement content ("announces that he is running …") up to the "by <END>" phrase: exempt from the copula check
const BY_ANNOUNCED_CONTENT_RE = /\bannounc(?:es|ed) that\b.*$/i;
// persistence connectives outside "by <END>": the condition must hold over time, not happen once
const BY_PERSIST_RE = /\b(?:until|through|during|while|stays?|keeps?)\b/i;
// persistence up to a date anywhere in the description (same sentence): "stay tradable through the specified date"
const BY_PERSIST_DATE_RE = new RegExp(String.raw`\b(?:stays?|keeps?|until|through|during|while)\b.*?\b${POINT_DATE}`, 'i');
// "and" in the condition (between "Yes if" and "by <END>") can join a state to the event ("leads … and announces")
const BY_AND_RE = /\band\b/i;
// the only text allowed after "by <END>": [, [at] 11:59 PM <tz>] | (ET) | ET, then [, as confirmed by … sources], then "."
const BY_TAIL_RE = /^(?:,? (?:at )?11:59 ?(?:PM|pm|p\.m\.) (?:ET|EST|EDT|UTC|GMT|(?:[A-Z][a-z]+ ){1,2}(?:Standard|Daylight) Time)| \(ET\)| ET)?(?:, as confirmed by official company announcements and credible news sources)?\.$/;
// a No-outcome sentence: a standalone "No" (any quotes) plus resolution wording; outside the primary sentence it may
// override the Yes path (both forms)
const NO_WORD_RE = /\bno\b/i;
const NO_OUTCOME_RE = /\b(?:resolv\w*|resolution|outcome|settle\w*|void\w*)\b/i;
// the only exempt No sentence: the plain default "Otherwise, this market / the market / it will resolve to "No"."
// overrides with no standalone "No" (final review F2); a bare "invalid" is NOT one ("judicial invalidation")
const OVERRIDE_RE = /(?:\b50-50|\b50\/50|\bresolv\w* (?:as )?(?:invalid|void|negatively)\b|\brefund\w*)/i;
const NO_DEFAULT_RE = /^Otherwise,? (?:this market|the market|it) will (?:immediately )?resolve to ["“”'‘’]No(?:\.["“”'‘’]|["“”'‘’]\.)$/i;
// R-A (gaps-brief, structural; owner 2026-12-08: outcome-token arm only): a "resolution sentence" mentions how the
// market resolves; it rejects when it carries any non-Yes outcome token. Only the exact default line and the
// primary's own "Yes if" phrase pass. (A conditional-word arm was measured at +68 boards lost and not adopted.)
const RESOLUTION_MENTION_RE = /\b(?:resolv\w*|resolution|outcome|settle\w*|void\w*|refund\w*|cancel\w*|annul\w*|payout|pays? out)\b/i;
const NON_YES_OUTCOME_RE = new RegExp([
  String.raw`\bno\b|\b50\b|\bfifty\b|%|\bvoid\w*|\binvalid\w*|\brefund\w*|\bcancel\w*|\bannul\w*|\bn\/?a\b|\bn\.a\.?|\bunknown\b`,
  String.raw`\btie\b|\bequal\w*|\bsplit\b|\bnegativ\w*|\bzero\b|\b0(?:\.0+)?\b|(?<![\w.])0?\.5\b|\bhalf\b|\bdraw\b|\bnull\w*|\bworthless\b`,
  String.raw`\bnot (?:be )?resolv\w* (?:to |as )?["“”'‘’]?yes`,
].join('|'), 'i');
// I1: a quoted "No" or a fifty-fifty outcome rejects in ANY sentence (no resolution word needed), except the exact
// default line; the primary sentence is read without its "Yes if" phrase ("Barring a "No" ruling, …")
const ANY_NON_YES_RE = /["“”'‘’]no\.?["“”'‘’]|\bfifty\b|\b50\s*[-–:/]\s*50\b/i;

/** The single sentence of the rules containing `resolve to "Yes" if`, else null. Occurrences are counted over the
 *  WHOLE description (a second one anywhere, even in the same sentence, is ambiguous -> null). */
export function primaryYesSentence(description) {
  const text = String(description ?? '');
  const yesIfAll = new RegExp(YES_IF_RE.source, 'gi');
  if ((text.match(yesIfAll) ?? []).length !== 1) return null;
  for (const para of text.split(/\n\s*\n/)) {
    for (const s of para.replace(/\s+/g, ' ').trim().split(SENTENCE_SPLIT)) if (YES_IF_RE.test(s)) return s;
  }
  return null;
}

/** All sentences of the description, paragraph by paragraph, whitespace-normalised. */
function sentencesOf(description) {
  return String(description).split(/\n\s*\n/).flatMap((para) => para.replace(/\s+/g, ' ').trim().split(SENTENCE_SPLIT));
}

/** True when a sentence other than the primary one names a "No" outcome (except the plain default restatement) or
 *  an override outcome (50-50 / invalid / void / negatively / refund). The primary sentence is checked too, on its
 *  text after the "Yes if" match (a No clause merged across "U.S." / "Inc." or joined by ";" / ", unless").
 *  A merged "No." + "If …" sentence is not the plain restatement, so it counts. */
function hasNoOverride(description) {
  for (const s of sentencesOf(description)) {
    const yesIf = s.match(YES_IF_RE);
    const t = yesIf ? s.slice(yesIf.index + yesIf[0].length) : s;
    if (OVERRIDE_RE.test(t)) return true;
    if (NO_WORD_RE.test(t) && NO_OUTCOME_RE.test(t) && (yesIf || !NO_DEFAULT_RE.test(s))) return true;
  }
  return false;
}

/** R-A: true when any resolution sentence (every sentence; the primary one with its `resolve to "Yes" if` phrase
 *  removed, text before AND after it) has a non-Yes outcome token (no / 50 / fifty / % / void / invalid / …), or
 *  when any such sentence, resolution word or not, has a quoted "No" or a fifty-fifty (I1). The exact default
 *  `Otherwise, … resolve to "No".` line is the only exempt sentence. New override wordings reject by default. */
function hasResolutionOverride(description, primary) {
  for (const s of sentencesOf(description)) {
    if (s !== primary && NO_DEFAULT_RE.test(s)) continue;
    const t = s === primary ? s.replace(YES_IF_RE, ' ') : s;
    if (ANY_NON_YES_RE.test(t)) return true;
    if (!RESOLUTION_MENTION_RE.test(t)) continue;
    if (NON_YES_OUTCOME_RE.test(t)) return true;
  }
  return false;
}

/** { form: 'window' | 'by', end } when the description passes every allow-list check of one form, else null. */
function deadlineRules(description) {
  const s = primaryYesSentence(description);
  if (!s) return null;
  if (EXTERNAL_RULES_RE.test(String(description))) return null;
  if (hasNoOverride(description)) return null;
  if (hasResolutionOverride(description, s)) return null;
  const para = String(description).split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).find((p) => p.includes(s)) ?? s;
  if (RULES_REJECT_RE.test(para)) return null;
  if (CONDITION_REJECT_RE.test(para.replace(QUOTED_NO_RE, ''))) return null;
  const m = WINDOW_RES.map((re) => s.match(re)).find(Boolean);
  if (!m) return deadlineByRules(description, s);
  if (ON_DATE_RE.test(para.replace(m[0], ''))) return null;
  return { form: 'window', end: m[1] };
}

/** D36 "by" form: a one-off event verb, exactly one "by <END>", no start / comparison / state / copula / persistence
 *  wording in the primary sentence, and no "on <date>" or persistence-up-to-a-date wording in any other sentence.
 *  Called only when no D33 window matched. */
function deadlineByRules(description, s) {
  if (RULES_REJECT_RE.test(String(description).replace(/\s+/g, ' '))) return null;
  const bys = [...s.matchAll(BY_END_RE)];
  if (bys.length !== 1) return null;
  const [phrase, end] = bys[0];
  // point-in-time / persistence wording anywhere outside "by <END>" and the default "Otherwise … No" line (F3)
  const others = sentencesOf(description).filter((x) => !NO_DEFAULT_RE.test(x)).map((x) => (x === s ? x.replace(phrase, '') : x));
  if (others.some((x) => ON_DATE_RE.test(x) || BY_PERSIST_DATE_RE.test(x))) return null;
  const before = s.slice(0, bys[0].index), after = s.slice(bys[0].index + phrase.length);
  const rest = `${before} ${after}`;
  if (BY_START_RE.test(rest) || BY_COMPARE_RE.test(rest) || BY_STATE_RE.test(rest)) return null;
  if (BY_PERSIST_RE.test(rest)) return null;
  if (!BY_TAIL_RE.test(after)) return null;
  const yesIf = before.match(YES_IF_RE);
  if (!yesIf || BY_AND_RE.test(before.slice(yesIf.index + yesIf[0].length))) return null;
  if (!BY_EVENT_RE.test(rest)) return null;
  if (BY_COPULA_RE.test(`${before.replace(BY_ANNOUNCED_CONTENT_RE, '')} ${after}`)) return null;
  return { form: 'by', end };
}

/** Which allow-listed rules form the description has ('window' = D33, 'by' = D36), else null. */
export function deadlineRulesForm(description) {
  return deadlineRules(description)?.form ?? null;
}

/** The rules' END text ("the specified date", "December 31, 2026", …) when the description passes every
 *  allow-list check of either form, else null. */
export function deadlineWindowEnd(description) {
  return deadlineRules(description)?.end ?? null;
}

/** True only when the rules pass the D33 window form or the D36 "by" form. */
export function deadlineRulesWindow(description) {
  return deadlineRulesForm(description) !== null;
}

/** Creation interval of one leg: [min, max] of gamma createdAt / startDate in ms; null if either is unusable. */
export function legCreatedRange(m) {
  const a = Date.parse(m?.createdAt), b = Date.parse(m?.startDate);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { lo: Math.min(a, b), hi: Math.max(a, b) };
}

// NOTE: parseByDeadline does not parse abbreviated months ("Mar", "Jun"): such boards are simply
// not classified as deadline (coverage gap, safe).
function tryDeadline(rows) {
  if (hasNegation(rows) || !sameDeadlineTemplate(rows)) return null;
  if (rows.some((r) => WINDOW_RE.test(String(r.m.question ?? '')))) return null;
  if (rows.some((r) => dateTokenCount(r.m.question) > 1)) return null;
  const parsed = rows.map((r) => parseByDeadline(r.m.question));
  if (parsed.some((p) => !p || p.yearless)) return null;
  // every leg must share one date granularity ("before 2027" vs "before June 30, 2027" → null)
  const forms = rows.map((r) => deadlineDateForm(r.m.question));
  if (forms.some((f) => f == null || f !== forms[0])) return null;
  const keys = parsed.map((p) => p.key);
  if (!distinct(keys)) return null;
  // a written window END must be the leg's own deadline (a swapped / mislabeled END breaks nesting)
  const rules = rows.map((r) => deadlineRules(r.m.description));
  const endOk = (rule, key) => {
    if (rule === null) return false;
    return !WRITTEN_DATE_RE.test(rule.end) || parseByDeadline(`by ${rule.end}`)?.key === key;
  };
  // every leg passes the SAME form (a window leg and a "by" leg are not one family of nested rules)
  const rulesWindow = rules.every((rule, i) => endOk(rule, keys[i]))
    && rules.every((rule) => rule.form === rules[0].form)
    && !rows.some((r) => ABOVE_RE.test(String(r.m.question ?? '')) || BELOW_RE.test(String(r.m.question ?? '')));
  return { family: 'deadline', rulesWindow, rows: rows.map((r, i) => ({ ...r, key: keys[i] })) };
}

function singleBound(q) {
  const b = parseBucketLeg(q);
  if (!b) return null;
  if (b.hi === Infinity && Number.isFinite(b.lo)) return { dir: 'above', key: b.lo, unit: b.unit };
  if ((b.lo === 0 || b.lo === -Infinity) && Number.isFinite(b.hi)) return { dir: 'below', key: b.hi, unit: b.unit };
  return null; // "between X and Y" or unparseable
}

const ABOVE_RE = /\b(above|greater than|more than|at least|or more|or higher|higher than|over)\b/i;
const BELOW_RE = /\b(below|less than|under|at most|or less|or lower|lower than)\b/i;
const TOUCH_WORD_RE = /\((LOW|HIGH)\)|\b(hit|hits|reach|reaches|dip|dips|touch|touches|cross|crosses|crossed)\b/i;

/** Explicit direction wording on one question: 'above' | 'below' | null (neither or both). */
function wordedDirection(q) {
  const a = ABOVE_RE.test(q), b = BELOW_RE.test(q);
  return a === b ? null : (a ? 'above' : 'below');
}

function tryThreshold(rows) {
  const qs = rows.map((r) => String(r.m.question ?? ''));
  if (hasNegation(rows) || !sameThresholdTemplate(rows)) return null;
  // spaced money suffix ("$900 B") mis-parses the key: reject
  if (qs.some((q) => /\$\s?\d[\d,.]*\s+[kmbt]\b/i.test(q))) return null;
  // all legs must settle at the same instant (a Dec-31 and a Jan-31 leg do not nest)
  const ends = rows.map((r) => Date.parse(r.m.endDate));
  if (ends.some((t) => !Number.isFinite(t)) || ends.some((t) => t !== ends[0])) return null;
  // Touch boards (P(touch), not P(>X)) are out of phase 1: a dip-to ladder runs the OPPOSITE way.
  if (qs.some((q) => TOUCH_WORD_RE.test(q))) return null;
  if (ladderShapeFromMarkets(rows.map((r) => r.m)) !== 'survival') return null;
  const dirs = qs.map(wordedDirection);
  if (dirs.some((d) => d == null || d !== dirs[0])) return null;
  const parsed = rows.map((r) => singleBound(r.m.question));
  if (parsed.some((p) => !p)) return null;
  // published direction is the WORDED one; the parser's reading must agree on every leg
  if (!parsed.every((p) => p.dir === dirs[0] && p.unit === parsed[0].unit)) return null;
  const keys = parsed.map((p) => p.key);
  if (!distinct(keys)) return null;
  return { family: 'threshold', direction: dirs[0], rows: rows.map((r, i) => ({ ...r, key: keys[i] })) };
}

/** event → Structure | null. Text-only: prices are never consulted for the structural verdict
 *  (placeholder detection is label-text only). */
export function classifyEventStructure(event) {
  const all = Array.isArray(event?.markets) ? event.markets : [];
  const rows = all
    .filter((m) => m && m.active !== false && m.closed !== true && m.acceptingOrders !== false)
    .map((m) => ({ m, tokens: parseClobTokenIds(m) }))
    .filter((r) => isYesNo(r.m, r.tokens));
  if (rows.length < 2) return null;

  let picked = tryDeadline(rows) ?? tryThreshold(rows);
  if (!picked && event.negRisk === true) {
    const real = rows.filter((r) => !isPlaceholderLabel(r.m));
    if (real.length < 2) return null;
    // Known coverage cost (safe by design): negRisk boards where every leg carries "$<digit>" and
    // fewer than 2 legs say "between" (dash/"to" ranges, $-valued outcomes, tails-only) classify
    // as 'survival' and are dropped here.
    // defence in depth: touch / survival-shaped boards are never an exclusive partition
    const shape = ladderShapeFromMarkets(real.map((r) => r.m));
    if (shape === 'directional_touch' || shape === 'survival') return null;
    picked = { family: 'exclusive', rows: real.map((r, i) => ({ ...r, key: i })) };
  }
  if (!picked) return null;

  if (!sameRules(picked.rows.map((r) => r.m), picked.family)) return null;

  const legs = picked.rows
    .map((r) => {
      const leg = toLeg(r.m, r.key, r.tokens);
      if (picked.family !== 'deadline') return leg;
      const c = legCreatedRange(r.m);
      return { ...leg, createdLo: c ? c.lo : null, createdHi: c ? c.hi : null };
    })
    .sort((a, b) => a.key - b.key);
  const out = { family: picked.family, eventId: event.id, legs };
  if (picked.direction) out.direction = picked.direction;
  if (picked.family === 'deadline') out.rulesWindow = picked.rulesWindow === true;
  if (event.slug) out.eventSlug = String(event.slug); // display only, omitted when absent
  if (event.title) out.eventTitle = String(event.title);
  return out;
}
