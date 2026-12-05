// Black-76: options on a forward F with no discounting. Deribit prices its options this way, off the
// future for each expiry with a zero rate, so this is all the pricing the site needs.

const SQRT2PI = 2.5066282746310002;

/** Standard normal density. */
export const normPdf = x => Math.exp(-0.5 * x * x) / SQRT2PI;

/**
 * Standard normal CDF with better than 1e-12 relative accuracy all the way out to x = -37, where
 * deep out-of-the-money options live. Near the centre it uses Hart's rational approximation
 * (algorithm 5666, as given by West 2005); in the tails, Laplace's continued fraction for the
 * Mills ratio, which keeps relative rather than just absolute precision.
 */
export function normCdf(x) {
  const z = Math.abs(x);
  let c = 0;
  if (z <= 37) {
    const e = Math.exp(-z * z / 2);
    if (z < 3) {
      let n = 3.52624965998911e-2 * z + 0.700383064443688;
      n = n * z + 6.37396220353165;
      n = n * z + 33.912866078383;
      n = n * z + 112.079291497871;
      n = n * z + 221.213596169931;
      n = n * z + 220.206867912376;
      let d = 8.83883476483184e-2 * z + 1.75566716318264;
      d = d * z + 16.064177579207;
      d = d * z + 86.7807322029461;
      d = d * z + 296.564248779674;
      d = d * z + 637.333633378831;
      d = d * z + 793.826512519948;
      d = d * z + 440.413735824752;
      c = e * n / d;
    } else {
      // Laplace's continued fraction for the Mills ratio, with enough terms for full precision
      let b = z;
      for (let n = 60; n >= 1; n--) b = z + n / b;
      c = e / b / SQRT2PI;
    }
  }
  return x > 0 ? 1 - c : c;
}

/** Inverse of the normal CDF: Acklam's rational approximation polished with one Halley step. */
export function normInv(p) {
  if (!(p > 0)) return -Infinity;
  if (!(p < 1)) return Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const tail = q => (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  let x;
  if (p < 0.02425) x = tail(Math.sqrt(-2 * Math.log(p)));
  else if (p > 1 - 0.02425) x = -tail(Math.sqrt(-2 * Math.log(1 - p)));
  else {
    const q = p - 0.5, r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const e = normCdf(x) - p, u = e * SQRT2PI * Math.exp(x * x / 2);
  return x - u / (1 + x * u / 2);
}

/** d1 and d2 for forward F, strike K, expiry T (years) and volatility sigma. */
export function d12(F, K, T, sigma) {
  const s = sigma * Math.sqrt(T), d1 = Math.log(F / K) / s + s / 2;
  return [d1, d1 - s];
}

/** Undiscounted Black-76 price of a call (call = true) or put. */
export function black(F, K, T, sigma, call) {
  if (!(T > 0) || !(sigma > 0)) return Math.max(call ? F - K : K - F, 0);
  const [d1, d2] = d12(F, K, T, sigma);
  return call ? F * normCdf(d1) - K * normCdf(d2) : K * normCdf(-d2) - F * normCdf(-d1);
}

/**
 * Greeks in the units traders quote: forward delta, gamma per unit of the forward,
 * vega per volatility point and theta per calendar day.
 */
export function greeks(F, K, T, sigma, call) {
  const [d1] = d12(F, K, T, sigma), sq = Math.sqrt(T), pdf = normPdf(d1);
  return {
    delta: call ? normCdf(d1) : normCdf(d1) - 1,
    gamma: pdf / (F * sigma * sq),
    vega: F * pdf * sq / 100,
    theta: -F * pdf * sigma / (2 * sq) / 365,
  };
}

/**
 * Implied volatility of an undiscounted option price, or NaN when the price breaks the
 * no-arbitrage bounds. In-the-money prices are first turned into the matching out-of-the-money
 * price with put-call parity, which keeps every digit that matters. Newton's method starts from
 * the Manaster-Koehler point (where it converges monotonically) inside a bracket that falls back
 * to bisection, so it cannot diverge.
 */
export function impliedVol(price, F, K, T, call) {
  if (!(price > 0) || !(T > 0) || !(F > 0) || !(K > 0)) return NaN;
  const otmCall = K >= F;
  const p = call === otmCall ? price : call ? price - (F - K) : price - (K - F);
  const cap = otmCall ? F : K;
  if (!(p > 0) || !(p < cap)) return NaN;
  const x = Math.log(F / K), sq = Math.sqrt(T);
  let lo = 1e-8, hi = 50;
  let sig = Math.abs(x) > 1e-8 ? Math.sqrt(2 * Math.abs(x) / T) : Math.sqrt(2 * Math.PI / T) * p / F;
  sig = Math.min(Math.max(sig, 0.01), 10);
  for (let i = 0; i < 100; i++) {
    const v = black(F, K, T, sig, otmCall) - p;
    if (v === 0) return sig;
    if (v > 0) hi = sig; else lo = sig;
    const vega = F * normPdf(Math.log(F / K) / (sig * sq) + sig * sq / 2) * sq;
    let next = sig - v / vega;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    if (Math.abs(next - sig) <= 1e-13 * sig || hi - lo <= 1e-15 * hi) return next;
    sig = next;
  }
  return sig;
}
