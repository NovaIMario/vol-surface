// Nightly snapshot. Fetches Deribit's BTC and ETH option chains, DVOL and perpetual prices
// through the public API, saves the chains for the site (data/latest.json) and adds today's
// surface numbers to data/history.json. Run by GitHub Actions once a day; `npm run snapshot`
// does the same by hand.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { COLS, pack } from '../js/chain.js';
import { buildSurface } from '../js/surface.js';

const API = 'https://www.deribit.com/api/v2/public/';
const CURRENCIES = ['BTC', 'ETH'];
const DAY = 86400e3, YEARS_BACK = 3;
const dir = new URL('../data/', import.meta.url);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);

/** One public API call, with a polite back-off if the server is busy. */
async function get(method, params, tries = 3) {
  const url = `${API}${method}?${new URLSearchParams(params)}`;
  for (let i = 1; ; i++) {
    let res = null;
    try { res = await fetch(url, { headers: { 'user-agent': 'vol-surface snapshot (github.com/NovaIMario/vol-surface)' } }); } catch (e) { if (i >= tries) throw e; }
    if (res && res.ok) {
      const body = await res.json();
      if ('result' in body) return body.result;
      throw new Error(`${method}: ${JSON.stringify(body.error)}`);
    }
    if (res && res.status !== 429 && res.status < 500) throw new Error(`${method}: HTTP ${res.status}`);
    if (i >= tries) throw new Error(`${method}: gave up after ${tries} tries`);
    await sleep(3000 * i);
  }
}

/** Daily DVOL closes, following Deribit's continuation token back to `from`. */
async function dvolHistory(currency, from, to) {
  const rows = [];
  let end = to;
  for (let page = 0; page < 20 && end > from; page++) {
    const r = await get('get_volatility_index_data', { currency, start_timestamp: from, end_timestamp: end, resolution: '1D' });
    rows.push(...r.data);
    if (!r.continuation || r.continuation >= end) break;
    end = r.continuation;
    await sleep(300);
  }
  return rows.map(([t, , , , close]) => [isoDay(t), close]);
}

/** Daily closes of the perpetual future. */
async function perpHistory(currency, from, to) {
  const r = await get('get_tradingview_chart_data', { instrument_name: `${currency}-PERPETUAL`, start_timestamp: from, end_timestamp: to, resolution: '1D' });
  return r.ticks.map((t, i) => [isoDay(t), r.close[i]]);
}

/** Union of two [date, value] series; newer values win on the same date. */
function merge(old = [], fresh = []) {
  const m = new Map(old);
  for (const [d, v] of fresh) m.set(d, v);
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** Round numbers to 5 significant figures, all the way down, to keep the history small. */
const round = x => (typeof x === 'number' ? Number(x.toPrecision(5)) : Array.isArray(x) ? x.map(round)
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, round(v)])) : x);

const now = Date.now(), today = isoDay(now);
const histFile = new URL('history.json', dir);
const history = existsSync(histFile) ? JSON.parse(readFileSync(histFile, 'utf8')) : {};
const latest = { fetched: new Date(now).toISOString(), chains: {} };

for (const currency of CURRENCIES) {
  const list = await get('get_book_summary_by_currency', { currency, kind: 'option' });
  const rows = list.map(x => Object.fromEntries(COLS.map(c => [c, x[c] ?? null])));
  latest.chains[currency] = pack(rows);
  const surf = buildSurface(rows, { currency });
  const h = (history[currency] ||= { days: [], dvol: [], perp: [] });
  h.days = h.days.filter(d => d.date !== today).concat({ date: today, ...round(surf.summary) }).sort((a, b) => (a.date < b.date ? -1 : 1));
  const from = now - YEARS_BACK * 365 * DAY;
  h.dvol = merge(h.dvol, await dvolHistory(currency, from, now));
  h.perp = merge(h.perp, await perpHistory(currency, from, now));
  const s = surf.summary;
  console.log(`${currency}: ${rows.length} options, ${s.expiries} expiries, 30d ATM ${(s.atm30 * 100).toFixed(1)}%, `
    + `SVI rmse ${(s.sviRmse * 100).toFixed(2)} vol pts, ${s.tradeable} tradeable arbitrages, `
    + `${h.dvol.length} DVOL days, ${h.perp.length} price days`);
  await sleep(500);
}

mkdirSync(dir, { recursive: true });
writeFileSync(new URL('latest.json', dir), JSON.stringify(latest));
writeFileSync(histFile, JSON.stringify(history));
