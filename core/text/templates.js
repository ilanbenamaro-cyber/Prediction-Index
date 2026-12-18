// core/text/templates.js — question-text masks shared by the edge classifier (core/edges/structure.js) and the
// compute router (core/fetch.js ladderShapeFromMarkets). Pure, no I/O, no imports: both callers load this module,
// so it can never take part in the fetch.js <-> structure.js import cycle.
//
// A template is a question with one class of tokens replaced by '§'. Two legs share a template when they differ
// ONLY in the masked tokens: a threshold ladder differs only by its one money token, a deadline ladder only by dates.

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/** Token masks, applied to lowercased text. Order matters: [0] money, [1] percent, [2..] date-like tokens. */
export const MASKS = [
  /\$\s?\d[\d,]*(?:\.\d+)?\s?[kmbt]?\b/g,                                   // money
  /-?\d+(?:\.\d+)?\s*%/g,                                                    // percent
  new RegExp(`\\b${MONTH}\\.?(?:\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d))?(?:,?\\s*\\d{4})?\\b`, 'g'), // month [day] [year]
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,                                     // numeric dates
  /\bq[1-4](?:\s*,?\s*\d{4})?\b/g,                                           // quarters
  /\b\d{4}\b/g,                                                              // bare years
];

/** Collapse adjacent masks and whitespace. */
export const norm = (t) => t.replace(/§(?:\s*§)+/g, '§').replace(/\s+/g, ' ').trim();

/** Every token class masked (descriptions in the same-rules guard). */
export function maskText(s) {
  let t = String(s ?? '').toLowerCase();
  for (const re of MASKS) t = t.replace(re, '§');
  return norm(t);
}

/** DEADLINE template: mask ONLY date-like tokens; money/percent must match exactly across legs. */
export const dateMask = (q) => norm(MASKS.slice(2).reduce((t, re) => t.replace(re, '§'), String(q ?? '').toLowerCase()));

/** THRESHOLD template: exactly ONE $<number> token per leg, masked; everything else must match exactly. null when
 *  the question carries zero or several money tokens. */
export function thresholdTemplate(q) {
  const t = String(q ?? '').toLowerCase();
  const re = new RegExp(MASKS[0].source, 'g');
  if ((t.match(re) ?? []).length !== 1) return null;
  return norm(t.replace(re, '§'));
}
