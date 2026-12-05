import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { essvi, psiMax, calendarMargin, fitESSVI } from '../js/essvi.js';
import { ssvi } from '../js/ssvi.js';
import { gFn } from '../js/svi.js';
import { unpack } from '../js/chain.js';
import { buildSurface } from '../js/surface.js';
import { rng } from '../js/rng.js';

// k on a grid that reaches far into both wings
const WIDE = Array.from({ length: 4001 }, (_, i) => { const x = -1 + i / 2000; return Math.sign(x) * (Math.exp(10 * Math.abs(x)) - 1) / 200; });
const below = (a, b) => WIDE.some(k => b.w(k) < a.w(k) - 1e-13 * (1 + Math.abs(k)));

test('an eSSVI slice is an SSVI slice with psi = theta phi', () => {
  const p = { rho: -0.3, eta: 1.1, gamma: 0.4 }, theta = 0.07;
  const a = ssvi(theta, p), b = essvi(theta, p.rho, theta * a.phi), h = 1e-5;
  for (const k of [-2, -0.3, 0, 0.4, 3]) {
    assert.ok(Math.abs(a.w(k) - b.w(k)) < 1e-15);
    assert.ok(Math.abs(b.w1(k) - (b.w(k + h) - b.w(k - h)) / (2 * h)) < 1e-8);
    assert.ok(Math.abs(b.w2(k) - (b.w(k + h) - 2 * b.w(k) + b.w(k - h)) / (h * h)) < 1e-4);
  }
});

test('slices within the curvature bound have no butterfly arbitrage', () => {
  const r = rng(9);
  for (let t = 0; t < 300; t++) {
    const theta = 0.001 + r() * 0.6, rho = (r() * 2 - 1) * 0.95, psi = psiMax(theta, rho) * r();
    const s = essvi(theta, rho, psi);
    assert.ok(WIDE.every(k => gFn(s, k) >= -1e-12), `theta ${theta} rho ${rho} psi ${psi}`);
  }
});

test('the ellipse condition decides calendar arbitrage exactly as a brute-force scan does', () => {
  const r = rng(42);
  let clean = 0, crossed = 0;
  for (let t = 0; t < 400; t++) {
    const a = { theta: 0.01 + r() * 0.3, rho: (r() * 2 - 1) * 0.9, psi: 0.05 + r() * 0.8 };
    const b = { theta: a.theta * (1 + r() * 0.6), rho: Math.max(-0.99, Math.min(0.99, a.rho + (r() * 2 - 1) * 0.4)), psi: a.psi * (0.9 + r() * 0.6) };
    const ok = calendarMargin(a, b) >= 0;
    const brute = !below(essvi(a.theta, a.rho, a.psi), essvi(b.theta, b.rho, b.psi)) && b.psi * (1 + b.rho) >= a.psi * (1 + a.rho) && b.psi * (1 - b.rho) >= a.psi * (1 - a.rho);
    assert.equal(ok, brute, JSON.stringify({ a, b }));
    if (ok) clean++; else crossed++;
  }
  assert.ok(clean > 50 && crossed > 50, `${clean} clean, ${crossed} crossed`); // both cases were exercised
});

test('the calibrated eSSVI surfaces for BTC and ETH are free of static arbitrage', () => {
  for (const c of ['btc', 'eth']) {
    const surf = buildSurface(unpack(JSON.parse(readFileSync(new URL(`./fixtures/${c}.json`, import.meta.url), 'utf8'))));
    let prev = null;
    for (const s of surf.fitted) {
      const e = s.essvi;
      assert.ok(WIDE.every(k => gFn(e, k) >= -1e-12), `${c} ${s.code} butterfly`);
      if (prev) assert.ok(!below(prev, e), `${c} ${s.code} calendar`);
      prev = e;
    }
  }
});

test('eSSVI calibration recovers a synthetic surface', () => {
  const truth = [[7, 0.01, -0.5, 0.08], [30, 0.035, -0.45, 0.16], [90, 0.09, -0.4, 0.26], [365, 0.3, -0.3, 0.45]];
  const slices = truth.map(([days, theta, rho, psi]) => {
    const T = days / 365, s = essvi(theta, rho, psi), width = 2.5 * Math.sqrt(theta);
    return { T, theta, pts: Array.from({ length: 21 }, (_, i) => { const k = -width + 2 * width * i / 20; return { k, iv: Math.sqrt(s.w(k) / T), v: 1 }; }) };
  });
  fitESSVI(slices).forEach((f, i) => {
    assert.ok(Math.abs(f.rho - truth[i][2]) < 1e-4 && Math.abs(f.psi - truth[i][3]) < 1e-4, `slice ${i}: ${f.rho} ${f.psi}`);
    assert.ok(f.rmse < 1e-6);
  });
});
