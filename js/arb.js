// Static arbitrage: on fitted smiles (calendar spreads between expiries) and on the raw quotes
// themselves (vertical spreads, the slope bound and butterflies within an expiry).

/**
 * Calendar arbitrage between an earlier smile s1 and a later smile s2. At the same log-moneyness,
 * total implied variance can't fall as expiry lengthens, or a calendar spread pays for itself.
 * Scans [lo, hi] and returns the worst shortfall and the intervals where w2 < w1.
 */
export function calendarScan(s1, s2, lo, hi, n = 400) {
  let worst = 0, at = null, start = null;
  const bad = [];
  for (let i = 0; i <= n; i++) {
    const k = lo + (hi - lo) * i / n, gap = s2.w(k) - s1.w(k);
    if (gap < worst) { worst = gap; at = k; }
    if (gap < 0 && start === null) start = k;
    if ((gap >= 0 || i === n) && start !== null) { bad.push([start, k]); start = null; }
  }
  return { worst, at, bad };
}

/** Deribit's taker fee per option, in dollars: 0.03% of the underlying, capped at 12.5% of the premium. */
export const fee = (F, price) => Math.min(0.0003 * F, 0.125 * price);

/**
 * Model-free checks on the quotes of one expiry (prices in undiscounted dollars). For calls,
 * with K1 < K2 < K3:
 *   vertical   C(K1) >= C(K2): otherwise buy K1, sell K2 and keep the difference
 *   slope      C(K1) - C(K2) <= K2 - K1: otherwise sell K1, buy K2, and the most you can owe is K2 - K1
 *   butterfly  C(K2) <= lambda C(K1) + (1 - lambda) C(K3): price is convex in strike
 * and the mirror images for puts. Each check runs two ways:
 *   mid        on mid prices of neighbouring out-of-the-money strikes: where joining up the
 *              market's mids would break the rule, so a smile has to be fitted, not interpolated
 *   tradeable  on every pair and triple at executable prices (asks to buy, bids to sell): money for
 *              nothing before fees; afterFees nets Deribit's taker fee on each leg
 * Edges below a millionth of the forward are rounding, not arbitrage.
 */
export function quoteScan(e) {
  const out = { mid: [], tradeable: [], afterFees: [] };
  const add = (kind, legs, edge, feeCost, mid) => {
    if (!(edge > 1e-6 * e.F)) return;
    const item = { kind, legs, edge };
    if (mid) { out.mid.push(item); return; }
    out.tradeable.push(item);
    if (edge > feeCost) out.afterFees.push({ ...item, edge: edge - feeCost });
  };
  for (const call of [true, false]) {
    // order strikes so that "deeper out of the money" comes later: calls by rising strike, puts by falling
    const qs = e.quotes.filter(q => q.call === call && q.bid > 0 && q.ask > 0).sort((a, b) => (call ? a.K - b.K : b.K - a.K));
    const mid = q => (q.bid + q.ask) / 2, fe = p => fee(e.F, p);
    const otm = qs.filter(q => q.call === (q.K >= e.F));
    for (let i = 0; i + 1 < otm.length; i++) {
      const a = otm[i], b = otm[i + 1], c = otm[i + 2], width = Math.abs(b.K - a.K);
      add('vertical', [a.name, b.name], mid(b) - mid(a), 0, true);
      add('slope', [a.name, b.name], mid(a) - mid(b) - width, 0, true);
      if (c) {
        const lam = (c.K - b.K) / (c.K - a.K);
        add('butterfly', [a.name, b.name, c.name], mid(b) - lam * mid(a) - (1 - lam) * mid(c), 0, true);
      }
    }
    for (let i = 0; i < qs.length; i++) {
      for (let j = i + 1; j < qs.length; j++) {
        const a = qs[i], b = qs[j], width = Math.abs(b.K - a.K);
        // buy the nearer option, sell the farther one: never pays out less than zero
        add('vertical', [a.name, b.name], b.bid - a.ask, fe(a.ask) + fe(b.bid), false);
        // sell the nearer, buy the farther: owes at most the strike width
        add('slope', [a.name, b.name], a.bid - b.ask - width, fe(a.bid) + fe(b.ask), false);
        for (let l = j + 1; l < qs.length; l++) {
          const c = qs[l], lam = (c.K - b.K) / (c.K - a.K); // b.K = lam a.K + (1 - lam) c.K
          add('butterfly', [a.name, b.name, c.name], b.bid - lam * a.ask - (1 - lam) * c.ask,
            fe(b.bid) + lam * fe(a.ask) + (1 - lam) * fe(c.ask), false);
        }
      }
    }
  }
  return out;
}
