import test from 'node:test';
import assert from 'node:assert/strict';
import { ssvi, ssviParams, fitSSVI } from '../js/ssvi.js';
import { gFn, density } from '../js/svi.js';
import { calendarScan } from '../js/arb.js';
import { rng } from '../js/rng.js';

test('SSVI goes through the at-the-money variance and has the right derivatives', () => {
  const s = ssvi(0.08, { rho: -0.4, eta: 1.2, gamma: 0.4 }), h = 1e-5;
  assert.ok(Math.abs(s.w(0) - 0.08) < 1e-15);
  for (const k of [-1, -0.1, 0, 0.2, 1.3]) {
    assert.ok(Math.abs(s.w1(k) - (s.w(k + h) - s.w(k - h)) / (2 * h)) < 1e-8);
    assert.ok(Math.abs(s.w2(k) - (s.w(k + h) - 2 * s.w(k) + s.w(k - h)) / (h * h)) < 1e-4);
  }
});

test('any parameters the fitter can reach give a surface with no static arbitrage', () => {
  const r = rng(5), ks = Array.from({ length: 301 }, (_, i) => -3 + 6 * i / 300);
  for (let t = 0; t < 200; t++) {
    const p = ssviParams([(r() - 0.5) * 6, (r() - 0.5) * 8, (r() - 0.5) * 8]);
    assert.ok(p.eta * (1 + Math.abs(p.rho)) <= 2 && p.gamma > 0 && p.gamma <= 0.5);
    const thetas = [0.001, 0.004, 0.02, 0.06, 0.2, 0.5, 1.5];
    let prev = null;
    for (const th of thetas) {
      const s = ssvi(th, p);
      for (const k of ks) assert.ok(gFn(s, k) >= -1e-12, `butterfly at k=${k} theta=${th} ${JSON.stringify(p)}`);
      if (prev) assert.equal(calendarScan(prev, s, -3, 3).bad.length, 0, `calendar theta=${th} ${JSON.stringify(p)}`);
      prev = s;
    }
  }
});

test('SSVI densities integrate to one', () => {
  const s = ssvi(0.1, { rho: -0.5, eta: 1.1, gamma: 0.3 });
  let mass = 0;
  for (let i = 0; i < 40000; i++) mass += density(s, -10 + 20 * (i + 0.5) / 40000) * 20 / 40000;
  assert.ok(Math.abs(mass - 1) < 1e-6, String(mass));
});

test('SSVI fit recovers the parameters behind a synthetic surface', () => {
  const truth = { rho: -0.35, eta: 0.9, gamma: 0.35 };
  const slices = [[7, 0.01], [30, 0.035], [90, 0.09], [180, 0.16], [365, 0.3]].map(([days, theta]) => {
    const T = days / 365, s = ssvi(theta, truth), width = 2.5 * Math.sqrt(theta);
    const pts = Array.from({ length: 21 }, (_, i) => { const k = -width + 2 * width * i / 20; return { k, iv: Math.sqrt(s.w(k) / T), v: 1 }; });
    return { T, theta, pts };
  });
  const { params, rmse } = fitSSVI(slices);
  assert.ok(rmse < 1e-6, `rmse ${rmse}`);
  for (const key of Object.keys(truth)) assert.ok(Math.abs(params[key] - truth[key]) < 1e-3, `${key}: ${params[key]}`);
});
