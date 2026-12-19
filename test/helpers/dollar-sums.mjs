// test/helpers/dollar-sums.mjs — D31 "never a total" check for rendered HTML: pull every $ figure out of the page
// and report any that equals a sum of two or more OTHER rendered $ figures.

/** Every "$1,234.56" figure in the text, in cents (absolute value). Figures glued to a unit word ($100M) and
 *  "<$0.01" are not money amounts the page computed. */
export function dollarFigures(html) {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<');
  const out = [];
  for (const m of text.matchAll(/(<?)[-−+]?\$(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\d.,]*[A-Za-z])/g)) {
    if (m[1] === '<') continue;
    out.push(Number(m[2].replace(/,/g, '')) * 100 + Number((m[3] ?? '0').padEnd(2, '0')));
  }
  return out;
}

/** Figures (cents) that equal a sum of ≥ 2 OTHER distinct rendered figures. A figure repeated on the page (a card
 *  and its table row) is one item: counting both copies would flag "2 × the same row" as a total. */
export function summedFigures(figs) {
  const hits = [];
  const distinct = [...new Set(figs)];
  for (const target of distinct) {
    if (target <= 0) continue;
    const rest = distinct.filter((x) => x !== target);
    const one = new Uint8Array(target + 1); // sums reachable with exactly one figure
    const many = new Uint8Array(target + 1); // sums reachable with two or more
    for (const x of rest) {
      if (x <= 0 || x > target) continue;
      for (let s = target - x; s >= 0; s--) if (one[s] || many[s]) many[s + x] = 1;
      one[x] = 1;
    }
    if (many[target]) hits.push(target);
  }
  return hits;
}
