// Everything the site shows for one currency, built from a list of Deribit book summaries:
// an SVI fit per expiry, two arbitrage-free surfaces across them (eSSVI, with a skew and curvature
// per expiry, and plain SSVI, with three numbers for the lot), the arbitrage checks, the term
// structure and constant-maturity numbers.
import { parseChain, smilePoints } from './chain.js';
import { fitSVI, volAt, butterflyScan, strikeForDelta, probAbove } from './svi.js';
import { ssvi, fitSSVI, monotoneTheta } from './ssvi.js';
import { essvi, fitESSVI } from './essvi.js';
import { calendarScan, quoteScan } from './arb.js';
import { bisect } from './opt.js';

const DAY = 1 / 365;

/** How well a smile matches the market's quotes: weighted RMSE in vol, worst miss, and the share inside bid-ask. */
export function fitStats(smile, pts, T) {
  let se = 0, sv = 0, worst = 0, inside = 0;
  for (const p of pts) {
    const m = volAt(smile, p.k, T), err = m - p.iv;
    se += p.v * err * err;
    sv += p.v;
    if (Math.abs(err) > Math.abs(worst)) worst = err;
    if (m >= p.bidIv - 1e-12 && m <= p.askIv + 1e-12) inside++;
  }
  return { rmse: Math.sqrt(se / sv), worst, inside: inside / pts.length };
}

/** At-the-money vol, 25-delta risk reversal and butterfly of a smile. */
export function skew(smile, T) {
  const wAtm = smile.w(0), kc = strikeForDelta(smile, 0.25, wAtm), kp = strikeForDelta(smile, 0.75, wAtm);
  const atm = Math.sqrt(wAtm / T), c = volAt(smile, kc, T), p = volAt(smile, kp, T);
  return { atm, rr25: c - p, bf25: (c + p) / 2 - atm, k25c: kc, k25p: kp };
}

/** Linear interpolation through sorted (x, y) pairs, flat beyond the ends. */
export function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let i = 1;
  while (xs[i] < x) i++;
  const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] + t * (ys[i] - ys[i - 1]);
}

/**
 * The SSVI slice at any maturity: theta is interpolated linearly in T between expiries (from zero
 * before the first, at constant vol after the last), which keeps it non-decreasing, so the
 * interpolated surface is still free of arbitrage.
 */
export function ssviAt(surf, T) {
  const Ts = surf.fitted.map(s => s.T), th = surf.fitted.map(s => s.theta);
  let theta;
  if (T <= Ts[0]) theta = th[0] * T / Ts[0];
  else if (T >= Ts[Ts.length - 1]) theta = th[th.length - 1] * T / Ts[Ts.length - 1];
  else theta = interp(Ts, th, T);
  return ssvi(theta, surf.ssviParams);
}

/** Constant-maturity at-the-money vol, risk reversal and butterfly `days` out. */
export function constantMaturity(surf, days) {
  const T = days * DAY, f = surf.fitted, Ts = f.map(s => s.T);
  return {
    days,
    atm: Math.sqrt(ssviAt(surf, T).theta / T),
    rr25: interp(Ts, f.map(s => s.rr25), T),
    bf25: interp(Ts, f.map(s => s.bf25), T),
  };
}

/** Price level with risk-neutral probability q of S_T finishing below it. */
export function quantile(smile, F, q) {
  const span = 12 * Math.sqrt(smile.w(0)) + 1;
  return F * Math.exp(bisect(k => (1 - probAbove(smile, k)) - q, -span, span, 100));
}

export function buildSurface(list, { now, currency } = {}) {
  const chain = parseChain(list, now);
  const slices = chain.expiries.map(e => {
    const pts = smilePoints(e);
    const s = { code: e.code, expiry: e.expiry, T: e.T, F: e.F, quotes: e.quotes, pts, quoteArb: quoteScan(e) };
    if (pts.length < 6) return s;
    s.kRange = [Math.min(...pts.map(p => p.k)), Math.max(...pts.map(p => p.k))];
    s.svi = fitSVI(pts);
    s.sviStats = fitStats(s.svi, pts, e.T);
    Object.assign(s, skew(s.svi, e.T));
    s.butterfly = butterflyScan(s.svi, s.kRange[0], s.kRange[1]);
    return s;
  });
  const fitted = slices.filter(s => s.svi);
  for (let i = 1; i < fitted.length; i++) {
    const a = fitted[i - 1], b = fitted[i];
    const lo = Math.max(a.kRange[0], b.kRange[0]), hi = Math.min(a.kRange[1], b.kRange[1]);
    b.calendar = { against: a.code, ...(hi > lo ? calendarScan(a.svi, b.svi, lo, hi) : { worst: 0, at: null, bad: [] }) };
  }
  // the arbitrage-free surfaces share the at-the-money variances of the SVI fits, made non-decreasing in expiry
  const theta = monotoneTheta(fitted.map(s => s.svi.w(0)), fitted.map(s => s.pts.length));
  fitted.forEach((s, i) => { s.theta = Math.max(theta[i], 1e-10); });
  const input = fitted.map(s => ({ T: s.T, theta: s.theta, pts: s.pts }));
  const ss = fitSSVI(input);
  fitESSVI(input).forEach((e, i) => { fitted[i].essvi = essvi(e.theta, e.rho, e.psi); });
  for (const s of fitted) {
    s.ssvi = ssvi(s.theta, ss.params);
    s.ssviStats = fitStats(s.ssvi, s.pts, s.T);
    s.essviStats = fitStats(s.essvi, s.pts, s.T);
  }
  const surf = { currency, now: chain.now, spot: chain.spot, slices, fitted, ssviParams: ss.params, ssviRmse: ss.rmse };
  surf.cm = [7, 30, 90, 180].map(d => constantMaturity(surf, d));
  surf.summary = summarise(surf);
  return surf;
}

/** The numbers kept in the nightly history and shown in the header. */
export function summarise(surf) {
  const cm30 = surf.cm.find(c => c.days === 30), w = s => s.pts.length;
  const total = surf.fitted.reduce((t, s) => t + w(s), 0);
  const avg = key => surf.fitted.reduce((t, s) => t + s[key].rmse * w(s), 0) / total;
  const inside = key => surf.fitted.reduce((t, s) => t + s[key].inside * w(s), 0) / total;
  return {
    spot: surf.spot,
    atm7: surf.cm[0].atm, atm30: cm30.atm, atm90: surf.cm[2].atm, atm180: surf.cm[3].atm,
    rr25: cm30.rr25, bf25: cm30.bf25,
    sviRmse: avg('sviStats'), essviRmse: avg('essviStats'), ssviRmse: avg('ssviStats'),
    sviInside: inside('sviStats'), essviInside: inside('essviStats'), ssviInside: inside('ssviStats'),
    ssvi: surf.ssviParams,
    quotes: surf.slices.reduce((t, s) => t + s.quotes.length, 0), fittedQuotes: total, expiries: surf.fitted.length,
    butterflies: surf.fitted.filter(s => s.butterfly.bad.length).length,
    calendars: surf.fitted.filter(s => s.calendar && s.calendar.bad.length).length,
    midViolations: surf.slices.reduce((t, s) => t + s.quoteArb.mid.length, 0),
    tradeable: surf.slices.reduce((t, s) => t + s.quoteArb.tradeable.length, 0),
    afterFees: surf.slices.reduce((t, s) => t + s.quoteArb.afterFees.length, 0),
  };
}
