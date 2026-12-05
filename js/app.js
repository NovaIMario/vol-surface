// The page: loads the nightly snapshot, then live chains from Deribit, builds the surfaces in the
// browser with the same code the tests check, and draws every section.
import { COLS, pack, unpack } from './chain.js';
import { buildSurface, quantile } from './surface.js';
import { volAt, density, probAbove, butterflyScan, strikeForDelta, callDelta } from './svi.js';
import { normCdf } from './black.js';
import { premium, premiumStats } from './history.js';
import { plot, tableView } from './plot.js';

const $ = id => document.getElementById(id);
const COLOR = { s1: 'var(--s1)', s2: 'var(--s2)', muted: 'var(--muted)', neg: 'var(--neg)' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RANGES = [['6M', 182], ['1Y', 365], ['3Y', 1096]];
const API = 'https://www.deribit.com/api/v2/public/';

const state = { ccy: 'BTC', code: null, range: 365, chains: null, meta: null, surf: {}, history: null, level: {}, liveFailed: false };

// ---------- formatting ----------
const pct = (v, d = 1) => (Number.isFinite(v) ? `${(v * 100).toFixed(d)}%` : '–');
const pts = (v, d = 1) => (Number.isFinite(v) ? `${v < 0 ? '−' : '+'}${Math.abs(v * 100).toFixed(d)} pts` : '–');
const signed = (v, d = 1) => `${v < 0 ? '−' : '+'}${Math.abs(v * 100).toFixed(d)}%`;
function money(v) {
  if (!Number.isFinite(v)) return '–';
  const d = v < 100 ? 2 : v < 1000 ? 1 : 0;
  return '$' + v.toLocaleString('en-US', { maximumFractionDigits: d });
}
const axisMoney = v => (v >= 10000 ? `$${(v / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K` : `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
function dayLabel(ms, year) {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year ? ' ' + d.getUTCFullYear() : ''}`;
}
const expLabel = (ms, now) => dayLabel(ms, new Date(ms).getUTCFullYear() !== new Date(now).getUTCFullYear());
function tenor(T) {
  const d = T * 365;
  return d < 1 ? `${Math.max(1, Math.round(d * 24))}h` : d < 10 ? `${d.toFixed(1)}d` : `${Math.round(d)}d`;
}
const clock = ms => new Date(ms).toISOString().slice(11, 16) + ' UTC';
const ticksDays = v => (v < 1 ? `${Math.round(v * 24)}h` : `${v}d`);

function el(tag, cls, parent, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  if (parent) parent.appendChild(n);
  return n;
}
function status(parent, ok, text) { return el('span', ok ? 'ok' : 'warn', parent, text); }
function dl(parent, rows) {
  const list = el('dl', '', parent);
  for (const [k, v] of rows) {
    el('dt', '', list, k);
    const dd = el('dd', '', list);
    if (v instanceof Node) dd.appendChild(v); else dd.textContent = v;
  }
  return list;
}
function table(node, head, rows) {
  node.textContent = '';
  const tr = el('tr', '', el('thead', '', node));
  for (const h of head) el('th', h.num ? 'num' : '', tr, h.label);
  const body = el('tbody', '', node);
  for (const r of rows) {
    const row = el('tr', '', body);
    r.forEach((cell, i) => {
      const td = el('td', head[i].num ? 'num' : '', row);
      if (cell instanceof Node) td.appendChild(cell); else td.textContent = cell;
    });
  }
}
const paddedRange = (vals, pad = 0.08) => {
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || Math.abs(hi) || 1;
  return [lo - span * pad, hi + span * pad];
};

// ---------- data ----------
function surface(ccy = state.ccy) {
  return (state.surf[ccy] ||= buildSurface(unpack(state.chains[ccy]), { currency: ccy }));
}
const slice = s => s.fitted.find(f => f.code === state.code) || s.fitted[0];
function defaultExpiry(s) {
  return s.fitted.reduce((b, f) => (Math.abs(f.T * 365 - 30) < Math.abs(b.T * 365 - 30) ? f : b)).code;
}

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

async function goLive() {
  const btn = $('refresh');
  btn.disabled = true;
  document.body.classList.add('refreshing');
  try {
    const chains = {};
    await Promise.all(['BTC', 'ETH'].map(async c => {
      const j = await getJSON(`${API}get_book_summary_by_currency?currency=${c}&kind=option`);
      chains[c] = pack(j.result.map(x => Object.fromEntries(COLS.map(k => [k, x[k] ?? null]))));
    }));
    state.chains = chains;
    state.meta = { live: true, at: Date.now() };
    state.surf = {};
    state.liveFailed = false;
    render();
  } catch {
    state.liveFailed = true;
    renderStatus();
  } finally {
    btn.disabled = false;
    document.body.classList.remove('refreshing');
  }
}

// ---------- sections ----------
function renderStatus() {
  const m = state.meta, node = $('status');
  if (!m) return;
  node.textContent = m.live
    ? `Live from Deribit, updated ${clock(m.at)}. Fits and checks run in your browser.`
    : `Nightly snapshot from ${dayLabel(m.at, true)}, ${clock(m.at)}.${state.liveFailed ? ' Live data could not be loaded, so this is the latest snapshot.' : ''}`;
}

function renderKpis(s) {
  const sum = s.summary, h = state.history?.[state.ccy], box = $('kpis');
  box.textContent = '';
  const tile = (label, value, sub, mark) => {
    const t = el('div', 'tile', box);
    el('div', 'label', t, label);
    const v = el('div', 'value', t);
    if (mark !== undefined) status(v, mark, value); else v.textContent = value;
    el('div', 'sub', t, sub);
  };
  const near = s.fitted[0];
  tile(`${state.ccy} index`, money(s.spot), `Nearest future ${money(near.F)}`);
  tile('30-day ATM vol', pct(sum.atm30), `7-day ${pct(sum.atm7)}, 90-day ${pct(sum.atm90)}`);
  tile('25Δ risk reversal', pts(sum.rr25), sum.rr25 < 0 ? '30 days. Puts cost more than calls' : '30 days. Calls cost more than puts');
  tile('25Δ butterfly', pts(sum.bf25), '30 days. Wings against the money');
  if (h?.dvol.length) {
    const rows = premium(h.dvol, h.perp), last = rows[rows.length - 1];
    tile('DVOL', h.dvol[h.dvol.length - 1][1].toFixed(1), `Realised over the last 30 days ${pct(last?.trailing)}`);
  }
  tile('SVI fit error', `${(sum.sviRmse * 100).toFixed(2)} pts`, `${pct(sum.sviInside, 0)} of fitted vols inside bid–ask`);
  tile('Tradeable arbitrage', sum.tradeable ? String(sum.tradeable) : 'None', `Across ${sum.quotes.toLocaleString('en-US')} quotes, before fees`, sum.tradeable === 0);
}

function renderChips(s) {
  const box = $('expiries');
  box.textContent = '';
  for (const f of s.fitted) {
    const b = el('button', '', box);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(f.code === state.code));
    el('span', '', b, expLabel(f.expiry, s.now));
    el('small', '', b, tenor(f.T));
    b.addEventListener('click', () => { state.code = f.code; renderChips(s); renderSmile(s); renderDensity(s); });
  }
}

function renderSmile(s) {
  const f = slice(s), now = s.now;
  $('smile-title').textContent = `${state.ccy} implied volatility by strike, expiring ${expLabel(f.expiry, now)} (${tenor(f.T)})`;
  const [k0, k1] = f.kRange, pad = 0.06 * (k1 - k0), n = 180;
  const ks = Array.from({ length: n }, (_, i) => k0 - pad + (k1 - k0 + 2 * pad) * i / (n - 1));
  const line = sm => ks.map(k => [f.F * Math.exp(k), volAt(sm, k, f.T)]);
  const sviLine = line(f.svi), essLine = line(f.essvi);
  const all = [...f.pts.flatMap(p => [p.bidIv, p.askIv]), ...sviLine.map(p => p[1]), ...essLine.map(p => p[1])];
  const [ylo, yhi] = paddedRange(all, 0.06);
  const delta = p => { const d = callDelta(f.svi, p.k); return p.K >= f.F ? d : d - 1; };
  plot($('smile'), {
    label: `${state.ccy} implied volatility smile for ${expLabel(f.expiry, now)}`,
    height: 320,
    x: { min: f.F * Math.exp(k0 - pad), max: f.F * Math.exp(k1 + pad), log: true, fmt: axisMoney },
    y: { min: Math.max(0, ylo), max: yhi, fmt: v => `${Math.round(v * 100)}%` },
    series: [
      { name: 'Market bid–ask', kind: 'range', color: COLOR.muted, points: f.pts.map(p => [p.K, p.bidIv, p.askIv]) },
      { name: 'SVI fit', kind: 'line', color: COLOR.s1, points: sviLine },
      { name: 'eSSVI, arbitrage-free', kind: 'line', color: COLOR.s2, points: essLine },
    ],
    rules: [{ x: f.F, label: 'Forward' }],
    snap: f.pts.map(p => p.K),
    tooltip: i => {
      const p = f.pts[i], a = volAt(f.svi, p.k, f.T), b = volAt(f.essvi, p.k, f.T);
      return {
        title: `${money(p.K)} ${p.K >= f.F ? 'call' : 'put'}, delta ${delta(p).toFixed(2)}`,
        rows: [
          { name: 'bid–ask', value: `${pct(p.bidIv)} – ${pct(p.askIv)}`, color: COLOR.muted, kind: 'range' },
          { name: 'SVI', value: pct(a), color: COLOR.s1 },
          { name: 'eSSVI', value: pct(b), color: COLOR.s2 },
        ],
        dots: [{ y: a, color: COLOR.s1 }, { y: b, color: COLOR.s2 }],
      };
    },
  });
  const quotes = f.quotes.filter(q => Number.isFinite(q.bidIv) || Number.isFinite(q.askIv));
  tableView($('smile-table'), 'Show every quote as a table', [
    { label: 'Strike', value: q => money(q.K), num: true },
    { label: 'Type', value: q => (q.call ? 'Call' : 'Put') },
    { label: 'Bid vol', value: q => pct(q.bidIv), num: true },
    { label: 'Ask vol', value: q => pct(q.askIv), num: true },
    { label: 'Deribit mark', value: q => pct(q.markIv), num: true },
    { label: 'SVI', value: q => pct(volAt(f.svi, q.k, f.T)), num: true },
    { label: 'eSSVI', value: q => pct(volAt(f.essvi, q.k, f.T)), num: true },
    { label: 'Open interest', value: q => q.oi.toLocaleString('en-US'), num: true },
  ], quotes);

  const facts = $('smile-facts');
  facts.textContent = '';
  el('h3', '', facts, `${expLabel(f.expiry, now)}, 08:00 UTC`);
  const move = f.F * f.atm * Math.sqrt(f.T);
  dl(facts, [
    ['Time left', tenor(f.T)],
    ['Forward', money(f.F)],
    ['ATM vol', pct(f.atm)],
    ['One-sd move', `±${money(move)} (${pct(f.atm * Math.sqrt(f.T))})`],
    ['25Δ risk reversal', pts(f.rr25)],
    ['25Δ butterfly', pts(f.bf25)],
    ['Quotes fitted', `${f.pts.length} of ${f.quotes.length}`],
    ['SVI error', `${(f.sviStats.rmse * 100).toFixed(2)} pts, ${pct(f.sviStats.inside, 0)} in spread`],
    ['eSSVI error', `${(f.essviStats.rmse * 100).toFixed(2)} pts, ${pct(f.essviStats.inside, 0)} in spread`],
  ]);
  const checks = el('div', '', facts);
  const bfly = f.butterfly.bad.length === 0;
  status(checks, bfly, bfly ? 'No butterfly arbitrage in the SVI fit' : `SVI density negative on ${f.butterfly.bad.length} stretch(es)`);
  el('br', '', checks);
  if (f.calendar) {
    const cal = f.calendar.bad.length === 0;
    status(checks, cal, cal ? `No calendar arbitrage against ${f.calendar.against}` : `SVI dips below ${f.calendar.against}`);
  } else {
    el('span', 'note', checks, 'Nearest expiry: no calendar check.');
  }
  const p = el('p', 'params', facts);
  p.textContent = `SVI a=${f.svi.a.toPrecision(3)} b=${f.svi.b.toPrecision(3)} ρ=${f.svi.rho.toFixed(3)} m=${f.svi.m.toPrecision(3)} σ=${f.svi.sigma.toPrecision(3)}`
    + ` · eSSVI θ=${f.essvi.theta.toPrecision(3)} ρ=${f.essvi.rho.toFixed(3)} ψ=${f.essvi.psi.toPrecision(3)}`;
}

/** A round price band about a fiftieth of the forward: probabilities are shown per band. */
function band(F) {
  const raw = F / 50, mag = 10 ** Math.floor(Math.log10(raw)), r = raw / mag;
  return (r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10) * mag;
}

function renderDensity(s) {
  const f = slice(s), now = s.now;
  let sm = f.svi, which = 'SVI';
  const lo0 = quantile(f.svi, f.F, 0.005), hi0 = quantile(f.svi, f.F, 0.995);
  if (butterflyScan(f.svi, Math.log(lo0 / f.F), Math.log(hi0 / f.F)).bad.length) { sm = f.essvi; which = 'eSSVI'; }
  const lo = quantile(sm, f.F, 0.005), hi = quantile(sm, f.F, 0.995), bw = band(f.F), th = f.theta;
  const lognormal = K => { const z = (Math.log(K / f.F) + th / 2) / Math.sqrt(th); return Math.exp(-z * z / 2) / (Math.sqrt(2 * Math.PI * th) * K); };
  const n = 220, Ks = Array.from({ length: n }, (_, i) => lo + (hi - lo) * i / (n - 1));
  const implied = Ks.map(K => [K, density(sm, Math.log(K / f.F)) / K * bw]);
  const ln = Ks.map(K => [K, lognormal(K) * bw]);
  const ymax = Math.max(...implied.map(p => p[1]), ...ln.map(p => p[1])) * 1.08;
  $('density-title').textContent = `Implied distribution of ${state.ccy} on ${expLabel(f.expiry, now)}: chance per ${money(bw)} band`;
  const below = K => 1 - probAbove(sm, Math.log(K / f.F));
  plot($('density'), {
    label: `Risk-neutral distribution of the ${state.ccy} price at expiry`,
    height: 280,
    x: { min: lo, max: hi, fmt: axisMoney },
    y: { min: 0, max: ymax, fmt: v => `${(v * 100).toFixed(v * 100 < 1 && v > 0 ? 1 : 0)}%` },
    series: [
      { name: `Implied by option prices (${which})`, kind: 'area', color: COLOR.s1, points: implied },
      { name: 'Lognormal at the ATM vol', kind: 'line', color: COLOR.muted, points: ln, thin: true },
    ],
    rules: [{ x: f.F, label: 'Forward' }],
    snap: Ks.filter((_, i) => i % 2 === 0),
    tooltip: i => {
      const K = Ks[i * 2];
      return {
        title: `${state.ccy} at ${money(K)}`,
        rows: [
          { name: 'implied, per band', value: pct(implied[i * 2][1], 2), color: COLOR.s1 },
          { name: 'lognormal, per band', value: pct(ln[i * 2][1], 2), color: COLOR.muted },
          { name: 'chance of ending below', value: pct(below(K)), kind: 'none' },
        ],
        dots: [{ y: implied[i * 2][1], color: COLOR.s1 }, { y: ln[i * 2][1], color: COLOR.muted }],
      };
    },
  });
  tableView($('density-table'), 'Show the distribution as a table', [
    { label: 'Price', value: r => money(r[0]), num: true },
    { label: `Implied, per ${money(bw)}`, value: r => pct(r[1], 2), num: true },
    { label: 'Lognormal', value: r => pct(r[2], 2), num: true },
    { label: 'Chance below', value: r => pct(below(r[0])), num: true },
  ], Ks.filter((_, i) => i % 10 === 0).map(K => [K, density(sm, Math.log(K / f.F)) / K * bw, lognormal(K) * bw]));

  const q = p => quantile(sm, f.F, p), med = q(0.5);
  // two standard deviations either side at the at-the-money vol, where a lognormal puts 2.3% in each tail
  const down = f.F * Math.exp(-th / 2 - 2 * Math.sqrt(th)), up = f.F * Math.exp(-th / 2 + 2 * Math.sqrt(th));
  const facts = $('density-facts');
  facts.textContent = '';
  el('h3', '', facts, 'In numbers');
  dl(facts, [
    ['Median', money(med)],
    ['Median vs forward', signed(med / f.F - 1)],
    ['Middle half', `${money(q(0.25))} – ${money(q(0.75))}`],
    ['90% range', `${money(q(0.05))} – ${money(q(0.95))}`],
    [`Below ${money(down)}`, `${pct(below(down))} (lognormal 2.3%)`],
    [`Above ${money(up)}`, `${pct(1 - below(up))} (lognormal 2.3%)`],
  ]);
  el('p', 'note', facts, `The last two prices are two standard deviations either side of the forward at the at-the-money vol. ${med > f.F
    ? 'The median sits above the forward: the fat left tail drags the average down, so typical outcomes are higher than the average one.'
    : 'Here the median sits below the forward, as in a lognormal model: the long right tail lifts the average.'}`);
}

/** A round price near x: 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6 or 8 times a power of ten. */
function roundPrice(x) {
  const mag = 10 ** Math.floor(Math.log10(x));
  const m = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].reduce((b, v) => (Math.abs(v * mag - x) < Math.abs(b * mag - x) ? v : b));
  return m * mag;
}

function renderProbs(s) {
  const input = $('level');
  if (!state.level[state.ccy]) state.level[state.ccy] = roundPrice(s.spot * 1.15);
  input.value = state.level[state.ccy];
  const X = state.level[state.ccy];
  table($('prob-table'), [
    { label: 'Expiry' }, { label: 'Time left', num: true }, { label: `Above ${money(X)}`, num: true }, { label: `Below ${money(X)}`, num: true }, { label: 'Lognormal, above', num: true },
  ], s.fitted.map(f => {
    const up = probAbove(f.svi, Math.log(X / f.F));
    const z = (Math.log(X / f.F) + f.theta / 2) / Math.sqrt(f.theta);
    return [expLabel(f.expiry, s.now), tenor(f.T), pct(up), pct(1 - up), pct(normCdf(-z))];
  }));
}

function renderTerm(s) {
  const f = s.fitted, days = f.map(x => x.T * 365);
  const xr = { min: days[0] * 0.8, max: days[days.length - 1] * 1.25, log: true, fmt: ticksDays };
  const [alo, ahi] = paddedRange(f.map(x => x.atm), 0.1);
  plot($('atm'), {
    label: 'At-the-money implied volatility by time to expiry',
    height: 267, // the skew chart beside it spends 27px on its legend
    x: xr,
    y: { min: Math.max(0, alo), max: ahi, fmt: v => `${Math.round(v * 100)}%` },
    series: [{ name: 'ATM vol', kind: 'line', color: COLOR.s1, points: f.map((x, i) => [days[i], x.atm]), ends: true }],
    snap: days,
    tooltip: i => ({
      title: `${expLabel(f[i].expiry, s.now)}, ${tenor(f[i].T)} away`,
      rows: [
        { name: 'ATM vol', value: pct(f[i].atm), color: COLOR.s1 },
        { name: 'one-sd move', value: `±${pct(f[i].atm * Math.sqrt(f[i].T))}`, kind: 'none' },
      ],
      dots: [{ y: f[i].atm, color: COLOR.s1 }],
    }),
  });
  tableView($('atm-table'), 'Show as a table', [
    { label: 'Expiry', value: x => expLabel(x.expiry, s.now) },
    { label: 'Days', value: x => (x.T * 365).toFixed(1), num: true },
    { label: 'Forward', value: x => money(x.F), num: true },
    { label: 'ATM vol', value: x => pct(x.atm), num: true },
  ], f);
  const [slo, shi] = paddedRange([0, ...f.map(x => x.rr25), ...f.map(x => x.bf25)], 0.1);
  plot($('skew'), {
    label: '25-delta risk reversal and butterfly by time to expiry',
    height: 240,
    x: xr,
    y: { min: slo, max: shi, fmt: v => `${Math.round(v * 100)}` },
    marginLeft: 40,
    series: [
      { name: 'Risk reversal (call − put)', kind: 'line', color: COLOR.s1, points: f.map((x, i) => [days[i], x.rr25]), ends: true },
      { name: 'Butterfly (wings − ATM)', kind: 'line', color: COLOR.s2, points: f.map((x, i) => [days[i], x.bf25]), ends: true },
    ],
    snap: days,
    tooltip: i => ({
      title: `${expLabel(f[i].expiry, s.now)}, ${tenor(f[i].T)} away`,
      rows: [
        { name: 'risk reversal', value: pts(f[i].rr25), color: COLOR.s1 },
        { name: 'butterfly', value: pts(f[i].bf25), color: COLOR.s2 },
      ],
      dots: [{ y: f[i].rr25, color: COLOR.s1 }, { y: f[i].bf25, color: COLOR.s2 }],
    }),
  });
  tableView($('skew-table'), 'Show as a table', [
    { label: 'Expiry', value: x => expLabel(x.expiry, s.now) },
    { label: '25Δ risk reversal', value: x => pts(x.rr25), num: true },
    { label: '25Δ butterfly', value: x => pts(x.bf25), num: true },
  ], f);
}

function renderGrid(s) {
  const cols = [['10Δ put', 0.9], ['25Δ put', 0.75], ['ATM', null], ['25Δ call', 0.25], ['10Δ call', 0.1]];
  const rows = s.fitted.map(f => cols.map(([, d]) => (d === null ? f.atm : volAt(f.svi, strikeForDelta(f.svi, d, f.svi.w(0)), f.T))));
  const flat = rows.flat(), lo = Math.min(...flat), hi = Math.max(...flat);
  const node = $('grid');
  node.textContent = '';
  const tr = el('tr', '', el('thead', '', node));
  el('th', '', tr, 'Expiry');
  for (const [name] of cols) el('th', 'num', tr, name);
  el('th', 'num', tr, 'One-sd move');
  const body = el('tbody', '', node);
  s.fitted.forEach((f, i) => {
    const row = el('tr', '', body);
    el('td', '', row, `${expLabel(f.expiry, s.now)} (${tenor(f.T)})`);
    rows[i].forEach(v => {
      const td = el('td', 'num', row, pct(v));
      const t = (v - lo) / (hi - lo || 1);
      td.style.background = `color-mix(in srgb, var(--s1) ${Math.round(6 + 40 * t)}%, transparent)`;
    });
    el('td', 'num', row, `±${pct(f.atm * Math.sqrt(f.T))}`);
  });
}

function renderArb(s) {
  const mark = (ok, okText, badText) => { const span = document.createElement('span'); status(span, ok, ok ? okText : badText); return span; };
  table($('arb'), [
    { label: 'Expiry' }, { label: 'Quotes fitted', num: true }, { label: 'Mid-price breaks', num: true },
    { label: 'Tradeable' }, { label: 'After fees' }, { label: 'SVI butterflies' }, { label: 'SVI calendar' },
  ], s.slices.map(x => {
    const tick = 0.0001 * x.F;
    const mids = x.quoteArb.mid, worst = mids.reduce((m, v) => Math.max(m, v.edge), 0);
    return [
      `${expLabel(x.expiry, s.now)} (${tenor(x.T)})`,
      x.svi ? `${x.pts.length} / ${x.quotes.length}` : `– / ${x.quotes.length}`,
      mids.length ? `${mids.length}, largest ${(worst / tick).toFixed(1)} ticks` : '0',
      mark(x.quoteArb.tradeable.length === 0, 'None', `${x.quoteArb.tradeable.length} found`),
      mark(x.quoteArb.afterFees.length === 0, 'None', `${x.quoteArb.afterFees.length} found`),
      x.butterfly ? mark(x.butterfly.bad.length === 0, 'None', `min g ${x.butterfly.minG.toFixed(3)}`) : '–',
      x.calendar ? mark(x.calendar.bad.length === 0, 'None', `dips ${(x.calendar.worst * 1e4).toFixed(1)} bp of variance`) : '–',
    ];
  }));
  const sum = s.summary, n = s.fitted.length;
  const yes = text => { const span = document.createElement('span'); status(span, true, text); return span; };
  const sviClean = sum.butterflies === 0 && sum.calendars === 0;
  table($('models'), [
    { label: 'Model' }, { label: 'Free parameters', num: true }, { label: 'Vol error', num: true }, { label: 'Inside bid–ask', num: true }, { label: 'Static arbitrage' },
  ], [
    ['SVI, fitted per expiry', `${5 * n}`, `${(sum.sviRmse * 100).toFixed(2)} pts`, pct(sum.sviInside, 0),
      (() => { const span = document.createElement('span'); status(span, sviClean, sviClean ? 'None found on quoted strikes' : 'Found, see above'); return span; })()],
    ['eSSVI (extended SSVI)', `${2 * n} + ATM curve`, `${(sum.essviRmse * 100).toFixed(2)} pts`, pct(sum.essviInside, 0), yes('Ruled out everywhere')],
    ['SSVI (power law)', '3 + ATM curve', `${(sum.ssviRmse * 100).toFixed(2)} pts`, pct(sum.ssviInside, 0), yes('Ruled out everywhere')],
  ]);
}

function dateTicks(min, max, width) {
  const months = (max - min) / (30.44 * 86400e3), room = Math.max(2, Math.floor(width / 90));
  const step = [1, 2, 3, 6, 12].find(m => months / m <= room) || 12;
  const out = [], d = new Date(min);
  let y = d.getUTCFullYear(), mo = d.getUTCMonth() + 1;
  if (mo > 11) { mo = 0; y++; }
  while (Date.UTC(y, mo) <= max) {
    if (mo % step === 0) out.push(Date.UTC(y, mo));
    mo++;
    if (mo > 11) { mo = 0; y++; }
  }
  return out;
}
const dateFmt = v => { const d = new Date(v); return d.getUTCMonth() === 0 ? String(d.getUTCFullYear()) : MONTHS[d.getUTCMonth()]; };

function renderHistory() {
  const h = state.history?.[state.ccy];
  const rangeBox = $('ranges');
  rangeBox.textContent = '';
  for (const [name, days] of RANGES) {
    const b = el('button', '', rangeBox, name);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(days === state.range));
    b.addEventListener('click', () => { state.range = days; renderHistory(); });
  }
  if (!h?.dvol.length) return;
  const all = premium(h.dvol, h.perp);
  const lastMs = Date.parse(all[all.length - 1].date), cut = lastMs - state.range * 86400e3;
  const rows = all.filter(r => Date.parse(r.date) >= cut), ms = rows.map(r => Date.parse(r.date));
  const st = premiumStats(rows), box = $('vrp-stats');
  box.textContent = '';
  if (st) {
    const tile = (label, value, sub) => { const t = el('div', 'tile', box); el('div', 'label', t, label); el('div', 'value', t, value); el('div', 'sub', t, sub); };
    tile('Average premium', pts(st.mean), `DVOL minus the next 30 days' realised vol, ${st.days} days`);
    tile('Implied above realised', pct(st.above, 0), 'Share of days option buyers overpaid');
    const last = rows[rows.length - 1];
    tile('Today', `${pct(last.implied)} vs ${pct(last.trailing)}`, 'DVOL against the last 30 days realised');
  }
  const x = { min: ms[0], max: ms[ms.length - 1], fmt: dateFmt, ticks: w => dateTicks(ms[0], ms[ms.length - 1], w - 64) };
  const vals = rows.flatMap(r => [r.implied, r.next]).filter(Number.isFinite);
  const tip = i => {
    const r = rows[i];
    return {
      title: dayLabel(ms[i], true),
      rows: [
        { name: 'DVOL', value: pct(r.implied), color: COLOR.s1 },
        { name: 'realised, next 30 days', value: r.next === null ? 'not yet' : pct(r.next), color: COLOR.s2 },
        { name: 'premium', value: r.gap === null ? '–' : pts(r.gap), kind: 'none' },
      ],
      dots: [{ y: r.implied, color: COLOR.s1 }, { y: r.next ?? NaN, color: COLOR.s2 }],
    };
  };
  plot($('vrp'), {
    label: `${state.ccy} DVOL against the volatility realised over the following 30 days`,
    height: 260,
    x,
    y: { min: 0, max: Math.max(...vals) * 1.08, fmt: v => `${Math.round(v * 100)}%` },
    series: [
      { name: 'DVOL, 30-day implied', kind: 'line', color: COLOR.s1, points: rows.map((r, i) => [ms[i], r.implied]) },
      { name: 'Realised over the next 30 days', kind: 'line', color: COLOR.s2, points: rows.map((r, i) => [ms[i], r.next]) },
    ],
    snap: ms,
    tooltip: tip,
  });
  tableView($('vrp-table'), 'Show as a table', [
    { label: 'Date', value: r => r.date },
    { label: 'DVOL', value: r => pct(r.implied), num: true },
    { label: 'Realised, last 30 days', value: r => pct(r.trailing), num: true },
    { label: 'Realised, next 30 days', value: r => pct(r.next), num: true },
    { label: 'Premium', value: r => (r.gap === null ? '–' : pts(r.gap)), num: true },
  ], [...rows].reverse());
  const gaps = rows.map(r => r.gap).filter(Number.isFinite);
  const [glo, ghi] = paddedRange([0, ...gaps], 0.08);
  plot($('gap'), {
    label: 'Variance risk premium: DVOL minus realised volatility over the next 30 days',
    height: 200,
    x,
    y: { min: glo, max: ghi, fmt: v => `${Math.round(v * 100)}` },
    marginLeft: 40,
    series: [{ name: 'Premium', kind: 'area', base: 0, color: COLOR.s1, below: COLOR.neg, points: rows.map((r, i) => [ms[i], r.gap]) }],
    snap: ms,
    tooltip: i => ({
      title: dayLabel(ms[i], true),
      rows: [{ name: rows[i].gap === null ? 'the next 30 days have not happened yet' : rows[i].gap >= 0 ? 'implied above realised' : 'realised above implied',
        value: rows[i].gap === null ? '–' : pts(rows[i].gap), color: rows[i].gap >= 0 ? COLOR.s1 : COLOR.neg }],
      dots: [{ y: rows[i].gap ?? NaN, color: rows[i].gap >= 0 ? COLOR.s1 : COLOR.neg }],
    }),
  });
  table($('nightly'), [
    { label: 'Date' }, { label: 'Index', num: true }, { label: '7-day ATM', num: true }, { label: '30-day ATM', num: true }, { label: '90-day ATM', num: true },
    { label: '25Δ RR', num: true }, { label: '25Δ BF', num: true }, { label: 'SVI error', num: true }, { label: 'eSSVI error', num: true }, { label: 'Tradeable arbitrage', num: true },
  ], [...h.days].reverse().map(d => [d.date, money(d.spot), pct(d.atm7), pct(d.atm30), pct(d.atm90), pts(d.rr25), pts(d.bf25),
    `${(d.sviRmse * 100).toFixed(2)} pts`, `${(d.essviRmse * 100).toFixed(2)} pts`, String(d.tradeable)]));
}

function render() {
  const s = surface();
  if (!s.fitted.some(f => f.code === state.code)) state.code = defaultExpiry(s);
  for (const b of document.querySelectorAll('[data-ccy]')) b.setAttribute('aria-pressed', String(b.dataset.ccy === state.ccy));
  renderStatus();
  renderKpis(s);
  renderChips(s);
  renderSmile(s);
  renderDensity(s);
  renderProbs(s);
  renderTerm(s);
  renderGrid(s);
  renderArb(s);
  renderHistory();
  $('main').classList.remove('loading');
}

// ---------- wiring ----------
function setTheme(theme) {
  if (theme) document.documentElement.dataset.theme = theme;
  const dark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  $('theme').textContent = dark ? 'Light' : 'Dark';
}
try { setTheme(localStorage.getItem('theme')); } catch { setTheme(null); }
$('theme').addEventListener('click', () => {
  const next = $('theme').textContent === 'Dark' ? 'dark' : 'light';
  setTheme(next);
  try { localStorage.setItem('theme', next); } catch { /* private mode: the choice lasts this visit */ }
});
for (const b of document.querySelectorAll('[data-ccy]')) {
  b.addEventListener('click', () => {
    if (state.ccy === b.dataset.ccy || !state.chains) return;
    state.ccy = b.dataset.ccy;
    state.code = null;
    render();
  });
}
$('refresh').addEventListener('click', goLive);
$('level').addEventListener('input', e => {
  const v = Number(e.target.value);
  if (v > 0 && state.chains) { state.level[state.ccy] = v; renderProbs(surface()); }
});

async function boot() {
  try {
    const [latest, history] = await Promise.all([getJSON('data/latest.json'), getJSON('data/history.json')]);
    state.history = history;
    state.chains = latest.chains;
    state.meta = { live: false, at: Date.parse(latest.fetched) };
    render();
  } catch (e) {
    $('status').textContent = `Could not load the snapshot (${e.message}). Trying Deribit directly…`;
  }
  await goLive();
}
boot();
