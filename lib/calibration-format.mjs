// lib/calibration-format.mjs — calibration screener/panel view models (CLIENT-SAFE, pure).
// Every surface carries LABEL. A bin that is not live never shows a rate (D16): collecting / unconfirmed show
// status and n only. NO rows show the NO side's view: rate 1 − r and interval [1 − hi, 1 − lo].
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed (tones, wording, what shows);
// number and date primitives come from lib/fmt.mjs.
// CQ P2-4: the v1 screener row helpers (toCalRow, filter/sort/eventCounts, buildCalRows, calHeader, parseCalParams,
// calFeeLines, CATEGORIES, BAND_LABELS, CONCENTRATION_NOTE) were deleted 2026-12-19: nothing outside the tests called them.
import { fmtDateTime } from './fmt.mjs';

export const LABEL = 'statistical, not guaranteed';

const pct = (x) => String(Math.round(x * 1000) / 10); // 0.075 -> "7.5", 0.03 -> "3"
/** "3–5%" for band 3 of [0, .01, .02, .03, .05, …]; null when the band is not one of `bands`. */
export function bandLabel(band, bands) {
  if (!Number.isInteger(band) || !Array.isArray(bands) || band < 0 || band >= bands.length - 1) return null;
  return `${pct(bands[band])}–${pct(bands[band + 1])}%`;
}
/** PR 5.6: a band as the given side sees it. YES: bandLabel(); NO: the mirrored NO-price range ("90–92.5%" for the
 *  YES band 7.5–10%), since a NO share costs 1 − the YES price. null when the band is not one of `bands`. */
export function bandLabelFor(band, bands, side) {
  if (side !== 'NO') return bandLabel(band, bands);
  if (bandLabel(band, bands) == null) return null;
  return `${pct(1 - bands[band + 1])}–${pct(1 - bands[band])}%`;
}
export const HORIZON_LABELS = { H1: '≤ 3 days to end', H2: '4–14 days to end', H3: '15–60 days to end' };

/** The side's view of a bin: YES as stored; NO mirrored. */
export function sideView(bin, side) {
  if (!bin || bin.rate == null) return { rate: null, lo: null, hi: null };
  return side === 'NO' ? { rate: 1 - bin.rate, lo: 1 - bin.hi, hi: 1 - bin.lo } : { rate: bin.rate, lo: bin.lo, hi: bin.hi };
}

/** "2026-12-17T14:47:09Z" -> "Dec 17, 14:47 UTC" (lib/fmt.mjs); absent / unparseable -> null (the caller says "unknown"). */
export function fmtBinsAsOf(iso) {
  return Number.isFinite(Date.parse(iso ?? '')) ? fmtDateTime(iso) : null;
}

/** Calibration panel for one side of one market. Only a live bin carries numbers. */
export function panelModel({ bin, side, ask }) {
  if (!bin) return { status: 'no_bin', n: null, rate: null, lo: null, hi: null, ask: ask ?? null, label: LABEL };
  if (bin.status !== 'live') return { status: bin.status, n: bin.n ?? 0, rate: null, lo: null, hi: null, ask: ask ?? null, label: LABEL };
  const v = sideView(bin, side);
  let position = null;
  if (ask != null) position = ask < v.lo ? 'below_interval' : ask > v.hi ? 'above_interval' : 'inside_interval';
  return { status: 'live', n: bin.n, ...v, direction: bin.direction, ask: ask ?? null, position, label: LABEL };
}
