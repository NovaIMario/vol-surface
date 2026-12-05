import test from 'node:test';
import assert from 'node:assert/strict';
import { realisedVol, premium, premiumStats } from '../js/history.js';
import { rng, gauss } from '../js/rng.js';

const day = i => new Date(Date.UTC(2026, 0, 1) + i * 86400e3).toISOString().slice(0, 10);

test('realised vol of a known path', () => {
  // alternating +1% and -1% log returns: every r^2 is 1e-4, so vol = sqrt(365e-4)
  const closes = [100];
  for (let i = 1; i <= 40; i++) closes.push(closes[i - 1] * Math.exp(i % 2 ? 0.01 : -0.01));
  const rv = realisedVol(closes, 30);
  assert.equal(rv[29], null);
  assert.ok(Math.abs(rv[30] - Math.sqrt(365e-4)) < 1e-12);
  assert.ok(Math.abs(rv[40] - Math.sqrt(365e-4)) < 1e-12);
});

test('realised vol estimates the volatility of a simulated random walk', () => {
  const z = gauss(rng(3)), sigma = 0.6, closes = [100];
  for (let i = 1; i <= 5000; i++) closes.push(closes[i - 1] * Math.exp(sigma * Math.sqrt(1 / 365) * z()));
  const rv = realisedVol(closes, 5000);
  assert.ok(Math.abs(rv[5000] - sigma) < 0.02, String(rv[5000]));
});

test('premium compares each DVOL reading with the volatility of the next 30 days', () => {
  const perp = [], dvol = [];
  let p = 100;
  for (let i = 0; i < 80; i++) {
    if (i) p *= Math.exp(i % 2 ? 0.02 : -0.02); // realised vol sqrt(365 * 4e-4) = 38.2%
    perp.push([day(i), p]);
    dvol.push([day(i), 50]);
  }
  const rows = premium(dvol, perp);
  assert.equal(rows.length, 80);
  const rv = Math.sqrt(365 * 4e-4);
  assert.ok(Math.abs(rows[0].next - rv) < 1e-12 && rows[0].trailing === null);
  assert.ok(Math.abs(rows[0].gap - (0.5 - rv)) < 1e-12);
  assert.equal(rows[50].next, null); // the next 30 days have not happened yet
  const stats = premiumStats(rows);
  assert.equal(stats.days, 50);
  assert.equal(stats.above, 1);
});

test('days missing from the price history are skipped, not misaligned', () => {
  const perp = [[day(0), 100], [day(1), 101], [day(3), 99]];
  const rows = premium([[day(2), 60], [day(3), 61]], perp, 1);
  assert.deepEqual(rows.map(r => r.date), [day(3)]);
});
