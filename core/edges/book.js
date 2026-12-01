// Book normalization + basket walking at executable (ask) prices. Pure, no I/O.
// Never fabricates: invalid levels are dropped; no valid ladder -> null.

const r6 = (x) => Math.round(x * 1e6) / 1e6;

export function normalizeAsks(book) {
  const asks = book && Array.isArray(book.asks) ? book.asks : null;
  if (!asks) return null;
  const out = [];
  for (const a of asks) {
    if (!a) continue;
    const price = Number(a.price);
    const size = Number(a.size);
    if (!Number.isFinite(price) || !Number.isFinite(size)) continue;
    if (price <= 0 || price >= 1 || size <= 0) continue;
    out.push({ price, size });
  }
  if (out.length === 0) return null;
  out.sort((x, y) => x.price - y.price);
  return out;
}

export function walkBasket(ladders, payout, feeOfs, maxLevels = 10) {
  if (!Array.isArray(ladders) || ladders.length === 0) return null;
  if (ladders.some((l) => !Array.isArray(l) || l.length === 0)) return null;
  if (!Array.isArray(feeOfs) || feeOfs.length !== ladders.length) {
    throw new TypeError('walkBasket: feeOfs.length must equal ladders.length');
  }
  const n = ladders.length;
  const EPS = 1e-9;
  const touched = new Array(n).fill(0);
  const idx = new Array(n).fill(0);
  const rem = ladders.map((l) => l[0].size);
  const used = ladders.map(() => []);
  let shares = 0, cost = 0, fees = 0;

  for (let step = 0; step < maxLevels; step++) {
    const prices = ladders.map((l, i) => l[idx[i]].price);
    const sum = prices.reduce((s, p) => s + p, 0);
    const fee = prices.reduce((s, p, i) => s + feeOfs[i](p), 0);
    if (step === 0) {
      if (!(payout - sum > EPS)) return null;
    } else if (!(payout - sum - fee > EPS)) break;

    const q = Math.min(...rem);
    shares += q;
    cost += q * sum;
    fees += q * fee;
    let exhausted = false;
    for (let i = 0; i < n; i++) {
      used[i].push({ price: prices[i], size: q });
      touched[i] = Math.max(touched[i], idx[i] + 1);
      rem[i] -= q;
      if (rem[i] <= 1e-12) {
        idx[i] += 1;
        if (idx[i] >= ladders[i].length) exhausted = true;
        else rem[i] = ladders[i][idx[i]].size;
      }
    }
    if (exhausted) break;
  }

  const gross = shares * payout - cost;
  return {
    shares: r6(shares),
    cost: r6(cost),
    fees: r6(fees),
    gross: r6(gross),
    net: r6(gross - fees),
    perShareCost: r6(cost / shares),
    levelsUsed: used,
    booksTouched: ladders.map((l, i) => l.slice(0, touched[i]).map((x) => ({ price: x.price, size: x.size }))),
    maxLevels,
  };
}
