import test from 'node:test';
import assert from 'node:assert/strict';
import { normCdf, normInv, black, impliedVol, greeks } from '../js/black.js';

// relative closeness, falling back to an absolute check when the reference is zero
const close = (a, b, rel, msg, scale = Math.abs(b) || 1) => assert.ok(Math.abs(a - b) <= rel * scale, `${msg}: ${a} vs ${b}`);

test('normal CDF matches reference values, deep into the tails', () => {
  const ref = [
    [0, 0.5], [1, 0.8413447460685429], [-1, 0.15865525393145705], [1.96, 0.9750021048517795],
    [-3, 0.0013498980316300946], [-5, 2.866515718791939e-7], [-10, 7.619853024160527e-24], [-20, 2.7536241186062344e-89],
  ];
  for (const [x, p] of ref) close(normCdf(x), p, 1e-12, `Phi(${x})`);
  assert.equal(normCdf(-40), 0);
  assert.equal(normCdf(40), 1);
});

test('inverse normal CDF undoes the CDF', () => {
  for (const x of [-8, -5, -2.5, -1, -0.3, 0, 0.3, 1, 2.5, 5]) close(normInv(normCdf(x)), x, 1e-9, `x=${x}`);
  assert.equal(normInv(0.5), 0);
  assert.equal(normInv(0), -Infinity);
});

test('put-call parity holds and prices respect their bounds', () => {
  for (const [F, K, T, s] of [[100, 80, 0.5, 0.4], [43000, 60000, 0.1, 0.9], [2500, 2500, 1 / 365, 1.2]]) {
    const c = black(F, K, T, s, true), p = black(F, K, T, s, false);
    close(c - p, F - K, 1e-12, 'parity', F);
    assert.ok(c >= Math.max(F - K, 0) && c <= F);
    assert.ok(p >= Math.max(K - F, 0) && p <= K);
  }
});

test('implied vol recovers the volatility across strikes, expiries and vol levels', () => {
  const F = 43000;
  let checked = 0;
  for (const T of [1 / 365, 7 / 365, 30 / 365, 0.5, 2]) {
    for (const k of [-2, -1, -0.5, -0.1, 0, 0.1, 0.5, 1, 2]) {
      for (const s of [0.05, 0.3, 0.8, 1.5, 3]) {
        const K = F * Math.exp(k), call = K >= F, price = black(F, K, T, s, call);
        if (price < 1e-10 * F) continue; // so far out of the money the price carries no information
        close(impliedVol(price, F, K, T, call), s, 1e-7, `T=${T} k=${k} s=${s}`);
        // the in-the-money twin gives the same answer through parity
        const twin = black(F, K, T, s, !call);
        close(impliedVol(twin, F, K, T, !call), s, 1e-6, `itm T=${T} k=${k} s=${s}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 120, `only ${checked} cases checked`);
});

test('implied vol rejects prices outside the no-arbitrage bounds', () => {
  assert.ok(Number.isNaN(impliedVol(5, 100, 90, 0.5, true)));   // below intrinsic of 10
  assert.ok(Number.isNaN(impliedVol(101, 100, 90, 0.5, true))); // above the forward
  assert.ok(Number.isNaN(impliedVol(0, 100, 110, 0.5, true)));
  assert.ok(Number.isNaN(impliedVol(1, 100, 110, 0, true)));
});

test('greeks agree with finite differences', () => {
  const F = 43000, K = 47000, T = 0.25, s = 0.7, h = 1e-4;
  const g = greeks(F, K, T, s, true);
  const dF = F * h;
  close(g.delta, (black(F + dF, K, T, s, true) - black(F - dF, K, T, s, true)) / (2 * dF), 1e-6, 'delta');
  close(g.vega, (black(F, K, T, s + h, true) - black(F, K, T, s - h, true)) / (2 * h) / 100, 1e-6, 'vega');
  close(g.gamma, (black(F + dF, K, T, s, true) - 2 * black(F, K, T, s, true) + black(F - dF, K, T, s, true)) / (dF * dF), 1e-4, 'gamma');
  // theta is the change per calendar day as time passes, so time to expiry shrinks
  close(g.theta, (black(F, K, T - h, s, true) - black(F, K, T + h, s, true)) / (2 * h) / 365, 1e-6, 'theta');
  assert.ok(greeks(F, K, T, s, false).delta < 0);
});
