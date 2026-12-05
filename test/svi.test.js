import test from 'node:test';
import assert from 'node:assert/strict';
import { svi, gFn, density, probAbove, callDelta, strikeForDelta, butterflyScan, fitSVI, volAt } from '../js/svi.js';
import { black } from '../js/black.js';
import { rng, gauss } from '../js/rng.js';

const simpson = (f, lo, hi, n) => {
  const h = (hi - lo) / n;
  let s = f(lo) + f(hi);
  for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(lo + i * h);
  return s * h / 3;
};
// Gatheral and Jacquier's example of an SVI slice with butterfly arbitrage (Axel Vogt's parameters)
const VOGT = svi({ a: -0.0410, b: 0.1331, rho: 0.3060, m: 0.3586, sigma: 0.4153 });
const NICE = svi({ a: 0.02, b: 0.2, rho: -0.4, m: 0.05, sigma: 0.2 });

test('SVI derivatives match finite differences', () => {
  const h = 1e-5;
  for (const k of [-1, -0.2, 0, 0.05, 0.4, 1.5]) {
    assert.ok(Math.abs(NICE.w1(k) - (NICE.w(k + h) - NICE.w(k - h)) / (2 * h)) < 1e-8);
    assert.ok(Math.abs(NICE.w2(k) - (NICE.w(k + h) - 2 * NICE.w(k) + NICE.w(k - h)) / (h * h)) < 1e-4);
  }
});

test('a flat smile has g = 1 and the lognormal density', () => {
  const flat = { w: () => 0.09, w1: () => 0, w2: () => 0 };
  for (const k of [-0.5, 0, 0.3]) {
    assert.equal(gFn(flat, k), 1);
    const z = (k + 0.045) / 0.3; // ln(S/F) ~ N(-w/2, w)
    assert.ok(Math.abs(density(flat, k) - Math.exp(-z * z / 2) / (0.3 * Math.sqrt(2 * Math.PI))) < 1e-14);
  }
});

test("Vogt's slice is caught with butterfly arbitrage; a sane slice is clean", () => {
  const v = butterflyScan(VOGT, -1.5, 1.5);
  assert.ok(v.minG < -0.03, `minG ${v.minG}`);
  assert.equal(v.bad.length, 1);
  assert.ok(v.bad[0][0] > 0.6 && v.bad[0][1] < 1.3, String(v.bad));
  assert.ok(density(VOGT, 0.9) < 0);
  assert.deepEqual(butterflyScan(NICE, -3, 3).bad, []);
});

test('implied density is a probability distribution with the forward as its mean', () => {
  for (const s of [NICE, VOGT]) {
    assert.ok(Math.abs(simpson(k => density(s, k), -12, 12, 24000) - 1) < 1e-6);
    assert.ok(Math.abs(simpson(k => Math.exp(k) * density(s, k), -12, 12, 24000) - 1) < 1e-6);
  }
});

test('density and digital probabilities agree with Breeden-Litzenberger on Black prices', () => {
  const F = 100, T = 1, call = K => black(F, K, T, volAt(NICE, Math.log(K / F), T), true);
  for (const K of [60, 90, 100, 120, 180]) {
    const h = 1e-3 * K, k = Math.log(K / F);
    const dC = (call(K + h) - call(K - h)) / (2 * h);
    const d2C = (call(K + h) - 2 * call(K) + call(K - h)) / (h * h);
    assert.ok(Math.abs(probAbove(NICE, k) + dC) < 1e-5, `P(S>${K})`);
    assert.ok(Math.abs(density(NICE, k) / K - d2C) < 1e-6, `density at ${K}`);
  }
  // integrating the density from k upwards gives the same probability
  assert.ok(Math.abs(simpson(x => density(NICE, x), 0.2, 12, 20000) - probAbove(NICE, 0.2)) < 1e-6);
});

test('25-delta strikes have the right deltas and sit either side of the forward', () => {
  const kc = strikeForDelta(NICE, 0.25, NICE.w(0)), kp = strikeForDelta(NICE, 0.75, NICE.w(0));
  assert.ok(Math.abs(callDelta(NICE, kc) - 0.25) < 1e-10);
  assert.ok(Math.abs(callDelta(NICE, kp) - 0.75) < 1e-10);
  assert.ok(kp < 0 && kc > 0);
});

test('SVI fit recovers the exact parameters from clean data', () => {
  for (const p of [{ a: 0.02, b: 0.2, rho: -0.4, m: 0.05, sigma: 0.2 }, { a: 0.0004, b: 0.01, rho: 0.3, m: -0.01, sigma: 0.03 }]) {
    const s = svi(p), width = 0.8 * Math.max(p.sigma * 4, 0.1);
    const pts = Array.from({ length: 31 }, (_, i) => { const k = -width + 2 * width * i / 30; return { k, w: s.w(k) }; });
    const fit = fitSVI(pts);
    for (const key of Object.keys(p)) assert.ok(Math.abs(fit[key] - p[key]) < 1e-6 * Math.max(1, Math.abs(p[key]) * 10), `${key}: ${fit[key]} vs ${p[key]}`);
  }
});

test('SVI fit on noisy quotes stays within the noise and respects its constraints', () => {
  const u = rng(11), z = gauss(u), T = 0.25;
  const truth = svi({ a: 0.01, b: 0.15, rho: -0.3, m: 0, sigma: 0.15 });
  const pts = Array.from({ length: 40 }, (_, i) => {
    const k = -0.6 + 1.2 * i / 39, vol = volAt(truth, k, T) + 0.005 * z(); // half a vol point of noise
    return { k, w: vol * vol * T };
  });
  const fit = fitSVI(pts);
  const rmse = Math.sqrt(pts.reduce((t, p) => t + (volAt(fit, p.k, T) - volAt(truth, p.k, T)) ** 2, 0) / pts.length);
  assert.ok(rmse < 0.003, `rmse ${rmse}`);
  assert.ok(fit.b >= 0 && Math.abs(fit.rho) <= 1);
  assert.ok(fit.b * (1 + Math.abs(fit.rho)) <= 2 + 1e-9);
  assert.ok(fit.a + fit.b * fit.sigma * Math.sqrt(1 - fit.rho ** 2) >= 0); // smallest variance
});

test('SVI fit allows a negative level a when the variance stays positive', () => {
  // a < 0 is common for long-dated, round smiles; the minimum variance a + b sigma sqrt(1 - rho^2) is 0.035
  const p = { a: -0.02, b: 0.2, rho: -0.1, m: 0.1, sigma: 0.3 };
  const s = svi(p);
  const pts = Array.from({ length: 41 }, (_, i) => { const k = -1.2 + 2.4 * i / 40; return { k, w: s.w(k) }; });
  const fit = fitSVI(pts);
  for (const key of Object.keys(p)) assert.ok(Math.abs(fit[key] - p[key]) < 1e-6, `${key}: ${fit[key]} vs ${p[key]}`);
});

test('the wing-slope bound holds even when the data asks for steeper wings', () => {
  // a V-shaped smile with slopes 3: no arbitrage-free slice has wings that steep
  const pts = Array.from({ length: 21 }, (_, i) => { const k = -1 + i / 10; return { k, w: 0.05 + 3 * Math.abs(k) }; });
  const fit = fitSVI(pts);
  assert.ok(fit.b * (1 + Math.abs(fit.rho)) <= 2 + 1e-9, `slope ${fit.b * (1 + Math.abs(fit.rho))}`);
});
