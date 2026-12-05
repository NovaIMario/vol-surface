// Volatility smiles as total implied variance w(k) = sigma_BS(k)^2 T at log-moneyness k = ln(K/F),
// and the arbitrage maths that applies to any smile with two derivatives. A "smile" here is any
// object with w(k), w1(k) = w'(k) and w2(k) = w''(k).
import { normCdf, normPdf } from './black.js';
import { smallQP, nelderMead, bisect } from './opt.js';

/**
 * Raw SVI slice (Gatheral 2004):
 *   w(k) = a + b (rho (k - m) + sqrt((k - m)^2 + sigma^2))
 * Two straight-line wings with slopes b(1 - rho) and b(1 + rho), joined by a hyperbola whose
 * roundness is sigma, with its vertex near m.
 */
export function svi({ a, b, rho, m, sigma }) {
  const s2 = sigma * sigma;
  return {
    kind: 'svi', a, b, rho, m, sigma,
    w: k => a + b * (rho * (k - m) + Math.sqrt((k - m) ** 2 + s2)),
    w1: k => { const x = k - m; return b * (rho + x / Math.sqrt(x * x + s2)); },
    w2: k => { const x = k - m, r2 = x * x + s2; return b * s2 / (r2 * Math.sqrt(r2)); },
  };
}

/** Black implied volatility of a smile at log-moneyness k, for expiry T in years. */
export const volAt = (s, k, T) => Math.sqrt(Math.max(s.w(k), 0) / T);

const dMinus = (k, w) => { const r = Math.sqrt(w); return -k / r - r / 2; };

/**
 * Gatheral and Jacquier's g(k). The risk-neutral density is g times a positive factor, so a smile
 * is free of butterfly arbitrage exactly where g(k) >= 0.
 */
export function gFn(s, k) {
  const w = s.w(k), w1 = s.w1(k), w2 = s.w2(k);
  return (1 - k * w1 / (2 * w)) ** 2 - w1 * w1 / 4 * (1 / w + 0.25) + w2 / 2;
}

/** Risk-neutral density of x = ln(S_T / F) at x = k: Breeden-Litzenberger in closed form. */
export function density(s, k) {
  const w = s.w(k), d = dMinus(k, w);
  return gFn(s, k) / Math.sqrt(2 * Math.PI * w) * Math.exp(-d * d / 2);
}

/**
 * Risk-neutral probability that S_T ends above F e^k: minus the strike-derivative of the
 * undiscounted call price. The second term is the skew's correction to the Black-Scholes N(d-).
 */
export function probAbove(s, k) {
  const w = s.w(k), d = dMinus(k, w);
  return normCdf(d) - normPdf(d) * s.w1(k) / (2 * Math.sqrt(w));
}

/** Forward delta N(d+) of a call struck at log-moneyness k, using the smile's own volatility there. */
export function callDelta(s, k) {
  const w = s.w(k), r = Math.sqrt(w);
  return normCdf(-k / r + r / 2);
}

/** Log-moneyness of the call whose forward delta is `delta` (0.25 for the 25-delta call, 0.75 for the 25-delta put). */
export function strikeForDelta(s, delta, wAtm) {
  const span = 12 * Math.sqrt(wAtm) + 0.5;
  return bisect(k => callDelta(s, k) - delta, -span, span, 120);
}

/**
 * Scan g(k) over [lo, hi]. Returns the smallest value and the intervals where it is negative,
 * i.e. where some butterfly spread would cost less than nothing.
 */
export function butterflyScan(s, lo, hi, n = 600) {
  let minG = Infinity, at = lo, start = null;
  const bad = [];
  for (let i = 0; i <= n; i++) {
    const k = lo + (hi - lo) * i / n, g = gFn(s, k);
    if (g < minG) { minG = g; at = k; }
    if (g < 0 && start === null) start = k;
    if ((g >= 0 || i === n) && start !== null) { bad.push([start, k]); start = null; }
  }
  return { minG, at, bad };
}

/**
 * Least-squares fit of raw SVI to points {k, w, wt}, by Zeliade's quasi-explicit method (2009).
 * With y = (k - m) / sigma the model is w = a + d y + c sqrt(y^2 + 1), where c = b sigma and
 * d = rho b sigma. For fixed (m, sigma) that is linear in (a, d, c), so the best (a, d, c) solve a
 * small constrained least-squares problem exactly, and Nelder-Mead only has to search over the two
 * nonlinear parameters. Constraints:
 *   c >= |d|              b >= 0 and |rho| <= 1
 *   c + |d| <= 2 sigma    wing slopes b(1 +- rho) <= 2, Lee's moment bound (Zeliade use 4)
 *   a <= max w
 *   min w >= 0            the smallest variance is a + sqrt(c^2 - d^2), a concave function of
 *                         (c, d). Zeliade impose a >= 0, which is simpler but rules out good fits.
 *                         Here sqrt(1 - t^2) is replaced by four chords below it (t = d/c, through
 *                         t = 0, +-0.6, +-1), giving four linear constraints that still guarantee
 *                         positive variance.
 */
export function fitSVI(pts) {
  if (pts.length < 5) throw new Error('SVI needs at least 5 points');
  const scale = Math.max(...pts.map(p => p.w)); // fit w / scale so the numbers are of order one
  const ks = pts.map(p => p.k), ws = pts.map(p => p.w / scale);
  const sum = pts.reduce((t, p) => t + (p.wt ?? 1), 0), wt = pts.map(p => (p.wt ?? 1) / sum);
  // rows act on (a, d, c); each row . x <= h
  const G = [[0, 1, -1], [0, -1, -1], [0, 1, 1], [0, -1, 1], [-1, -2, -2], [-1, -1 / 3, -1], [-1, 1 / 3, -1], [-1, 2, -2], [1, 0, 0]];
  const inner = (m, sigma) => {
    const H = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], f = [0, 0, 0], X = [];
    for (let i = 0; i < ks.length; i++) {
      const y = (ks[i] - m) / sigma, x = [1, y, Math.sqrt(y * y + 1)];
      X.push(x);
      for (let j = 0; j < 3; j++) {
        f[j] += wt[i] * ws[i] * x[j];
        for (let l = 0; l < 3; l++) H[j][l] += wt[i] * x[j] * x[l];
      }
    }
    const p = smallQP(H, f, G, [0, 0, 2 * sigma / scale, 2 * sigma / scale, 0, 0, 0, 0, 1]);
    if (!p) return null;
    let sse = 0;
    X.forEach((x, i) => { const r = p[0] + p[1] * x[1] + p[2] * x[2] - ws[i]; sse += wt[i] * r * r; });
    return { p, sse };
  };
  const kmin = Math.min(...ks), kmax = Math.max(...ks), width = Math.max(kmax - kmin, 1e-3);
  const obj = ([m, ls]) => {
    if (m < kmin - width || m > kmax + width || ls < Math.log(1e-4 * width) || ls > Math.log(20 * width)) return Infinity;
    const r = inner(m, Math.exp(ls));
    return r ? r.sse : Infinity;
  };
  // a coarse grid finds the right basin; Nelder-Mead polishes the best few starts
  const starts = [];
  for (let i = 0; i <= 6; i++) {
    for (const s of [0.01, 0.03, 0.1, 0.3, 1]) {
      const x = [kmin + width * i / 6, Math.log(s * width)];
      starts.push({ x, f: obj(x) });
    }
  }
  starts.sort((a, b) => a.f - b.f);
  let best = null;
  for (const st of starts.slice(0, 3)) {
    const r = nelderMead(obj, st.x, [width / 10, 0.5], { maxIter: 300, tol: 1e-13 });
    if (!best || r.f < best.f) best = r;
  }
  const [m, ls] = best.x, sigma = Math.exp(ls), { p } = inner(m, sigma);
  const [a, d, c] = p.map(v => v * scale);
  return svi({ a, b: c / sigma, rho: c > 0 ? Math.max(-1, Math.min(1, d / c)) : 0, m, sigma });
}
