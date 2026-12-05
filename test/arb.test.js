import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quoteScan, calendarScan, fee } from '../js/arb.js';
import { black } from '../js/black.js';
import { svi } from '../js/svi.js';
import { parseChain, unpack } from '../js/chain.js';

/** A synthetic expiry: Black prices on a smile, quoted `spread` either side of fair. */
function expiry(F, T, vol, strikes, tweak = () => 0, spread = 0.01) {
  const quotes = [];
  for (const K of strikes) {
    for (const call of [true, false]) {
      const fair = black(F, K, T, vol(K), call) + tweak(K, call);
      quotes.push({ name: `${K}-${call ? 'C' : 'P'}`, K, call, bid: fair * (1 - spread), ask: fair * (1 + spread) });
    }
  }
  return { F, T, quotes };
}
const strikes = [80, 85, 90, 95, 100, 105, 110, 115, 120];

test('fair quotes on a smooth smile show no arbitrage of any kind', () => {
  const r = quoteScan(expiry(100, 0.25, K => 0.5 - 0.3 * Math.log(K / 100), strikes));
  assert.deepEqual([r.mid.length, r.tradeable.length, r.afterFees.length], [0, 0, 0]);
});

test('an overpriced middle strike is caught as a butterfly, with and without fees', () => {
  // +3 dollars on the 105 call: sell it, buy the 100 and 110 calls around it
  const r = quoteScan(expiry(100, 0.25, () => 0.5, strikes, (K, call) => (K === 105 && call ? 3 : 0)));
  const fly = r.tradeable.find(x => x.kind === 'butterfly' && x.legs.join() === '100-C,105-C,110-C');
  assert.ok(fly && fly.edge > 2, JSON.stringify(r.tradeable.slice(0, 3)));
  assert.ok(r.mid.some(x => x.kind === 'butterfly' && x.legs.join() === '100-C,105-C,110-C'));
  assert.ok(r.afterFees.some(x => x.legs.join() === '100-C,105-C,110-C'));
});

test('a call priced above a lower-strike call is caught as a vertical spread', () => {
  const r = quoteScan(expiry(100, 0.25, () => 0.5, strikes, (K, call) => (K === 110 && call ? 5 : 0)));
  assert.ok(r.tradeable.some(x => x.kind === 'vertical' && x.legs.join() === '105-C,110-C'));
});

test('fees can eat a small edge', () => {
  // 0.03% of a forward of 100 is 3 cents a leg, so the 100/105/110 butterfly pays 6 cents in fees
  assert.equal(fee(100, 1), 0.03);
  assert.equal(fee(100, 0.1), 0.0125); // capped at 12.5% of a cheap option
  const C = K => black(100, K, 0.25, 0.5, true), fair = (C(100) + C(110)) / 2 - C(105);
  const scan = extra => quoteScan(expiry(100, 0.25, () => 0.5, strikes, (K, call) => (K === 105 && call ? fair + extra : 0), 0));
  const legs = x => x.legs.join() === '100-C,105-C,110-C';
  const small = scan(0.04), big = scan(0.1);
  assert.ok(Math.abs(small.tradeable.find(legs).edge - 0.04) < 1e-9);
  assert.ok(!small.afterFees.some(legs));
  assert.ok(Math.abs(big.afterFees.find(legs).edge - 0.04) < 1e-9);
});

test('calendar scan finds where a later smile dips below an earlier one', () => {
  const early = svi({ a: 0.01, b: 0.1, rho: -0.3, m: 0, sigma: 0.1 });
  const later = svi({ a: 0.02, b: 0.05, rho: -0.3, m: 0, sigma: 0.1 }); // higher at the money, flatter wings
  const r = calendarScan(early, later, -1, 1);
  assert.ok(r.worst < 0 && r.bad.length === 2, JSON.stringify(r));
  assert.ok(r.bad[0][1] < 0 && r.bad[1][0] > 0); // one dip in each wing
  assert.equal(calendarScan(early, early, -1, 1).bad.length, 0);
});

test("Deribit's real quotes hold no arbitrage that survives the bid-ask spread", () => {
  for (const c of ['btc', 'eth']) {
    const ch = parseChain(unpack(JSON.parse(readFileSync(new URL(`./fixtures/${c}.json`, import.meta.url), 'utf8'))));
    for (const e of ch.expiries) assert.equal(quoteScan(e).tradeable.length, 0, `${c} ${e.code}`);
  }
});
