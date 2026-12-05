import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unpack } from '../js/chain.js';
import { buildSurface, constantMaturity, quantile, interp, ssviAt } from '../js/surface.js';
import { probAbove, volAt } from '../js/svi.js';

const surfaces = Object.fromEntries(['btc', 'eth'].map(c =>
  [c, buildSurface(unpack(JSON.parse(readFileSync(new URL(`./fixtures/${c}.json`, import.meta.url), 'utf8'))), { currency: c.toUpperCase() })]));

test('every expiry gets an SVI fit that sits inside the market', () => {
  for (const [c, s] of Object.entries(surfaces)) {
    assert.equal(s.fitted.length, 12);
    for (const f of s.fitted) {
      assert.ok(f.sviStats.rmse < 0.02, `${c} ${f.code} rmse ${f.sviStats.rmse}`);
      assert.ok(f.sviStats.inside > 0.9, `${c} ${f.code} inside ${f.sviStats.inside}`);
      assert.equal(f.butterfly.bad.length, 0, `${c} ${f.code} butterfly`);
    }
    assert.ok(s.summary.sviRmse < 0.01 && s.summary.sviInside > 0.97);
  }
});

test('the more flexible arbitrage-free surface fits better than plain SSVI, and SVI better still', () => {
  for (const s of Object.values(surfaces)) {
    const { sviRmse, essviRmse, ssviRmse } = s.summary;
    assert.ok(sviRmse < essviRmse && essviRmse < ssviRmse, JSON.stringify({ sviRmse, essviRmse, ssviRmse }));
  }
});

test('at-the-money total variance never falls with maturity', () => {
  for (const s of Object.values(surfaces)) {
    for (let i = 1; i < s.fitted.length; i++) assert.ok(s.fitted[i].theta >= s.fitted[i - 1].theta);
    // the interpolated slice in between keeps that property
    let last = 0;
    for (let d = 1; d <= 400; d += 3) { const th = ssviAt(s, d / 365).theta; assert.ok(th >= last); last = th; }
  }
});

test('constant-maturity numbers lie between the expiries either side', () => {
  for (const s of Object.values(surfaces)) {
    const cm = constantMaturity(s, 30), T = 30 / 365;
    const i = s.fitted.findIndex(f => f.T > T), a = s.fitted[i - 1], b = s.fitted[i];
    assert.ok(cm.atm <= Math.max(a.atm, b.atm) + 1e-9 && cm.atm >= Math.min(a.atm, b.atm) - 1e-9);
    assert.ok(cm.rr25 <= Math.max(a.rr25, b.rr25) && cm.rr25 >= Math.min(a.rr25, b.rr25));
    assert.ok(Math.abs(interp([1, 2], [10, 20], 1.25) - 12.5) < 1e-12);
  }
});

test('quantiles and probabilities of the implied distribution agree', () => {
  const s = surfaces.btc.fitted[7];
  for (const q of [0.05, 0.25, 0.5, 0.75, 0.95]) {
    const K = quantile(s.svi, s.F, q);
    assert.ok(Math.abs(1 - probAbove(s.svi, Math.log(K / s.F)) - q) < 1e-9);
  }
});

test('put skew lifts the median above where a lognormal model would put it', () => {
  // a fat left tail drags the mean (the forward) down, so the most likely outcomes sit higher
  for (const f of surfaces.btc.fitted) assert.ok(quantile(f.svi, f.F, 0.5) > f.F * Math.exp(-f.theta / 2), f.code);
});

test('skew numbers have the signs this market shows', () => {
  for (const s of Object.values(surfaces)) {
    for (const f of s.fitted) {
      assert.ok(f.rr25 < 0, 'puts over calls after a sell-off');
      assert.ok(volAt(f.svi, f.k25p, f.T) > f.atm);
    }
    assert.ok(s.summary.tradeable === 0 && Number.isFinite(s.summary.atm30));
  }
});
