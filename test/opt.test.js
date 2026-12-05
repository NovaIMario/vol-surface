import test from 'node:test';
import assert from 'node:assert/strict';
import { solve, smallQP, nelderMead, bisect, isotonic } from '../js/opt.js';
import { rng } from '../js/rng.js';

test('linear solver solves well-posed systems and refuses singular ones', () => {
  const r = rng(1);
  for (let t = 0; t < 20; t++) {
    const n = 2 + (t % 5);
    const A = Array.from({ length: n }, () => Array.from({ length: n }, () => r() * 2 - 1));
    const x = Array.from({ length: n }, () => r() * 10 - 5);
    const b = A.map(row => row.reduce((s, v, j) => s + v * x[j], 0));
    solve(A, b).forEach((v, i) => assert.ok(Math.abs(v - x[i]) < 1e-8));
  }
  assert.equal(solve([[1, 2], [2, 4]], [1, 2]), null);
});

test('small QP finds the projection onto a polytope', () => {
  // min |x - (3, 1)|^2 subject to x + y <= 2, x >= 0, y >= 0  ->  (2, 0)
  const x = smallQP([[1, 0], [0, 1]], [3, 1], [[1, 1], [-1, 0], [0, -1]], [2, 0, 0]);
  assert.ok(Math.abs(x[0] - 2) < 1e-12 && Math.abs(x[1]) < 1e-12, String(x));
  // unconstrained optimum already feasible
  const y = smallQP([[2, 0], [0, 2]], [1, 1], [[1, 1]], [5]);
  assert.ok(Math.abs(y[0] - 0.5) < 1e-12 && Math.abs(y[1] - 0.5) < 1e-12);
});

test('small QP beats every feasible point on random convex problems', () => {
  const r = rng(7);
  for (let t = 0; t < 40; t++) {
    const L = Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => r() * 2 - 1));
    const H = L.map((_, i) => L.map((__, j) => L.reduce((s, row) => s + row[i] * row[j], 0) + (i === j ? 0.05 : 0)));
    const f = [r() * 6 - 3, r() * 6 - 3, r() * 6 - 3];
    const G = Array.from({ length: 5 }, () => [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]);
    const h = G.map(() => r() + 0.2); // the origin is always feasible
    const x = smallQP(H, f, G, h);
    assert.ok(x, 'no solution');
    const obj = p => p.reduce((s, pi, i) => s + pi * H[i].reduce((u, v, j) => u + v * p[j], 0) - 2 * f[i] * pi, 0);
    const feasible = p => G.every((row, g) => row.reduce((s, v, j) => s + v * p[j], 0) <= h[g]);
    assert.ok(G.every((row, g) => row.reduce((s, v, j) => s + v * x[j], 0) <= h[g] + 1e-9));
    const best = obj(x);
    for (let s = 0; s < 400; s++) {
      const p = x.map(v => v + (r() * 2 - 1) * (s < 200 ? 0.01 : 1));
      if (feasible(p)) assert.ok(obj(p) >= best - 1e-9, `found better point in trial ${t}`);
    }
  }
});

test('Nelder-Mead finds the minimum of the Rosenbrock valley', () => {
  const rosen = ([x, y]) => (1 - x) ** 2 + 100 * (y - x * x) ** 2;
  const { x } = nelderMead(rosen, [-1.2, 1], [0.5, 0.5], { maxIter: 4000, tol: 1e-16 });
  assert.ok(Math.abs(x[0] - 1) < 1e-4 && Math.abs(x[1] - 1) < 1e-4, String(x));
});

test('bisection finds roots of monotone functions', () => {
  assert.ok(Math.abs(bisect(x => x ** 3 - 2, 0, 2) - Math.cbrt(2)) < 1e-14);
  assert.ok(Math.abs(bisect(x => 1 - x, 0, 3) - 1) < 1e-14);
});

test('isotonic regression pools adjacent violators', () => {
  assert.deepEqual(isotonic([1, 3, 2, 4]), [1, 2.5, 2.5, 4]);
  assert.deepEqual(isotonic([1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(isotonic([3, 2, 1]), [2, 2, 2]);
  assert.deepEqual(isotonic([1, 4, 1], [1, 1, 2]), [1, 2, 2]);
  const r = rng(3), ys = Array.from({ length: 50 }, () => r());
  const out = isotonic(ys);
  for (let i = 1; i < out.length; i++) assert.ok(out[i] >= out[i - 1]);
  assert.ok(Math.abs(out.reduce((a, b) => a + b) - ys.reduce((a, b) => a + b)) < 1e-9); // pooling keeps the mean
});
