// Small SVG charts for this page: linear or log axes, lines, washed areas (optionally split
// above and below a baseline), dots, vertical ranges, reference rules, and a crosshair that
// snaps to data positions with one tooltip listing every series. Keyboard: focus the chart and
// use the arrow keys. Charts redraw themselves when their box changes width.

const NS = 'http://www.w3.org/2000/svg';
let clipId = 0;

function svgEl(tag, attrs, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}
function htmlEl(tag, cls, parent, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  if (parent) parent.appendChild(n);
  return n;
}

/**
 * Round tick values: steps of 1, 2, 2.5 or 5 times a power of ten, about `count` of them. If the
 * range sits awkwardly between round numbers, the step shrinks until at least three ticks fit.
 */
export function niceTicks(lo, hi, count = 5) {
  if (!(hi > lo)) return [lo];
  const MULTS = [1, 2, 2.5, 5, 10];
  const raw = (hi - lo) / count;
  let mag = 10 ** Math.floor(Math.log10(raw)), m = MULTS.findIndex(x => x * mag >= raw * (1 - 1e-9));
  const make = step => {
    const out = [];
    for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) out.push(Number((i * step).toPrecision(12)));
    return out;
  };
  let ticks = make(MULTS[m] * mag);
  while (ticks.length < 3) {
    if (--m < 0) { m = MULTS.length - 2; mag /= 10; }
    ticks = make(MULTS[m] * mag);
  }
  return ticks;
}

/** Ticks for a log axis: the densest set of round values (1, 2, 5 ... per decade) that fits. */
export function logTicks(lo, hi, max = 7) {
  const sets = [[1], [1, 3], [1, 2, 5], [1, 2, 3, 5, 7], [1, 1.5, 2, 3, 4, 5, 6, 8]];
  let best = [];
  for (const mants of sets) {
    const out = [];
    for (let e = Math.floor(Math.log10(lo)) - 1; e <= Math.ceil(Math.log10(hi)); e++) {
      for (const m of mants) { const v = Number((m * 10 ** e).toPrecision(12)); if (v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9)) out.push(v); }
    }
    if (out.length > max) break;
    best = out;
  }
  return best;
}

function scale([d0, d1], [r0, r1], log) {
  const f0 = log ? Math.log(d0) : d0, f1 = log ? Math.log(d1) : d1;
  const s = v => r0 + ((log ? Math.log(v) : v) - f0) / (f1 - f0) * (r1 - r0);
  s.invert = p => { const t = f0 + (p - r0) / (r1 - r0) * (f1 - f0); return log ? Math.exp(t) : t; };
  return s;
}

function pathOf(points, xs, ys) {
  let d = '', pen = false;
  for (const [x, y] of points) {
    if (y === null || !Number.isFinite(y)) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${xs(x).toFixed(1)},${ys(y).toFixed(1)}`;
    pen = true;
  }
  return d;
}

// (guarded so the tick helpers can be imported and tested outside a browser)
const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
  for (const e of entries) {
    const box = e.target;
    if (box._spec && Math.abs(box.clientWidth - box._width) > 2) plot(box, box._spec);
  }
});

/**
 * Draw `spec` into `box` (replacing what was there). spec = {
 *   label, height, x: {min, max, log, fmt, ticks}, y: {min, max, fmt},
 *   series: [{name, kind: 'line'|'area'|'dots'|'range', color, points, below?, base?, legend?}],
 *   rules: [{x, label}], snap: [x...], tooltip: i => ({title, rows: [{name, value, color, kind}], dots: [{y, color}]})
 * }
 */
export function plot(box, spec) {
  box._spec = spec;
  box._width = box.clientWidth;
  resized?.observe(box);
  box.textContent = '';
  box.classList.add('chart');
  const shown = spec.series.filter(s => s.legend !== false);
  if (shown.length > 1) {
    const legend = htmlEl('div', 'legend', box);
    for (const s of shown) {
      const item = htmlEl('span', 'legend-item', legend);
      htmlEl('span', `key key-${s.kind}`, item).style.setProperty('--c', s.color);
      htmlEl('span', '', item, s.name);
    }
  }
  const W = Math.max(260, box.clientWidth), H = spec.height || 280;
  // a labelled rule puts its label in the top margin, clear of the gridlines
  const m = { l: spec.marginLeft ?? 48, r: 16, t: (spec.rules || []).some(r => r.label) ? 28 : 14, b: 30 };
  const wrap = htmlEl('div', 'plot', box);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': spec.label || '' }, wrap);
  const xs = scale([spec.x.min, spec.x.max], [m.l, W - m.r], spec.x.log);
  const ys = scale([spec.y.min, spec.y.max], [H - m.b, m.t], false);

  const yTicks = niceTicks(spec.y.min, spec.y.max, Math.max(3, Math.round((H - m.t - m.b) / 48)));
  for (const v of yTicks) {
    const y = ys(v);
    svgEl('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, class: v === 0 && spec.y.min < 0 ? 'axis' : 'grid' }, svg);
    svgEl('text', { x: m.l - 8, y: y + 4, class: 'tick', 'text-anchor': 'end' }, svg).textContent = spec.y.fmt(v);
  }
  const xTicks = spec.x.ticks ? spec.x.ticks(W) : spec.x.log ? logTicks(spec.x.min, spec.x.max, Math.max(3, Math.floor((W - m.l - m.r) / 70)))
    : niceTicks(spec.x.min, spec.x.max, Math.max(2, Math.round((W - m.l - m.r) / 95)));
  svgEl('line', { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, class: 'axis' }, svg);
  for (const v of xTicks) {
    const x = xs(v);
    if (x < m.l - 1 || x > W - m.r + 1) continue;
    svgEl('line', { x1: x, x2: x, y1: H - m.b, y2: H - m.b + 4, class: 'axis' }, svg);
    svgEl('text', { x, y: H - m.b + 18, class: 'tick', 'text-anchor': 'middle' }, svg).textContent = spec.x.fmt(v);
  }

  const id = 'clip' + (++clipId);
  const defs = svgEl('defs', {}, svg);
  svgEl('rect', { x: m.l, y: m.t - 6, width: W - m.l - m.r, height: H - m.t - m.b + 6 }, svgEl('clipPath', { id }, defs));
  const g = svgEl('g', { 'clip-path': `url(#${id})` }, svg);

  for (const r of spec.rules || []) {
    const x = xs(r.x);
    if (!(x >= m.l && x <= W - m.r)) continue;
    // drawn before the series group so the data sits on top of it
    svg.insertBefore(svgEl('line', { x1: x, x2: x, y1: r.label ? m.t - 20 : m.t, y2: H - m.b, class: 'rule' }), g);
    if (r.label) svgEl('text', { x: x + 5, y: m.t - 10, class: 'rule-label' }, svg).textContent = r.label;
  }
  for (const s of spec.series) {
    if (s.kind === 'range') {
      for (const [x, y1, y2] of s.points) {
        if (!Number.isFinite(y1) || !Number.isFinite(y2)) continue;
        svgEl('line', { x1: xs(x), x2: xs(x), y1: ys(y1), y2: ys(y2), class: 'range', style: `stroke:${s.color}` }, g);
      }
    } else if (s.kind === 'dots') {
      for (const [x, y] of s.points) if (Number.isFinite(y)) svgEl('circle', { cx: xs(x), cy: ys(y), r: 4, class: 'dot', style: `fill:${s.color}` }, g);
    } else {
      const line = pathOf(s.points, xs, ys);
      if (s.kind === 'area') {
        const base = ys(s.base ?? Math.max(spec.y.min, 0)), pts = s.points.filter(p => Number.isFinite(p[1]));
        if (pts.length) {
          const area = `${pathOf(pts, xs, ys)}L${xs(pts[pts.length - 1][0]).toFixed(1)},${base}L${xs(pts[0][0]).toFixed(1)},${base}Z`;
          if (s.below) {
            // one wash above the baseline in this colour, another below it in s.below
            const up = 'clip' + (++clipId), dn = 'clip' + (++clipId);
            svgEl('rect', { x: 0, y: 0, width: W, height: base }, svgEl('clipPath', { id: up }, defs));
            svgEl('rect', { x: 0, y: base, width: W, height: H }, svgEl('clipPath', { id: dn }, defs));
            svgEl('path', { d: area, class: 'wash', style: `fill:${s.color}`, 'clip-path': `url(#${up})` }, g);
            svgEl('path', { d: area, class: 'wash', style: `fill:${s.below}`, 'clip-path': `url(#${dn})` }, g);
            svgEl('path', { d: line, class: 'line', style: `stroke:${s.color}`, 'clip-path': `url(#${up})` }, g);
            svgEl('path', { d: line, class: 'line', style: `stroke:${s.below}`, 'clip-path': `url(#${dn})` }, g);
            continue;
          }
          svgEl('path', { d: area, class: 'wash', style: `fill:${s.color}` }, g);
        }
      }
      svgEl('path', { d: line, class: s.thin ? 'line thin' : 'line', style: `stroke:${s.color}` }, g);
      if (s.ends) for (const p of s.points) if (Number.isFinite(p[1])) svgEl('circle', { cx: xs(p[0]), cy: ys(p[1]), r: 4, class: 'dot', style: `fill:${s.color}` }, g);
    }
  }

  // crosshair, hover dots and the tooltip
  const snap = spec.snap || [];
  if (!snap.length || !spec.tooltip) return;
  const cross = svgEl('line', { y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden' }, svg);
  const marks = svgEl('g', {}, svg);
  const tip = htmlEl('div', 'tip', wrap);
  tip.hidden = true;
  let at = snap.length - 1;
  const show = i => {
    at = Math.max(0, Math.min(snap.length - 1, i));
    const x = xs(snap[at]), info = spec.tooltip(at);
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    marks.textContent = '';
    for (const d of info.dots || []) if (Number.isFinite(d.y)) svgEl('circle', { cx: x, cy: ys(d.y), r: 4, class: 'dot', style: `fill:${d.color}` }, marks);
    tip.textContent = '';
    htmlEl('div', 'tip-title', tip, info.title);
    for (const r of info.rows) {
      const row = htmlEl('div', 'tip-row', tip);
      const key = htmlEl('span', `key key-${r.kind || 'line'}`, row);
      if (r.color) key.style.setProperty('--c', r.color); else key.classList.add('key-none');
      htmlEl('strong', '', row, r.value);
      htmlEl('span', '', row, r.name);
    }
    tip.hidden = false;
    const w = tip.offsetWidth, left = x + 14 + w > W ? x - 14 - w : x + 14;
    tip.style.left = Math.max(0, left) + 'px';
    tip.style.top = m.t + 'px';
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); marks.textContent = ''; tip.hidden = true; };
  const nearest = px => {
    let best = 0;
    for (let i = 1; i < snap.length; i++) if (Math.abs(xs(snap[i]) - px) < Math.abs(xs(snap[best]) - px)) best = i;
    return best;
  };
  const hit = svgEl('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, class: 'hit' }, svg);
  hit.addEventListener('pointermove', e => {
    const r = svg.getBoundingClientRect();
    show(nearest((e.clientX - r.left) * W / r.width));
  });
  hit.addEventListener('pointerleave', hide);
  wrap.tabIndex = 0;
  wrap.setAttribute('aria-label', (spec.label || 'Chart') + '. Use the arrow keys to read values.');
  wrap.addEventListener('focus', () => show(at));
  wrap.addEventListener('blur', hide);
  wrap.addEventListener('keydown', e => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -snap.length, End: snap.length }[e.key];
    if (step) { e.preventDefault(); show(at + step); }
  });
}

/** Fill a <details> element with a table: columns [{label, value: row => string, num}], rows. */
export function tableView(details, summary, columns, rows) {
  details.textContent = '';
  details.className = 'table-view';
  htmlEl('summary', '', details, summary);
  const scroller = htmlEl('div', 'scroll', details);
  const table = htmlEl('table', '', scroller);
  const head = htmlEl('tr', '', htmlEl('thead', '', table));
  for (const c of columns) htmlEl('th', c.num ? 'num' : '', head, c.label);
  const body = htmlEl('tbody', '', table);
  for (const r of rows) {
    const tr = htmlEl('tr', '', body);
    for (const c of columns) htmlEl('td', c.num ? 'num' : '', tr, c.value(r));
  }
}
