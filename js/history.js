// Implied against realised volatility over time. Deribit's DVOL index is a 30-day implied vol
// (like the VIX); realised vol comes from daily closes of the perpetual future. Crypto trades
// every day, so 30 calendar days are 30 daily returns.

/** Annualised realised vol of the `n` daily log returns ending at each day: sqrt(365/n * sum r^2). */
export function realisedVol(closes, n = 30) {
  const r = closes.map((c, i) => (i ? Math.log(c / closes[i - 1]) : NaN));
  return closes.map((_, i) => {
    if (i < n) return null;
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += r[j] * r[j];
    return Math.sqrt(365 / n * s);
  });
}

/**
 * Line up DVOL with realised vol by date. For each day with a DVOL close: the trailing 30-day
 * realised vol, and the realised vol over the next 30 days, which is what DVOL was forecasting.
 * The gap between them is the variance risk premium: what option buyers pay above the volatility
 * that actually turns up.
 */
export function premium(dvol, perp, n = 30) {
  const dates = perp.map(p => p[0]), closes = perp.map(p => p[1]), at = new Map(dates.map((d, i) => [d, i]));
  const rv = realisedVol(closes, n);
  const out = [];
  for (const [date, v] of dvol) {
    const i = at.get(date);
    if (i === undefined) continue;
    const next = i + n < closes.length ? rv[i + n] : null;
    out.push({ date, implied: v / 100, trailing: rv[i], next, gap: next === null ? null : v / 100 - next });
  }
  return out;
}

/** Average gap and the share of days on which implied vol came in above realised. */
export function premiumStats(rows) {
  const done = rows.filter(r => r.gap !== null);
  if (!done.length) return null;
  return {
    days: done.length,
    mean: done.reduce((t, r) => t + r.gap, 0) / done.length,
    above: done.filter(r => r.gap > 0).length / done.length,
  };
}
