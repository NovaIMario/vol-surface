import test from 'node:test';
import assert from 'node:assert/strict';
import { niceTicks, logTicks } from '../js/plot.js';

test('linear ticks are round, inside the range and at least three', () => {
  assert.deepEqual(niceTicks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
  assert.deepEqual(niceTicks(-40, 5, 4), [-40, -20, 0]);
  // a range that falls awkwardly between round numbers still gets three ticks
  assert.deepEqual(niceTicks(-0.48, 0.45, 3), [-0.25, 0, 0.25]);
  for (const [lo, hi, n] of [[0.95, 1.85, 5], [43000, 43100, 4], [0.0001, 0.0003, 3], [-3.7, 12.2, 6]]) {
    const t = niceTicks(lo, hi, n);
    assert.ok(t.length >= 3 && t.every(v => v >= lo - 1e-12 && v <= hi + 1e-12), `${lo}..${hi}: ${t}`);
  }
});

test('log ticks use round mantissas and fit the space', () => {
  // 1-2-5 per decade would need nine ticks here, so it settles for 1-3
  assert.deepEqual(logTicks(0.4, 360, 7), [1, 3, 10, 30, 100, 300]);
  const t = logTicks(17000, 120000, 7);
  assert.ok(t.length >= 3 && t.length <= 7, String(t));
  assert.ok(t.every(v => v >= 17000 && v <= 120000));
  assert.ok(t.every(v => [1, 1.5, 2, 3, 4, 5, 6, 7, 8].some(m => Math.abs(v / 10 ** Math.floor(Math.log10(v)) - m) < 1e-9)));
});
