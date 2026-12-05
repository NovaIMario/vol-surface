// Extended SSVI (Hendriks and Martini 2019): an SSVI slice per expiry with its own skew rho and
// curvature psi, on top of the at-the-money total variance theta:
//   2 w(k) = theta + rho psi k + sqrt(psi^2 k^2 + 2 rho psi theta k + theta^2)
// (plain SSVI is the special case psi = theta phi(theta) with one rho for every expiry).
//
// Butterflies: a slice is free of them when psi (1 + |rho|) < 4 and psi^2 (1 + |rho|) <= 4 theta
// (Gatheral and Jacquier 2014, Theorem 4.2).
//
// Calendar spreads: write chi = rho psi and eta = psi sqrt(1 - rho^2). Then
//   2 w(k) = max over (a, b) in the disk (a - 1)^2 + b^2 <= 1 of [a theta + k (a chi + b eta)],
// because x + |(x, y)| is the support function of that disk. So 2w is the upper envelope of
// lines whose (intercept, slope) pairs fill an ellipse E. One slice lies above another for every
// k exactly when E_1 sits inside E_2 pushed out to the left, which means:
//   1. its range of slopes is covered:  |chi_2 - chi_1| <= psi_2 - psi_1  (both wings steepen)
//   2. at every slope s in E_1's range, E_2 reaches at least as far right as E_1, where the right
//      edge is c(s) = theta (eta^2 + s chi + eta sqrt(psi^2 - (s - chi)^2)) / psi^2.
// Condition 2 is checked over a bounded interval of slopes instead of all k out to infinity.
import { nelderMead } from './opt.js';

export function essvi(theta, rho, psi) {
  const chi = rho * psi, p2 = psi * psi;
  const S = k => Math.sqrt(p2 * k * k + 2 * chi * theta * k + theta * theta);
  return {
    kind: 'essvi', theta, rho, psi,
    w: k => 0.5 * (theta + chi * k + S(k)),
    w1: k => 0.5 * (chi + (p2 * k + chi * theta) / S(k)),
    w2: k => { const s = S(k); return 0.5 * p2 * theta * theta * (1 - rho * rho) / (s * s * s); },
  };
}

/** Largest curvature psi that keeps a slice free of butterflies, for this theta and rho. */
export const psiMax = (theta, rho) => Math.min(4 / (1 + Math.abs(rho)), Math.sqrt(4 * theta / (1 + Math.abs(rho))));

/** Right edge of the slice's ellipse of (intercept, slope) pairs, at slope s. */
function edge({ theta, rho, psi }, s) {
  const chi = rho * psi, eta2 = psi * psi - chi * chi, room = psi * psi - (s - chi) ** 2;
  return theta * (eta2 + s * chi + Math.sqrt(eta2 * Math.max(room, 0))) / (psi * psi);
}

/**
 * How far the later slice b clears the earlier slice a (both {theta, rho, psi}); negative means a
 * calendar spread somewhere. Scans the slopes on a grid, then refines around the tightest point.
 */
export function calendarMargin(a, b, n = 400) {
  const wings = (b.psi - a.psi) - Math.abs(b.rho * b.psi - a.rho * a.psi);
  if (wings < 0) return wings;
  const lo = a.rho * a.psi - a.psi, hi = a.rho * a.psi + a.psi;
  const gap = s => edge(b, s) - edge(a, s);
  let best = Infinity, at = lo;
  for (let i = 0; i <= n; i++) {
    const s = lo + (hi - lo) * i / n, g = gap(s);
    if (g < best) { best = g; at = s; }
  }
  // golden-section search in the neighbouring cells catches a dip narrower than the grid
  let l = Math.max(lo, at - (hi - lo) / n), r = Math.min(hi, at + (hi - lo) / n);
  for (let i = 0; i < 60; i++) {
    const m1 = r - (r - l) * 0.618, m2 = l + (r - l) * 0.618;
    if (gap(m1) < gap(m2)) r = m2; else l = m1;
  }
  return Math.min(best, gap((l + r) / 2), wings);
}

/**
 * Calibrate slice by slice from the shortest expiry: each slice takes its theta as given and finds
 * (rho, psi) within the butterfly bounds that best fit its quotes, subject to clearing the slice
 * before it. Slices are {T, theta, pts: [{k, iv, v}]} with theta already non-decreasing in T.
 */
export function fitESSVI(slices) {
  const logistic = x => 1 / (1 + Math.exp(-x));
  const out = [];
  for (const sl of slices) {
    const prev = out[out.length - 1];
    const make = ([u, z]) => {
      const rho = Math.tanh(u);
      return { theta: sl.theta, rho, psi: psiMax(sl.theta, rho) * logistic(z) * (1 - 1e-9) };
    };
    const err = p => {
      const s = essvi(p.theta, p.rho, p.psi);
      let se = 0, sv = 0;
      for (const q of sl.pts) { se += q.v * (Math.sqrt(Math.max(s.w(q.k), 0) / sl.T) - q.iv) ** 2; sv += q.v; }
      return se / sv;
    };
    const ok = p => !prev || calendarMargin(prev, p) >= -1e-12 * sl.theta;
    const obj = x => { const p = make(x); return ok(p) ? err(p) : Infinity; };
    let best = { f: Infinity };
    for (let i = 0; i <= 10; i++) {
      for (let j = 0; j <= 10; j++) {
        const x = [-2.5 + 0.5 * i, -5 + j], f = obj(x);
        if (f < best.f) best = { x, f };
      }
    }
    if (prev) {
      // the previous slice's shape at the new theta is always allowed: w only rises with theta
      const ratio = prev.psi / (psiMax(sl.theta, prev.rho) * (1 - 1e-9));
      const x = [Math.atanh(prev.rho), Math.log(ratio / (1 - ratio + 1e-300))];
      const f = obj(x);
      if (f < best.f) best = { x, f };
    }
    let p;
    if (Number.isFinite(best.f)) {
      const r = nelderMead(obj, best.x, [0.2, 0.4], { maxIter: 300, tol: 1e-12 });
      p = make(r.f <= best.f ? r.x : best.x);
    } else {
      p = { ...prev, theta: sl.theta }; // fall back to repeating the previous shape
    }
    out.push({ ...p, rmse: Math.sqrt(err(p)) });
  }
  return out;
}
