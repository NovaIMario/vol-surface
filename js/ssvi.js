// Surface SVI (Gatheral and Jacquier 2014): one formula for the whole surface,
//   w(k, theta) = theta/2 (1 + rho phi k + sqrt((phi k + rho)^2 + 1 - rho^2)),
// where theta_t is the at-the-money total variance of each expiry and phi(theta) sets how the
// smile flattens with maturity. With the power law
//   phi(theta) = eta / (theta^gamma (1 + theta)^(1 - gamma)),
// eta (1 + |rho|) <= 2, 0 < gamma <= 1/2 and theta non-decreasing in T, the surface has no static
// arbitrage at all: no butterflies in any expiry and no calendar spreads between them (their
// Corollary 4.1 and Remark 4.4). Three numbers fit every expiry at once, so it fits worse than
// a separate SVI per expiry, but it can be trusted everywhere, including between expiries.
import { nelderMead, isotonic } from './opt.js';

export function ssvi(theta, { rho, eta, gamma }) {
  const phi = eta / (theta ** gamma * (1 + theta) ** (1 - gamma)), r2 = 1 - rho * rho;
  const root = k => { const x = phi * k + rho; return Math.sqrt(x * x + r2); };
  return {
    kind: 'ssvi', theta, phi, rho, eta, gamma,
    w: k => theta / 2 * (1 + rho * phi * k + root(k)),
    w1: k => theta / 2 * phi * (rho + (phi * k + rho) / root(k)),
    w2: k => { const r = root(k); return theta / 2 * phi * phi * r2 / (r * r * r); },
  };
}

/** Unconstrained coordinates to parameters that always satisfy the no-arbitrage conditions. */
const logistic = x => 1 / (1 + Math.exp(-x));
export function ssviParams([u, v, z]) {
  const rho = Math.tanh(u);
  return { rho, eta: 2 / (1 + Math.abs(rho)) * logistic(z), gamma: 0.5 * logistic(v) };
}

/** ATM total variances made non-decreasing in expiry by weighted isotonic regression. */
export const monotoneTheta = (thetas, weights) => isotonic(thetas, weights);

/**
 * Fit (rho, eta, gamma) to slices [{T, theta, pts: [{k, iv, v}]}] sorted by expiry, with theta
 * already non-decreasing. Minimises the weighted squared volatility error, with every expiry
 * counting equally however many quotes it has.
 */
export function fitSSVI(slices) {
  const obj = raw => {
    const p = ssviParams(raw);
    let total = 0;
    for (const s of slices) {
      const sl = ssvi(s.theta, p);
      let se = 0, sv = 0;
      for (const q of s.pts) {
        const m = Math.sqrt(Math.max(sl.w(q.k), 0) / s.T);
        se += q.v * (m - q.iv) ** 2;
        sv += q.v;
      }
      total += se / sv;
    }
    return total / slices.length;
  };
  const starts = [];
  for (const rho of [-0.6, -0.3, 0, 0.3]) {
    for (const gamma of [0.2, 0.45]) {
      for (const share of [0.2, 0.5, 0.9]) {
        const x = [Math.atanh(rho), Math.log(gamma / (0.5 - gamma)), Math.log(share / (1 - share))];
        starts.push({ x, f: obj(x) });
      }
    }
  }
  starts.sort((a, b) => a.f - b.f);
  let best = null;
  for (const st of starts.slice(0, 3)) {
    const r = nelderMead(obj, st.x, [0.3, 0.5, 0.5], { maxIter: 600, tol: 1e-12 });
    if (!best || r.f < best.f) best = r;
  }
  return { params: ssviParams(best.x), rmse: Math.sqrt(best.f) };
}
