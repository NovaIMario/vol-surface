// Small numerical tools: a dense linear solver, an exact solver for tiny constrained least-squares
// problems, Nelder-Mead, bisection and isotonic regression. No dependencies.

/** Solve A x = b by Gaussian elimination with partial pivoting. Returns null if A is singular. */
export function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

function* subsets(n, maxSize, start = 0, cur = []) {
  yield cur;
  if (cur.length === maxSize) return;
  for (let i = start; i < n; i++) yield* subsets(n, maxSize, i + 1, [...cur, i]);
}

/**
 * Minimise x'Hx - 2f'x subject to G x <= h, for a handful of variables and constraints, with H
 * positive semi-definite. The optimum solves the equality-constrained problem for some set of
 * active constraints, so the solver tries the sets from smallest to largest and returns the first
 * point that satisfies the KKT conditions: feasible, with non-negative multipliers. For a convex
 * problem that point is the global optimum. Exact, and cheap at this size.
 */
export function smallQP(H, f, G, h, tol = 1e-10) {
  const n = f.length, scale = 1 + Math.max(...f.map(Math.abs));
  let best = null, bestVal = Infinity;
  for (const S of subsets(G.length, n)) {
    const m = S.length, N = n + m;
    const K = Array.from({ length: N }, () => new Array(N).fill(0)), rhs = new Array(N).fill(0);
    for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) K[i][j] = H[i][j]; rhs[i] = f[i]; }
    S.forEach((g, r) => { for (let j = 0; j < n; j++) { K[n + r][j] = G[g][j]; K[j][n + r] = G[g][j]; } rhs[n + r] = h[g]; });
    const sol = solve(K, rhs);
    if (!sol) continue;
    const x = sol.slice(0, n);
    if (G.some((row, g) => row.reduce((s, v, j) => s + v * x[j], 0) > h[g] + tol * (1 + Math.abs(h[g])))) continue;
    // H x + G_S' lambda = f: a minimum needs every active constraint to push back, lambda >= 0
    if (sol.slice(n).every(l => l >= -tol * scale)) return x;
    let val = 0;
    for (let i = 0; i < n; i++) { val -= 2 * f[i] * x[i]; for (let j = 0; j < n; j++) val += x[i] * H[i][j] * x[j]; }
    if (val < bestVal) { bestVal = val; best = x; }
  }
  return best; // only reached when degenerate constraints hide the KKT point
}

/** Nelder-Mead minimisation of f from x0, with initial step sizes `step`. */
export function nelderMead(f, x0, step, { maxIter = 400, tol = 1e-12 } = {}) {
  const n = x0.length;
  let pts = [x0.slice()];
  for (let i = 0; i < n; i++) { const p = x0.slice(); p[i] += step[i]; pts.push(p); }
  let vals = pts.map(f);
  for (let it = 0; it < maxIter; it++) {
    const order = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
    pts = order.map(i => pts[i]); vals = order.map(i => vals[i]);
    if (Math.abs(vals[n] - vals[0]) <= tol * (Math.abs(vals[0]) + 1e-300)) break;
    const c = new Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
    const at = t => c.map((cj, j) => cj + t * (pts[n][j] - cj));
    const r = at(-1), fr = f(r);
    if (fr < vals[0]) {
      const e = at(-2), fe = f(e);
      if (fe < fr) { pts[n] = e; vals[n] = fe; } else { pts[n] = r; vals[n] = fr; }
    } else if (fr < vals[n - 1]) { pts[n] = r; vals[n] = fr; }
    else {
      const k = fr < vals[n] ? at(-0.5) : at(0.5), fk = f(k);
      if (fk < Math.min(fr, vals[n])) { pts[n] = k; vals[n] = fk; }
      else {
        for (let i = 1; i <= n; i++) { pts[i] = pts[i].map((v, j) => pts[0][j] + 0.5 * (v - pts[0][j])); vals[i] = f(pts[i]); }
      }
    }
  }
  const i = vals.indexOf(Math.min(...vals));
  return { x: pts[i], f: vals[i] };
}

/** Root of a monotone function on [lo, hi] by bisection. */
export function bisect(f, lo, hi, iters = 200) {
  let flo = f(lo);
  for (let i = 0; i < iters; i++) {
    const mid = (lo + hi) / 2, fm = f(mid);
    if (fm === 0) return mid;
    if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Closest non-decreasing sequence to ys in weighted least squares (pool-adjacent-violators). */
export function isotonic(ys, ws = ys.map(() => 1)) {
  const blocks = [];
  ys.forEach((y, i) => {
    blocks.push({ v: y, w: ws[i], n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].v > blocks[blocks.length - 1].v) {
      const b = blocks.pop(), a = blocks.pop(), w = a.w + b.w;
      blocks.push({ v: (a.v * a.w + b.v * b.w) / w, w, n: a.n + b.n });
    }
  });
  return blocks.flatMap(b => new Array(b.n).fill(b.v));
}
