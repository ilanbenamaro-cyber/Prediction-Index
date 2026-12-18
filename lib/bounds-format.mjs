// lib/bounds-format.mjs — display of a one-sided quote (R8, methodology 1.19.0): a lone ask is an upper bound
// ("≤ 0.1¢"), a lone bid a lower bound ("≥ 40¢"). Pure; formats stored values only (D3).

/** Price (0..1) in cents: "0.1¢", "2.5¢", "40¢". */
export function centsText(p) {
  if (p == null || !Number.isFinite(Number(p))) return '—';
  const c = Number(p) * 100;
  const s = c < 10 ? String(Number(c.toFixed(1))) : String(Math.round(c));
  return `${s}¢`;
}

/** "≤ 0.1¢" for an upper bound (ask only), "≥ 40¢" for a lower bound (bid only); null when not a bound. */
export function boundText(side, p) {
  if (side === 'upper') return `≤ ${centsText(p)}`;
  if (side === 'lower') return `≥ ${centsText(p)}`;
  return null;
}
