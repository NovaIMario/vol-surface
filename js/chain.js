// Deribit option chains: instrument names, coin prices to dollars, dollars to implied volatility.
// Deribit's BTC and ETH options are inverse: quoted in coin, settled at 08:00 UTC on the expiry
// date, and priced off the future for that expiry with no discounting (rates are zero). So a coin
// price times the expiry's forward is an undiscounted Black-76 dollar price.
import { impliedVol } from './black.js';

const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
export const YEAR_MS = 365 * 86400e3;
export const MIN_TICK = 0.0001; // smallest price step in coin; a bid there says nothing about value

/** 'BTC-27MAR26-50000-C' -> { currency, code: '27MAR26', expiry (ms at 08:00 UTC), strike, call } */
export function parseInstrument(name) {
  const [currency, code, strike, type] = name.split('-');
  const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(code || '');
  if (!m || !(m[2] in MONTHS) || !(type === 'C' || type === 'P')) throw new Error('bad instrument ' + name);
  return { currency, code, expiry: Date.UTC(2000 + Number(m[3]), MONTHS[m[2]], Number(m[1]), 8), strike: Number(strike), call: type === 'C' };
}

/** The fields kept from Deribit's book summaries, and a compact table form for storing them. */
export const COLS = ['instrument_name', 'bid_price', 'ask_price', 'mark_price', 'mark_iv', 'underlying_price', 'estimated_delivery_price', 'open_interest', 'volume', 'creation_timestamp'];
export const pack = list => ({ cols: COLS, rows: list.map(x => COLS.map(c => x[c] ?? null)) });
export const unpack = ({ cols, rows }) => rows.map(r => Object.fromEntries(cols.map((c, i) => [c, r[i]])));

/**
 * Group a list of option book summaries by expiry and work out every quote's implied vols.
 * `now` defaults to the time Deribit stamped the data.
 */
export function parseChain(list, now = Math.max(...list.map(x => x.creation_timestamp))) {
  const byCode = new Map();
  let spot = NaN;
  for (const x of list) {
    const ins = parseInstrument(x.instrument_name);
    const T = (ins.expiry - now) / YEAR_MS;
    if (!(T > 0) || !(x.underlying_price > 0)) continue;
    if (x.estimated_delivery_price > 0) spot = x.estimated_delivery_price;
    let e = byCode.get(ins.code);
    if (!e) byCode.set(ins.code, e = { code: ins.code, expiry: ins.expiry, T, F: x.underlying_price, quotes: [] });
    const F = x.underlying_price, K = ins.strike, call = ins.call;
    const usd = p => (p > 0 ? p * F : null);
    const bid = usd(x.bid_price), ask = usd(x.ask_price), mark = usd(x.mark_price);
    const iv = p => (p ? impliedVol(p, F, K, T, call) : NaN);
    e.quotes.push({
      name: x.instrument_name, K, call, k: Math.log(K / F),
      bid, ask, mark, coinBid: x.bid_price || 0,
      bidIv: iv(bid), askIv: iv(ask), midIv: bid && ask ? iv((bid + ask) / 2) : NaN, markIv: x.mark_iv / 100,
      ownIv: iv(mark), oi: x.open_interest || 0, volume: x.volume || 0,
    });
  }
  const expiries = [...byCode.values()].sort((a, b) => a.expiry - b.expiry);
  for (const e of expiries) {
    e.quotes.sort((a, b) => a.K - b.K || a.call - b.call);
    // the summary is not one atomic snapshot, so the future can tick between quotes: use the median
    const Fs = e.quotes.map(q => q.K / Math.exp(q.k)).sort((a, b) => a - b);
    e.F = Fs[Fs.length >> 1];
  }
  return { now, spot, expiries };
}

/** Out-of-the-money quote at each strike: puts below the forward, calls at or above it. */
export const otm = e => e.quotes.filter(q => q.call === (q.K >= e.F));

/**
 * The quotes worth fitting a smile to: out of the money, with a real two-sided market (a bid above
 * the minimum tick), as points {k, w, iv, v, wt}. v weights each quote by its bid-ask width in
 * vol, so tight markets count for more; wt is the same weight carried over to total variance
 * (dw = 2 sigma T dsigma), so a least-squares fit in w is close to one in volatility.
 */
export function smilePoints(e) {
  const out = [];
  for (const q of otm(e)) {
    if (!(q.coinBid > MIN_TICK) || !(q.ask > q.bid) || !Number.isFinite(q.midIv) || !Number.isFinite(q.bidIv) || !Number.isFinite(q.askIv)) continue;
    const half = (q.askIv - q.bidIv) / 2, v = 1 / (half + 0.002) ** 2;
    out.push({ k: q.k, K: q.K, w: q.midIv * q.midIv * e.T, iv: q.midIv, bidIv: q.bidIv, askIv: q.askIv, v, wt: v / (2 * q.midIv * e.T) ** 2 });
  }
  return out;
}
