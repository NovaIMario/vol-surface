import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseInstrument, parseChain, pack, unpack, otm, smilePoints, MIN_TICK } from '../js/chain.js';

const fixture = c => unpack(JSON.parse(readFileSync(new URL(`./fixtures/${c}.json`, import.meta.url), 'utf8')));

test('instrument names decode to strike, type and an 08:00 UTC expiry', () => {
  assert.deepEqual(parseInstrument('BTC-9DEC26-41000-P'), { currency: 'BTC', code: '9DEC26', expiry: Date.UTC(2026, 11, 9, 8), strike: 41000, call: false });
  assert.equal(parseInstrument('ETH-24SEP27-3000-C').expiry, Date.UTC(2027, 8, 24, 8));
  assert.throws(() => parseInstrument('BTC-PERPETUAL'));
  assert.throws(() => parseInstrument('BTC-9XYZ26-41000-P'));
});

test('the compact table form round-trips', () => {
  const list = fixture('btc').slice(0, 20);
  assert.deepEqual(unpack(pack(list)), list);
});

test('chains group by expiry, sorted, with puts and calls at every strike', () => {
  for (const c of ['btc', 'eth']) {
    const ch = parseChain(fixture(c));
    assert.equal(ch.expiries.length, 12);
    assert.ok(ch.spot > 0);
    for (let i = 1; i < ch.expiries.length; i++) assert.ok(ch.expiries[i].T > ch.expiries[i - 1].T);
    for (const e of ch.expiries) {
      assert.ok(e.T > 0 && e.F > 0);
      assert.equal(e.quotes.filter(q => q.call).length, e.quotes.filter(q => !q.call).length);
      assert.ok(otm(e).every(q => q.call === (q.K >= e.F)));
    }
  }
});

test("our implied vols from Deribit's mark prices match Deribit's own mark IVs", () => {
  // pins the conventions: coin prices times the expiry's future, 08:00 UTC expiry, 365-day year
  for (const c of ['btc', 'eth']) {
    const diffs = [];
    for (const e of parseChain(fixture(c)).expiries) {
      if (e.T < 2 / 365) continue; // the last hours before expiry are noisy in any snapshot
      for (const q of otm(e)) if (Number.isFinite(q.ownIv)) diffs.push(Math.abs(q.ownIv - q.markIv) * 100);
    }
    diffs.sort((a, b) => a - b);
    assert.ok(diffs.length > 300, `${c}: ${diffs.length} quotes`);
    assert.ok(diffs[Math.floor(diffs.length / 2)] < 0.03, `${c} median ${diffs[Math.floor(diffs.length / 2)]}`);
    assert.ok(diffs[Math.floor(diffs.length * 0.95)] < 0.25, `${c} p95 ${diffs[Math.floor(diffs.length * 0.95)]}`);
  }
});

test('smile points are out-of-the-money two-sided quotes with mid vol inside the spread', () => {
  for (const e of parseChain(fixture('btc')).expiries) {
    const pts = smilePoints(e);
    assert.ok(pts.length >= 20, `${e.code}: ${pts.length}`);
    for (const p of pts) {
      const q = e.quotes.find(x => x.K === p.K && x.call === (p.K >= e.F));
      assert.ok(q.coinBid > MIN_TICK);
      assert.ok(p.bidIv <= p.iv && p.iv <= p.askIv);
      assert.ok(Math.abs(p.w - p.iv * p.iv * e.T) < 1e-15);
    }
  }
});
