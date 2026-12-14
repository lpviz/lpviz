// Maps that take a point x into a polyhedron P = {y : Ay <= b}: the exact Euclidean projection and
// the iterative and closed-form maps the hard-constrained learning literature uses in its place
// (see each method's comment for its source). Every one returns the iterates it visited, starting
// at x and ending at its output, with a log whose "Dist" column is ||y - x||, "Infeas" the largest
// violation (the rows are normalized, so it is a distance to the violated half-plane) and the last
// column the method's own measure.

import { chebyshevCenter } from "@lpviz/math/lp";
import { trySolveDenseSystem } from "@lpviz/math/lapack";
import type { Constraint, Vec } from "@lpviz/math/types";
import { MAX_ITERATIONS } from "./limits";
import { mulberry32 } from "@lpviz/math/random";
import { NumericTrace, type SolverResult } from "./result";

// Index order is the share link's wire identity: only ever append.
export const PROJECTION_METHODS = [
  "euclidean",
  "alternating",
  "kaczmarz",
  "dykstra",
  "admm",
  "frankWolfe",
  "barrier",
  "dc3",
  "radial",
  "bisection",
  "gauge",
  "vertexSoftmax",
  "haugazeau",
  "hildreth",
  "dualAscent",
  "kktNewton",
  "awayFrankWolfe",
  "wolfeMinNorm",
  "cimmino",
  "randomKaczmarz",
  "skm",
  "safetyLayer",
  "penalty",
  "pdhg",
  "fistaDual",
  "goldfarbIdnani",
  "douglasRachford",
  "augLagrangian",
] as const;
export type ProjectionMethod = (typeof PROJECTION_METHODS)[number];

/** How the ray and gauge methods pick their interior point. Appended only: a link carries the index. */
export const INTERIOR_POINTS = ["chebyshev", "analytic", "centroid", "dragged"] as const;
export type InteriorPointKind = (typeof INTERIOR_POINTS)[number];

/** The methods that shoot from an interior point. */
export const USES_INTERIOR: ReadonlySet<ProjectionMethod> = new Set(["radial", "bisection", "gauge"]);

/** The methods that need a bounded region (a vertex list, or a finite gauge everywhere). */
export const NEEDS_BOUNDED: ReadonlySet<ProjectionMethod> = new Set(["frankWolfe", "awayFrankWolfe", "wolfeMinNorm", "gauge", "vertexSoftmax"]);

export interface ProjectionOptions {
  method: ProjectionMethod;
  /** the input point x */
  point: Vec;
  /** the region's vertices (a bounded region's; empty otherwise) */
  vertices: Vec[];
  maxit: number;
  /** relaxation lambda of the projection sweeps; DC3's step size */
  relax: number;
  /** the barrier's final mu; the vertex softmax's temperature (both relative to the region's size squared) */
  mu: number;
  /** ADMM's penalty */
  rho: number;
  tol: number;
  /** which interior point the ray and gauge methods use */
  interior: InteriorPointKind;
  /** the dragged interior point, for `interior: "dragged"` */
  interiorPoint?: Vec | null | undefined;
  /** the drawn points: on an open region they box the Chebyshev center near the drawing (see interiorPointOf) */
  anchors?: Vec[] | undefined;
}

type Row = { a: Float64Array; b: number };

const dotv = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let j = 0; j < a.length; j++) s += a[j]! * b[j]!;
  return s;
};
const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let j = 0; j < a.length; j++) s += (a[j]! - b[j]!) ** 2;
  return Math.sqrt(s);
};

// unit normals, so a row's residual is the distance to its boundary line
function normalizedRows(constraints: readonly Constraint[], n: number): Row[] {
  const rows: Row[] = [];
  for (const c of constraints) {
    const a = Float64Array.from(c.slice(0, n));
    const norm = Math.sqrt(dotv(a, a));
    if (norm < 1e-12) continue;
    for (let j = 0; j < n; j++) a[j]! /= norm;
    rows.push({ a, b: c[n]! / norm });
  }
  return rows;
}

const violation = (rows: readonly Row[], y: ArrayLike<number>) => rows.reduce((worst, { a, b }) => Math.max(worst, dotv(a, y) - b), 0);

/** The projection onto the hyperplanes of `active` (an equality-constrained least-distance problem), or null when they are dependent. */
function projectOntoFace(rows: readonly Row[], active: readonly number[], x: Float64Array): Float64Array | null {
  const k = active.length;
  if (k === 0) return Float64Array.from(x);
  // y = x - A'(AA')^{-1}(Ax - b)
  const gram = new Float64Array(k * k);
  const rhs = new Float64Array(k);
  for (let i = 0; i < k; i++) {
    const ri = rows[active[i]!]!;
    rhs[i] = dotv(ri.a, x) - ri.b;
    for (let j = 0; j < k; j++) gram[i * k + j] = dotv(ri.a, rows[active[j]!]!.a);
  }
  const lambda = new Float64Array(k);
  if (!trySolveDenseSystem(gram, k, rhs, lambda)) return null;
  const y = Float64Array.from(x);
  for (let i = 0; i < k; i++) {
    const { a } = rows[active[i]!]!;
    for (let j = 0; j < y.length; j++) y[j]! -= lambda[i]! * a[j]!;
  }
  return y;
}

/** Every subset of {0..m-1} of size 1..maxSize. */
function* subsets(m: number, maxSize: number, start = 0, prefix: number[] = []): Generator<number[]> {
  for (let i = start; i < m; i++) {
    const next = [...prefix, i];
    yield next;
    if (next.length < maxSize) yield* subsets(m, maxSize, i + 1, next);
  }
}

// ---------- the interior point ----------

const isStrictlyInside = (rows: readonly Row[], y: ArrayLike<number>) => rows.every(({ a, b }) => dotv(a, y) < b - 1e-9);

/**
 * The Chebyshev center: the center of a largest inscribed ball, or null when the region has no
 * interior. On an open region the largest ball can be infinite, or its center not unique (a strip),
 * and the LP would answer at its ±1e6 box; so the region is first intersected with a box around the
 * drawn points, half again wider than they spread. The box contains a bounded region whole (its
 * vertices are among the points), so there the center is the region's own.
 */
function chebyshevOf(rows: readonly Row[], n: number, anchors: readonly Vec[]): Float64Array | null {
  const box: number[][] = [];
  if (anchors.length > 0) {
    for (let j = 0; j < n; j++) {
      const values = anchors.map((p) => p[j]!);
      const [lo, hi] = [Math.min(...values), Math.max(...values)];
      const half = Math.max((hi - lo) * 1.5, 1);
      const middle = (lo + hi) / 2;
      const unit = Array.from({ length: n }, (_, k) => (k === j ? 1 : 0));
      box.push([...unit, middle + half], [...unit.map((u) => -u), -(middle - half)]);
    }
  }
  const center = chebyshevCenter([...rows.map(({ a, b }) => [...a, b]), ...box], n, 1e6);
  return center && center.radius > 1e-9 ? center.center : null;
}

/** The analytic center (argmax sum log(b - a'y)) by damped Newton from `start`; null when it does not exist (an unbounded region). */
function analyticOf(rows: readonly Row[], n: number, start: Float64Array): Float64Array | null {
  const y = Float64Array.from(start);
  const gradient = new Float64Array(n);
  const hessian = new Float64Array(n * n);
  const step = new Float64Array(n);
  for (let k = 0; k < 100; k++) {
    gradient.fill(0);
    hessian.fill(0);
    for (const { a, b } of rows) {
      const s = b - dotv(a, y);
      for (let i = 0; i < n; i++) {
        gradient[i]! += a[i]! / s;
        for (let j = 0; j < n; j++) hessian[i * n + j]! += (a[i]! * a[j]!) / (s * s);
      }
    }
    if (!trySolveDenseSystem(hessian, n, gradient, step)) return null;
    // the Newton decrement: damp to stay inside, stop when it is small
    const decrement = Math.sqrt(Math.max(dotv(gradient, step), 0));
    const t = 1 / (1 + decrement);
    for (let j = 0; j < n; j++) y[j]! -= t * step[j]!;
    if (!isStrictlyInside(rows, y) || !y.every(Number.isFinite) || Math.sqrt(dotv(y, y)) > 1e6) return null;
    if (decrement < 1e-10) return y;
  }
  return y;
}

/**
 * The interior point the ray and gauge methods shoot from, as `kind` asks, and the kind actually used:
 * the analytic center needs a bounded region, the centroid its vertices, a dragged point to be strictly
 * inside; each falls back to the Chebyshev center otherwise. Null when the region has no interior.
 */
export function interiorPointOf(
  constraints: readonly Constraint[],
  vertices: readonly Vec[],
  kind: InteriorPointKind,
  dragged: Vec | null | undefined,
  anchors: readonly Vec[] = vertices,
): { point: Float64Array; kind: InteriorPointKind } | null {
  const n = (constraints[0]?.length ?? 3) - 1;
  const rows = normalizedRows(constraints, n);
  const chebyshev = chebyshevOf(rows, n, anchors);
  if (!chebyshev) return null;
  if (kind === "dragged" && dragged && isStrictlyInside(rows, dragged)) return { point: Float64Array.from(dragged), kind };
  if (kind === "centroid" && vertices.length > 0) {
    const mean = new Float64Array(n);
    for (const v of vertices) for (let j = 0; j < n; j++) mean[j]! += v[j]! / vertices.length;
    if (isStrictlyInside(rows, mean)) return { point: mean, kind };
  }
  if (kind === "analytic" && vertices.length > 0) {
    const analytic = analyticOf(rows, n, chebyshev);
    if (analytic) return { point: analytic, kind };
  }
  return { point: chebyshev, kind: "chebyshev" };
}

const INTERIOR_LABELS: Record<InteriorPointKind, string> = { chebyshev: "Chebyshev center", analytic: "analytic center", centroid: "vertex centroid", dragged: "dragged point" };

// ---------- the methods ----------

type Context = {
  rows: Row[];
  n: number;
  x: Float64Array;
  options: ProjectionOptions;
  trace: NumericTrace;
  /** the interior point the options ask for (see interiorPointOf) */
  interior: () => Float64Array | null;
  interiorKind: () => InteriorPointKind;
};
type Outcome = { converged: boolean; notes?: string[] };

const record = (ctx: Context, y: ArrayLike<number>, measure: number) => ctx.trace.record(y, dist(y, ctx.x), violation(ctx.rows, y), measure);

// The exact projection, by enumeration: the projection lies on some face, and on that face it is the
// projection onto the face's affine hull. Every face of at most n rows is tried; the nearest
// feasible candidate wins. Exponential in n, instant for a drawn polygon.
function euclidean(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  if (violation(rows, x) <= options.tol) {
    record(ctx, x, 0);
    return { converged: true, notes: ["x is feasible: its projection is itself"] };
  }
  let best: Float64Array | null = null;
  let bestDistance = Infinity;
  // candidates are rounded at the size of the numbers involved
  const slack = options.tol * Math.max(1, Math.hypot(...x), ...rows.map(({ b }) => Math.abs(b)));
  for (const active of subsets(rows.length, n)) {
    const y = projectOntoFace(rows, active, x);
    if (!y || violation(rows, y) > slack) continue;
    const d = dist(y, x);
    if (d < bestDistance) [best, bestDistance] = [y, d];
  }
  record(ctx, x, bestDistance);
  if (!best) return { converged: false, notes: ["no feasible face found"] };
  record(ctx, best, 0);
  return { converged: true };
}

/** One relaxed projection onto row i's half-plane, in place; the distance moved. */
function relaxedStep(row: Row, y: Float64Array, lambda: number): number {
  const r = dotv(row.a, y) - row.b;
  if (r <= 0) return 0;
  for (let j = 0; j < y.length; j++) y[j]! -= lambda * r * row.a[j]!;
  return lambda * r;
}

// Cyclic projections (POCS): sweep the half-planes in order, projecting onto each one violated.
/** How many single-row steps a sweep method may take: maxit sweeps' worth, at most the trace's cap. */
const stepBudget = (options: ProjectionOptions, rows: readonly Row[]) => Math.min(options.maxit * rows.length, MAX_ITERATIONS - 2);

function alternating(ctx: Context): Outcome {
  const { rows, x, options } = ctx;
  const y = Float64Array.from(x);
  record(ctx, y, violation(rows, y));
  for (let sweep = 0; sweep < options.maxit; sweep++) {
    if (violation(rows, y) <= options.tol) return { converged: true };
    for (const row of rows) {
      if (ctx.trace.count >= stepBudget(options, rows)) return { converged: false };
      if (relaxedStep(row, y, options.relax) > 0) record(ctx, y, violation(rows, y));
    }
  }
  return { converged: violation(rows, y) <= options.tol };
}

// Agmon–Motzkin–Schoenberg: project onto the most violated half-plane.
function kaczmarz(ctx: Context): Outcome {
  const { rows, x, options } = ctx;
  const y = Float64Array.from(x);
  record(ctx, y, violation(rows, y));
  for (let k = 0; k < options.maxit; k++) {
    let worst = -1;
    let worstResidual = options.tol;
    rows.forEach(({ a, b }, i) => {
      const r = dotv(a, y) - b;
      if (r > worstResidual) [worst, worstResidual] = [i, r];
    });
    if (worst < 0) return { converged: true };
    relaxedStep(rows[worst]!, y, options.relax);
    record(ctx, y, worstResidual);
  }
  return { converged: violation(rows, y) <= options.tol };
}

// Dykstra: cyclic projections, each onto its half-plane shifted by that set's last correction; the
// corrections steer the sweep to the nearest point, not just any feasible one.
function dykstra(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const y = Float64Array.from(x);
  const corrections = rows.map(() => new Float64Array(n));
  const shifted = new Float64Array(n);
  record(ctx, y, 0);
  for (let sweep = 0; sweep < options.maxit; sweep++) {
    // y can stall while the corrections still drift (Birgin & Raydan 2005), so the stop is on how
    // far the corrections moved: Hildreth's multiplier change, since p_i = lambda_i a_i
    let change = 0;
    rows.forEach((row, i) => {
      const p = corrections[i]!;
      for (let j = 0; j < n; j++) shifted[j] = y[j]! + p[j]!;
      const r = Math.max(0, dotv(row.a, shifted) - row.b);
      let moved = 0;
      for (let j = 0; j < n; j++) {
        y[j] = shifted[j]! - r * row.a[j]!;
        const next = shifted[j]! - y[j]!;
        moved += (next - p[j]!) ** 2;
        p[j] = next;
      }
      change = Math.max(change, Math.sqrt(moved));
    });
    record(ctx, y, change);
    if (change <= options.tol && violation(rows, y) <= options.tol) return { converged: true };
  }
  return { converged: false };
}

// ADMM in the OSQP splitting: min ||y - x||^2/2 s.t. Ay = z, z <= b. The y-step solves
// (I + rho A'A) y = x + rho A'(z - u), the z-step clips Ay + u at b, u collects the residual.
function admm(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const { rho } = options;
  const m = rows.length;
  const matrix = new Float64Array(n * n);
  for (let i = 0; i < n; i++) matrix[i * n + i] = 1;
  for (const { a } of rows) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) matrix[i * n + j]! += rho * a[i]! * a[j]!;
  const y = Float64Array.from(x);
  const z = rows.map(({ a, b }) => Math.min(dotv(a, x), b));
  const u = new Float64Array(m);
  const rhs = new Float64Array(n);
  record(ctx, y, 0);
  for (let k = 0; k < options.maxit; k++) {
    rhs.set(x);
    rows.forEach(({ a }, i) => {
      for (let j = 0; j < n; j++) rhs[j]! += rho * a[j]! * (z[i]! - u[i]!);
    });
    // the matrix never changes: a solver would factor it once; at n = 2 a fresh solve is as cheap
    if (!trySolveDenseSystem(Float64Array.from(matrix), n, rhs, y)) return { converged: false, notes: ["singular ADMM system"] };
    let primal = 0;
    // the dual residual rho A'(z - z_prev), as OSQP measures it
    const dualVector = new Float64Array(n);
    rows.forEach(({ a, b }, i) => {
      const ay = dotv(a, y);
      const next = Math.min(ay + u[i]!, b);
      for (let j = 0; j < n; j++) dualVector[j]! += rho * a[j]! * (next - z[i]!);
      z[i] = next;
      u[i]! += ay - next;
      primal = Math.max(primal, Math.abs(ay - next));
    });
    const residual = Math.max(
      primal,
      dualVector.reduce((worst, v) => Math.max(worst, Math.abs(v)), 0),
    );
    record(ctx, y, residual);
    if (residual <= options.tol) return { converged: true };
  }
  return { converged: false };
}

// Frank–Wolfe on ||y - x||^2/2: the LP oracle is the vertex minimizing the gradient, the step an exact
// line search. Every iterate is a convex combination of vertices, so feasible.
function frankWolfe(ctx: Context): Outcome {
  const { n, x, options } = ctx;
  const vertices = options.vertices;
  record(ctx, x, 0);
  let y = Float64Array.from(vertices.reduce((best, v) => (dist(v, x) < dist(best, x) ? v : best), vertices[0]!));
  const gradient = new Float64Array(n);
  record(ctx, y, 0);
  for (let k = 0; k < options.maxit; k++) {
    for (let j = 0; j < n; j++) gradient[j] = y[j]! - x[j]!;
    const v = vertices.reduce((best, w) => (dotv(gradient, w) < dotv(gradient, best) ? w : best), vertices[0]!);
    const direction = Float64Array.from(v, (vj, j) => vj - y[j]!);
    const gap = -dotv(gradient, direction);
    // the gap bounds ||y - y*||^2 / 2, so this is a distance tol from the projection
    if (gap <= (options.tol * options.tol) / 2) return { converged: true };
    const step = Math.min(1, gap / Math.max(dotv(direction, direction), 1e-300));
    y = Float64Array.from(y, (yj, j) => yj + step * direction[j]!);
    record(ctx, y, gap);
  }
  return { converged: false };
}

// The log-barrier projection min ||y - x||^2/2 - mu sum log(b - a'y), followed from mu = scale^2 down to
// the final mu by damped Newton steps from the Chebyshev center: the central path of the projection
// QP, ending strictly inside at the smoothed projection.
function barrier(ctx: Context, scale: number): Outcome {
  const { rows, n, x, options } = ctx;
  // the minimizer does not depend on the start; the Chebyshev center keeps the drawn path the same whatever the ray methods' setting
  const start = interiorPointOf(
    ctx.rows.map(({ a, b }) => [...a, b] as unknown as Constraint),
    [],
    "chebyshev",
    null,
    ctx.options.anchors ?? ctx.options.vertices,
  )?.point;
  if (!start) return { converged: false, notes: ["the region has no interior"] };
  const y = Float64Array.from(start);
  const finalMu = Math.max(options.mu * scale * scale, 1e-12);
  let mu = Math.max(scale * scale, finalMu);
  const gradient = new Float64Array(n);
  const hessian = new Float64Array(n * n);
  const step = new Float64Array(n);
  record(ctx, y, mu);
  for (let k = 0; k < options.maxit; k++) {
    // a few Newton steps per mu
    let centered = false;
    for (let inner = 0; inner < 50; inner++) {
      hessian.fill(0);
      for (let j = 0; j < n; j++) {
        gradient[j] = y[j]! - x[j]!;
        hessian[j * n + j] = 1;
      }
      for (const { a, b } of rows) {
        const s = b - dotv(a, y);
        for (let i = 0; i < n; i++) {
          gradient[i]! += (mu * a[i]!) / s;
          for (let j = 0; j < n; j++) hessian[i * n + j]! += (mu * a[i]! * a[j]!) / (s * s);
        }
      }
      if (!trySolveDenseSystem(hessian, n, gradient, step)) break;
      let t = 1;
      // stay strictly inside
      for (const { a, b } of rows) {
        const slope = -dotv(a, step);
        if (slope > 0) t = Math.min(t, (0.99 * (b - dotv(a, y))) / slope);
      }
      for (let j = 0; j < n; j++) y[j]! -= t * step[j]!;
      // relative to the distance to the nearest boundary, which is where the barrier's scale is
      const slack = ctx.rows.reduce((least, { a, b }) => Math.min(least, b - dotv(a, y)), Infinity);
      if (Math.sqrt(dotv(step, step)) * t < options.tol * Math.min(scale, slack)) {
        centered = true;
        break;
      }
    }
    record(ctx, y, mu);
    if (mu <= finalMu) return { converged: centered };
    mu = Math.max(mu * 0.5, finalMu);
  }
  return { converged: false };
}

// DC3's correction: unrolled gradient steps on ||ReLU(Ay - b)||^2 / 2, with the heavy-ball momentum
// 0.5 of the reference implementation (its corrMomentum). λ is a raw learning rate, as in the paper:
// stable only below about 2 / ||A_V'A_V|| for the violated rows V, so a sharp corner can make it
// oscillate and blow up, which is reported rather than drawn.
const DC3_MOMENTUM = 0.5;
function dc3(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const y = Float64Array.from(x);
  const gradient = new Float64Array(n);
  const velocity = new Float64Array(n);
  const start = Math.max(violation(rows, x), 1);
  record(ctx, y, violation(rows, y));
  for (let k = 0; k < options.maxit; k++) {
    gradient.fill(0);
    for (const { a, b } of rows) {
      const r = dotv(a, y) - b;
      if (r > 0) for (let j = 0; j < n; j++) gradient[j]! += r * a[j]!;
    }
    const norm = Math.sqrt(dotv(gradient, gradient));
    if (norm <= options.tol) return { converged: true };
    for (let j = 0; j < n; j++) {
      velocity[j] = DC3_MOMENTUM * velocity[j]! + options.relax * gradient[j]!;
      y[j]! -= velocity[j]!;
    }
    if (!y.every(Number.isFinite) || violation(rows, y) > 1e6 * start) return { converged: false, notes: [`diverged: the step λ = ${options.relax} is too large for these constraints`] };
    record(ctx, y, norm);
  }
  return { converged: violation(rows, y) <= options.tol };
}

/** The gauge of P - x0 at d: the largest a'd / (b - a'x0), so x0 + d/gauge is on the boundary (0 when the ray never leaves P). */
const gaugeAt = (rows: readonly Row[], x0: Float64Array, d: ArrayLike<number>) => rows.reduce((g, { a, b }) => Math.max(g, dotv(a, d) / (b - dotv(a, x0))), 0);

const interiorNote = (ctx: Context, x0: Float64Array) => {
  const used = ctx.interiorKind();
  const fallback = used !== ctx.options.interior ? ` (the ${INTERIOR_LABELS[ctx.options.interior]} is unavailable here)` : "";
  return `x0 = ${INTERIOR_LABELS[used]} (${Array.from(x0, (v) => v.toFixed(2)).join(", ")})${fallback}`;
};

// RAYEN: from the interior point x0 along x - x0, stopping at the boundary if x is past it.
function radial(ctx: Context): Outcome {
  const { rows, x } = ctx;
  const x0 = ctx.interior();
  if (!x0) return { converged: false, notes: ["the region has no interior"] };
  const d = Float64Array.from(x, (v, j) => v - x0[j]!);
  const g = gaugeAt(rows, x0, d);
  record(ctx, x, g);
  record(
    ctx,
    Float64Array.from(d, (v, j) => x0[j]! + v / Math.max(1, g)),
    g,
  );
  return { converged: true, notes: [interiorNote(ctx, x0)] };
}

// Homeomorphic projection's bisection: on the segment from x0 to x, bisect for the last feasible point.
function bisection(ctx: Context): Outcome {
  const { rows, x, options } = ctx;
  const x0 = ctx.interior();
  if (!x0) return { converged: false, notes: ["the region has no interior"] };
  const at = (t: number) => Float64Array.from(x, (v, j) => x0[j]! + t * (v - x0[j]!));
  record(ctx, x, 1);
  if (violation(rows, x) <= 0) return { converged: true, notes: ["x is feasible: kept", interiorNote(ctx, x0)] };
  let lo = 0;
  let hi = 1;
  const length = dist(x, x0);
  for (let k = 0; k < options.maxit && (hi - lo) * length > options.tol; k++) {
    const mid = (lo + hi) / 2;
    if (violation(rows, at(mid)) <= 0) lo = mid;
    else hi = mid;
    record(ctx, at(lo), (hi - lo) * length);
  }
  return { converged: (hi - lo) * length <= options.tol, notes: [interiorNote(ctx, x0)] };
}

// LOOP-LC's gauge map: z = tanh((x - x0)/s) lies in the unit box, and x0 + (||z||_inf / gauge(z)) z is
// a bijection from the box onto P, so interior points move too.
function gauge(ctx: Context, scale: number): Outcome {
  const { rows, x } = ctx;
  const x0 = ctx.interior();
  if (!x0) return { converged: false, notes: ["the region has no interior"] };
  const z = Float64Array.from(x, (v, j) => Math.tanh((v - x0[j]!) / scale));
  const zInf = z.reduce((s, v) => Math.max(s, Math.abs(v)), 0);
  const g = gaugeAt(rows, x0, z);
  record(ctx, x, zInf);
  record(ctx, g > 0 ? Float64Array.from(z, (v, j) => x0[j]! + (zInf / g) * v) : x0, zInf);
  return { converged: true, notes: [interiorNote(ctx, x0), `box scale s = ${scale.toFixed(2)}, ||z||_inf = ${zInf.toFixed(3)}`] };
}

// The V-representation parametrization: a softmax over the vertices' negative squared distances.
function vertexSoftmax(ctx: Context, scale: number): Outcome {
  const { n, x, options } = ctx;
  const tau = Math.max(options.mu * scale * scale, 1e-12);
  const logits = options.vertices.map((v) => -(dist(v, x) ** 2) / tau);
  const top = Math.max(...logits);
  const weights = logits.map((l) => Math.exp(l - top));
  const total = weights.reduce((s, w) => s + w, 0);
  const y = new Float64Array(n);
  options.vertices.forEach((v, i) => {
    for (let j = 0; j < n; j++) y[j]! += (weights[i]! / total) * v[j]!;
  });
  const entropy = -weights.reduce((s, w) => (w > 0 ? s + (w / total) * Math.log(w / total) : s), 0);
  record(ctx, x, entropy);
  record(ctx, y, entropy);
  return { converged: true, notes: [`temperature tau = ${tau.toPrecision(3)}`] };
}

// ---------- more exact projections ----------

/** The exact projection of `x` onto at most a few half-spaces {w : a'w <= b} (any normals), by face enumeration. */
function projectOntoFew(halfspaces: readonly Row[], x: Float64Array): Float64Array<ArrayBufferLike> {
  const rows = halfspaces.flatMap(({ a, b }) => {
    const norm = Math.sqrt(dotv(a, a));
    return norm < 1e-14 ? [] : [{ a: Float64Array.from(a, (v) => v / norm), b: b / norm }];
  });
  if (violation(rows, x) <= 1e-12) return Float64Array.from(x);
  let best: Float64Array<ArrayBufferLike> = Float64Array.from(x);
  let bestDistance = Infinity;
  for (const active of subsets(rows.length, x.length)) {
    const y = projectOntoFace(rows, active, x);
    if (!y || violation(rows, y) > 1e-10) continue;
    const d = dist(y, x);
    if (d < bestDistance) [best, bestDistance] = [y, d];
  }
  return best;
}

// Haugazeau (1968): from y, project onto the most violated half-plane to get z, then move to the
// projection of x onto the intersection of {w : (w - y)'(x - y) <= 0} and {w : (w - z)'(y - z) <= 0}.
// Both contain P, and x's projection onto P, so the iterates climb monotonically to it.
function haugazeau(ctx: Context): Outcome {
  const { rows, x, options } = ctx;
  let y: Float64Array<ArrayBufferLike> = Float64Array.from(x);
  record(ctx, y, violation(rows, y));
  for (let k = 0; k < options.maxit; k++) {
    let worst: Row | null = null;
    let worstResidual = options.tol;
    for (const row of rows) {
      const r = dotv(row.a, y) - row.b;
      if (r > worstResidual) [worst, worstResidual] = [row, r];
    }
    if (!worst) return { converged: true };
    const w = worst;
    const z = Float64Array.from(y, (v, j) => v - worstResidual * w.a[j]!);
    const h1a = Float64Array.from(x, (v, j) => v - y[j]!);
    const h2a = Float64Array.from(y, (v, j) => v - z[j]!);
    y = projectOntoFew(
      [
        { a: h1a, b: dotv(h1a, y) },
        { a: h2a, b: dotv(h2a, z) },
      ],
      x,
    );
    record(ctx, y, worstResidual);
  }
  return { converged: violation(rows, y) <= options.tol };
}

// Hildreth (1957): coordinate ascent on the projection's dual max -||A'l||^2/2 + l'(Ax - b), l >= 0,
// one multiplier at a time in cyclic order; y = x - A'l is always the primal point. (For half-spaces
// it is Dykstra's algorithm in dual clothing, found a quarter century earlier.)
function hildreth(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const lambda = new Float64Array(rows.length);
  const y = Float64Array.from(x);
  record(ctx, y, 0);
  for (let sweep = 0; sweep < options.maxit; sweep++) {
    let change = 0;
    rows.forEach(({ a, b }, i) => {
      // the row is unit length, so the exact coordinate step is the residual
      const next = Math.max(0, lambda[i]! + dotv(a, y) - b);
      const delta = next - lambda[i]!;
      if (delta === 0) return;
      lambda[i] = next;
      for (let j = 0; j < n; j++) y[j]! -= delta * a[j]!;
      change = Math.max(change, Math.abs(delta));
    });
    record(ctx, y, change);
    if (change <= options.tol) return { converged: true };
  }
  return { converged: false };
}

/** The largest eigenvalue of A'A for unit rows, by power iteration. */
function gramNorm(rows: readonly Row[], n: number): number {
  // an irrational start, never exactly an eigenvector of a symmetric drawing's smaller eigenvalue
  let v = Float64Array.from({ length: n }, (_, j) => Math.SQRT2 ** j + j * Math.PI);
  const startNorm = Math.sqrt(dotv(v, v));
  v = Float64Array.from(v, (vj) => vj / startNorm);
  let value = 1;
  for (let k = 0; k < 100; k++) {
    const w = new Float64Array(n);
    for (const { a } of rows) {
      const t = dotv(a, v);
      for (let j = 0; j < n; j++) w[j]! += t * a[j]!;
    }
    value = Math.sqrt(dotv(w, w));
    if (value < 1e-14) return 1;
    v = Float64Array.from(w, (wj) => wj / value);
  }
  // a hair over, so the step stays safely below 2 / L
  return value * 1.01;
}

// Projected gradient ascent on the same dual, all multipliers at once with step 1/||A'A||: the
// Lagrangian dual ascent that primal-dual learning schemes (PDL, Park & Van Hentenryck 2023) unroll.
function dualAscent(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const step = options.relax / gramNorm(rows, n);
  const lambda = new Float64Array(rows.length);
  const y = Float64Array.from(x);
  record(ctx, y, 0);
  for (let k = 0; k < options.maxit; k++) {
    let change = 0;
    rows.forEach(({ a, b }, i) => {
      const next = Math.max(0, lambda[i]! + step * (dotv(a, y) - b));
      change = Math.max(change, Math.abs(next - lambda[i]!));
      lambda[i] = next;
    });
    y.set(x);
    rows.forEach(({ a }, i) => {
      for (let j = 0; j < n; j++) y[j]! -= lambda[i]! * a[j]!;
    });
    record(ctx, y, change);
    if (change <= options.tol) return { converged: true };
  }
  return { converged: false };
}

// The KKT system of the projection, y - x + A'l = 0 with complementarity written through the
// Fischer–Burmeister function phi(l, s) = sqrt(l^2 + s^2) - l - s (zero iff l, s >= 0 and l s = 0),
// solved by damped semismooth Newton: the projection layer of KKT-Hardnet (Iftakher et al. 2025).
function kktNewton(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const m = rows.length;
  const size = n + m;
  let y = Float64Array.from(x);
  let lambda = new Float64Array(m);
  const residual = (yy: Float64Array, ll: Float64Array) => {
    const F = new Float64Array(size);
    for (let j = 0; j < n; j++) F[j] = yy[j]! - x[j]!;
    rows.forEach(({ a, b }, i) => {
      for (let j = 0; j < n; j++) F[j]! += ll[i]! * a[j]!;
      const s = b - dotv(a, yy);
      F[n + i] = Math.hypot(ll[i]!, s) - ll[i]! - s;
    });
    return F;
  };
  let F = residual(y, lambda);
  record(ctx, y, Math.sqrt(dotv(F, F)));
  for (let k = 0; k < options.maxit; k++) {
    const norm = Math.sqrt(dotv(F, F));
    if (norm <= options.tol) return { converged: true };
    const J = new Float64Array(size * size);
    for (let j = 0; j < n; j++) J[j * size + j] = 1;
    rows.forEach(({ a, b }, i) => {
      for (let j = 0; j < n; j++) J[j * size + n + i] = a[j]!;
      const s = b - dotv(a, y);
      const r = Math.hypot(lambda[i]!, s);
      // a generalized derivative at the kink
      const [dl, ds] = r > 1e-14 ? [lambda[i]! / r - 1, s / r - 1] : [Math.SQRT1_2 - 1, Math.SQRT1_2 - 1];
      J[(n + i) * size + n + i] = dl;
      for (let j = 0; j < n; j++) J[(n + i) * size + j] = -ds * a[j]!;
    });
    const step = new Float64Array(size);
    if (!trySolveDenseSystem(J, size, F, step)) return { converged: false, notes: ["singular Newton system"] };
    // backtrack on ||F||
    let t = 1;
    let accepted = false;
    for (; t > 1e-8; t /= 2) {
      const yNext = Float64Array.from(y, (v, j) => v - t * step[j]!);
      const lNext = Float64Array.from(lambda, (v, i) => v - t * step[n + i]!);
      const FNext = residual(yNext, lNext);
      if (Math.sqrt(dotv(FNext, FNext)) <= (1 - 1e-4 * t) * norm) {
        [y, lambda, F] = [yNext, lNext, FNext];
        accepted = true;
        break;
      }
    }
    if (!accepted) return { converged: false, notes: ["line search failed"] };
    record(ctx, y, Math.sqrt(dotv(F, F)));
  }
  return { converged: false };
}

// Frank–Wolfe with away steps (Wolfe 1970; Lacoste-Julien & Jaggi 2015): keep the iterate's weights
// on the vertices, and when moving away from the worst active vertex beats moving toward the best
// one, do that. Linear convergence on a polytope instead of plain FW's zig-zag.
function awayFrankWolfe(ctx: Context): Outcome {
  const { n, x, options } = ctx;
  const vertices = options.vertices.map((v) => Float64Array.from(v));
  const weights = new Float64Array(vertices.length);
  let start = 0;
  vertices.forEach((v, i) => {
    if (dist(v, x) < dist(vertices[start]!, x)) start = i;
  });
  weights[start] = 1;
  let y = Float64Array.from(vertices[start]!);
  const gradient = new Float64Array(n);
  record(ctx, x, 0);
  record(ctx, y, 0);
  for (let k = 0; k < options.maxit; k++) {
    for (let j = 0; j < n; j++) gradient[j] = y[j]! - x[j]!;
    let toward = 0;
    let away = -1;
    vertices.forEach((v, i) => {
      if (dotv(gradient, v) < dotv(gradient, vertices[toward]!)) toward = i;
      if (weights[i]! > 1e-15 && (away < 0 || dotv(gradient, v) > dotv(gradient, vertices[away]!))) away = i;
    });
    const fwDirection = Float64Array.from(vertices[toward]!, (v, j) => v - y[j]!);
    const gap = -dotv(gradient, fwDirection);
    // the gap bounds ||y - y*||^2 / 2, so this is a distance tol from the projection
    if (gap <= (options.tol * options.tol) / 2) return { converged: true };
    const awayDirection = Float64Array.from(y, (v, j) => v - vertices[away]![j]!);
    const useAway = -dotv(gradient, awayDirection) > gap;
    const direction = useAway ? awayDirection : fwDirection;
    const maxStep = useAway ? weights[away]! / Math.max(1 - weights[away]!, 1e-300) : 1;
    const step = Math.min(maxStep, -dotv(gradient, direction) / Math.max(dotv(direction, direction), 1e-300));
    if (useAway) {
      for (let i = 0; i < weights.length; i++) weights[i]! *= 1 + step;
      weights[away]! -= step;
    } else {
      for (let i = 0; i < weights.length; i++) weights[i]! *= 1 - step;
      weights[toward]! += step;
    }
    y = Float64Array.from(y, (v, j) => v + step * direction[j]!);
    record(ctx, y, gap);
  }
  return { converged: false };
}

// Wolfe's minimum-norm-point algorithm (1976) on the vertices shifted by -x: the nearest point of
// their convex hull to the origin, by a finite active-set walk over affinely independent corrals.
// The nearest point of P to x is that point plus x. Finite, like simplex.
function wolfeMinNorm(ctx: Context): Outcome {
  const { n, x, options } = ctx;
  const points = options.vertices.map((v) => Float64Array.from(v, (vj, j) => vj - x[j]!));
  const shifted = (y: Float64Array) => Float64Array.from(y, (v, j) => v + x[j]!);
  // the affine minimizer of ||sum w_i p_i|| over sum w_i = 1, for the corral S
  const affineMin = (S: number[]): Float64Array | null => {
    const k = S.length;
    const M = new Float64Array((k + 1) * (k + 1));
    const rhs = new Float64Array(k + 1);
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) M[i * (k + 1) + j] = dotv(points[S[i]!]!, points[S[j]!]!);
      M[i * (k + 1) + k] = 1;
      M[k * (k + 1) + i] = 1;
    }
    rhs[k] = 1;
    const out = new Float64Array(k + 1);
    return trySolveDenseSystem(M, k + 1, rhs, out) ? out.slice(0, k) : null;
  };
  const combine = (S: number[], w: ArrayLike<number>) => {
    const y = new Float64Array(n);
    S.forEach((i, t) => {
      for (let j = 0; j < n; j++) y[j]! += w[t]! * points[i]![j]!;
    });
    return y;
  };
  let first = 0;
  points.forEach((p, i) => {
    if (dotv(p, p) < dotv(points[first]!, points[first]!)) first = i;
  });
  let S = [first];
  let w = [1];
  let y = combine(S, w);
  record(ctx, x, 0);
  record(ctx, shifted(y), 0);
  for (let k = 0; k < options.maxit; k++) {
    // major cycle: the vertex most opposite to y
    let best = 0;
    points.forEach((p, i) => {
      if (dotv(p, y) < dotv(points[best]!, y)) best = i;
    });
    const gap = dotv(y, y) - dotv(points[best]!, y);
    if (gap <= options.tol * Math.max(1, dotv(y, y)) || S.includes(best)) return { converged: true };
    S = [...S, best];
    w = [...w, 0];
    // minor cycles: step toward the affine minimizer until it is inside the corral's hull
    for (let guard = 0; guard < 100; guard++) {
      const v = affineMin(S);
      if (!v) return { converged: false, notes: ["degenerate corral"] };
      if (Array.from(v).every((vi) => vi > 1e-12)) {
        w = Array.from(v);
        break;
      }
      let theta = 1;
      S.forEach((_, t) => {
        if (v[t]! <= 1e-12 && w[t]! - v[t]! > 1e-15) theta = Math.min(theta, w[t]! / (w[t]! - v[t]!));
      });
      w = w.map((wt, t) => (1 - theta) * wt + theta * v[t]!);
      const keep = w.map((wt) => wt > 1e-12);
      S = S.filter((_, t) => keep[t]);
      w = w.filter((_, t) => keep[t]);
      const total = w.reduce((a, b) => a + b, 0);
      w = w.map((wt) => wt / total);
    }
    y = combine(S, w);
    record(ctx, shifted(y), Math.max(gap, 0));
  }
  return { converged: false };
}

// ---------- more sweeps ----------

// Cimmino (1938): project onto every half-plane at once and move to the (relaxed) average.
function cimmino(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const y = Float64Array.from(x);
  record(ctx, y, violation(rows, y));
  for (let k = 0; k < options.maxit; k++) {
    if (violation(rows, y) <= options.tol) return { converged: true };
    const shift = new Float64Array(n);
    for (const { a, b } of rows) {
      const r = Math.max(0, dotv(a, y) - b);
      for (let j = 0; j < n; j++) shift[j]! -= (r * a[j]!) / rows.length;
    }
    for (let j = 0; j < n; j++) y[j]! += options.relax * shift[j]!;
    record(ctx, y, violation(rows, y));
  }
  return { converged: violation(rows, y) <= options.tol };
}

// Randomized Kaczmarz (Strohmer & Vershynin 2009; Leventhal & Lewis 2010 for inequalities): project
// onto one half-plane drawn uniformly at random (the rows are unit length). Fixed seed: the same
// picture every time.
function randomKaczmarz(ctx: Context): Outcome {
  const { rows, x, options } = ctx;
  const next = mulberry32(1);
  const y = Float64Array.from(x);
  record(ctx, y, violation(rows, y));
  for (let k = 0; k < stepBudget(options, rows); k++) {
    if (violation(rows, y) <= options.tol) return { converged: true };
    if (relaxedStep(rows[Math.floor(next() * rows.length)]!, y, options.relax) > 0) record(ctx, y, violation(rows, y));
  }
  return { converged: violation(rows, y) <= options.tol };
}

// Sampling Kaczmarz–Motzkin (De Loera, Haddock & Needell 2017): draw a sample of half the rows and
// project onto the most violated of them, between randomized Kaczmarz and Motzkin's greedy rule. The
// block corrections of Convex-SKM-Net (2026) are its learned-layer descendant.
function skm(ctx: Context): Outcome {
  const { rows, x, options } = ctx;
  const next = mulberry32(1);
  const sample = Math.max(1, Math.ceil(rows.length / 2));
  const order = rows.map((_, i) => i);
  const y = Float64Array.from(x);
  record(ctx, y, violation(rows, y));
  for (let k = 0; k < stepBudget(options, rows); k++) {
    if (violation(rows, y) <= options.tol) return { converged: true, notes: [`sample size ${sample} of ${rows.length} rows`] };
    let worst: Row | null = null;
    let worstResidual = 0;
    // a uniform sample without replacement: the first `sample` places of a partial Fisher–Yates shuffle
    for (let t = 0; t < sample; t++) {
      const swap = t + Math.floor(next() * (order.length - t));
      [order[t], order[swap]] = [order[swap]!, order[t]!];
      const row = rows[order[t]!]!;
      const r = dotv(row.a, y) - row.b;
      if (r > worstResidual) [worst, worstResidual] = [row, r];
    }
    if (worst) {
      relaxedStep(worst, y, options.relax);
      record(ctx, y, worstResidual);
    }
  }
  return { converged: violation(rows, y) <= options.tol, notes: [`sample size ${sample} of ${rows.length} rows`] };
}

// ---------- more corrections ----------

// The safety layer of Dalal et al. (2018, safe exploration in continuous action spaces): the closed
// form of the projection under the assumption that at most one constraint is active, which corrects
// only the most violated one. One step, so a corner it does not resolve stays infeasible.
function safetyLayer(ctx: Context): Outcome {
  const { rows, x } = ctx;
  record(ctx, x, 0);
  let worst: Row | null = null;
  let worstResidual = 0;
  for (const row of rows) {
    const r = dotv(row.a, x) - row.b;
    if (r > worstResidual) [worst, worstResidual] = [row, r];
  }
  const y = Float64Array.from(x);
  if (worst) relaxedStep(worst, y, 1);
  record(ctx, y, worstResidual);
  return { converged: violation(rows, y) <= ctx.options.tol, notes: ["assumes a single active constraint"] };
}

// The soft-constraint answer: min ||y - x||^2/2 + rho/2 ||ReLU(Ay - b)||^2, the penalty a network
// trained without hard constraints effectively optimizes. A piecewise quadratic, solved exactly by
// iterating on its active set; it stops outside the boundary by a margin that shrinks like 1/rho.
function penalty(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const { rho } = options;
  let y = Float64Array.from(x);
  record(ctx, y, violation(rows, y));
  let previous = "";
  for (let k = 0; k < options.maxit; k++) {
    const active = rows.flatMap(({ a, b }, i) => (dotv(a, y) - b > 0 ? [i] : []));
    const key = active.join(",");
    if (key === previous) return { converged: true, notes: [`ρ = ${rho}: the output stays outside, by less as ρ grows`] };
    previous = key;
    const M = new Float64Array(n * n);
    const rhs = Float64Array.from(x);
    for (let j = 0; j < n; j++) M[j * n + j] = 1;
    for (const i of active) {
      const { a, b } = rows[i]!;
      for (let p = 0; p < n; p++) {
        rhs[p]! += rho * b * a[p]!;
        for (let q = 0; q < n; q++) M[p * n + q]! += rho * a[p]! * a[q]!;
      }
    }
    const next = new Float64Array(n);
    if (!trySolveDenseSystem(M, n, rhs, next)) return { converged: false };
    // The full step solves the quadratic of the current active set, and can cycle between active
    // sets; backtracking on the true (convex, C^1) objective along it makes the iteration converge
    // from anywhere, and near the answer the full step is taken and is exact.
    const objective = (w: ArrayLike<number>) => 0.5 * dist(w, x) ** 2 + 0.5 * rho * rows.reduce((sum, { a, b }) => sum + Math.max(0, dotv(a, w) - b) ** 2, 0);
    const now = objective(y);
    let t = 1;
    let candidate = next;
    while (t > 1e-10 && objective(candidate) > now - 1e-12 * Math.abs(now)) {
      t /= 2;
      candidate = Float64Array.from(y, (v, j) => v + t * (next[j]! - v));
    }
    if (t <= 1e-10) return { converged: true, notes: [`ρ = ${rho}: the output stays outside, by less as ρ grows`] };
    previous = t === 1 ? previous : "";
    y = candidate;
    record(ctx, y, violation(rows, y));
  }
  return { converged: false };
}

// Chambolle–Pock primal-dual hybrid gradient (PDHG, 2011) on the saddle point
// min_y max_{l >= 0} ||y - x||^2/2 + l'(Ay - b): a proximal step in y, an extrapolated projected step
// in l, with tau sigma ||A||^2 < 1. The first-order LP/QP solvers (PDLP, PDQP) and the unrolled
// primal-dual layers of learning-to-optimize are built on this iteration.
function pdhg(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const step = 0.95 / Math.sqrt(gramNorm(rows, n));
  const lambda = new Float64Array(rows.length);
  const y = Float64Array.from(x);
  const previous = new Float64Array(n);
  record(ctx, y, 0);
  for (let k = 0; k < options.maxit; k++) {
    previous.set(y);
    // y+ = prox_{tau f}(y - tau A'l) = (y - tau A'l + tau x) / (1 + tau)
    for (let j = 0; j < n; j++) {
      let g = 0;
      rows.forEach(({ a }, i) => (g += lambda[i]! * a[j]!));
      y[j] = (y[j]! - step * g + step * x[j]!) / (1 + step);
    }
    let change = 0;
    rows.forEach(({ a, b }, i) => {
      const next = Math.max(0, lambda[i]! + step * (2 * dotv(a, y) - dotv(a, previous) - b));
      change = Math.max(change, Math.abs(next - lambda[i]!));
      lambda[i] = next;
    });
    // the fixed-point residual of the whole iteration, in distance units
    const residual = Math.max(dist(y, previous), change) / step;
    record(ctx, y, residual);
    if (residual <= options.tol) return { converged: true };
  }
  return { converged: false };
}

// FISTA (Beck & Teboulle 2009) on the projection's dual, max_{l >= 0} -||A'l||^2/2 + l'(Ax - b),
// with the primal read off as y = x - A'l and O'Donoghue–Candès adaptive restart (2015).
function fistaDual(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const L = gramNorm(rows, n);
  const m = rows.length;
  let lambda = new Float64Array(m);
  let momentum = new Float64Array(m);
  let t = 1;
  const primalOf = (l: Float64Array) => {
    const y = Float64Array.from(x);
    rows.forEach(({ a }, i) => {
      for (let j = 0; j < n; j++) y[j]! -= l[i]! * a[j]!;
    });
    return y;
  };
  const gradientStep = (l: Float64Array) => {
    const y = primalOf(l);
    return Float64Array.from(l, (li, i) => Math.max(0, li + (dotv(rows[i]!.a, y) - rows[i]!.b) / L));
  };
  record(ctx, x, 0);
  for (let k = 0; k < options.maxit; k++) {
    const next = gradientStep(momentum);
    const tNext = (1 + Math.sqrt(1 + 4 * t * t)) / 2;
    // restart when the momentum points against the step just taken
    let along = 0;
    for (let i = 0; i < m; i++) along += (momentum[i]! - next[i]!) * (next[i]! - lambda[i]!);
    if (along > 0) {
      t = 1;
      momentum = Float64Array.from(next);
    } else {
      momentum = Float64Array.from(next, (v, i) => v + ((t - 1) / tNext) * (v - lambda[i]!));
      t = tNext;
    }
    lambda = next;
    // the gradient-map residual at l: zero exactly at the dual optimum
    const mapped = gradientStep(lambda);
    let residual = 0;
    for (let i = 0; i < m; i++) residual = Math.max(residual, L * Math.abs(mapped[i]! - lambda[i]!));
    record(ctx, primalOf(lambda), residual);
    if (residual <= options.tol) return { converged: true };
  }
  return { converged: false };
}

// Goldfarb & Idnani's dual active-set method (1983), specialized to the identity Hessian: start at
// the unconstrained minimizer x, add the most violated constraint, and move along its normal with
// the active constraints held tight (z = a_p - N N^+ a_p), dropping an active constraint whenever
// its multiplier would turn negative. Every step stays dual feasible; it ends exactly, in finitely
// many steps — the method quadprog implements.
function goldfarbIdnani(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const y = Float64Array.from(x);
  const active: number[] = [];
  const lambda = new Float64Array(rows.length);
  record(ctx, y, violation(rows, y));
  const budget = Math.max(options.maxit, 1) * Math.max(rows.length, 1);
  for (let steps = 0; steps < budget;) {
    let p = -1;
    let worst = options.tol;
    rows.forEach(({ a, b }, i) => {
      const r = dotv(a, y) - b;
      if (r > worst && !active.includes(i)) [p, worst] = [i, r];
    });
    if (p < 0) return { converged: true, notes: [`${active.length} active constraint${active.length === 1 ? "" : "s"} at the end`] };
    const ap = rows[p]!.a;
    for (;;) {
      steps++;
      // u = (N'N)^{-1} N'a_p, z = a_p - N u
      const k = active.length;
      const u = new Float64Array(k);
      if (k > 0) {
        const gram = new Float64Array(k * k);
        const rhs = new Float64Array(k);
        for (let i = 0; i < k; i++) {
          rhs[i] = dotv(rows[active[i]!]!.a, ap);
          for (let j = 0; j < k; j++) gram[i * k + j] = dotv(rows[active[i]!]!.a, rows[active[j]!]!.a);
        }
        if (!trySolveDenseSystem(gram, k, rhs, u)) return { converged: false, notes: ["dependent active set"] };
      }
      const z = Float64Array.from(ap);
      active.forEach((i, c) => {
        for (let j = 0; j < n; j++) z[j]! -= u[c]! * rows[i]!.a[j]!;
      });
      const zz = dotv(z, z);
      // the full step makes p tight; the partial step stops where an active multiplier hits zero
      const full = zz > 1e-12 ? (dotv(ap, y) - rows[p]!.b) / zz : Infinity;
      let partial = Infinity;
      let blocking = -1;
      active.forEach((i, c) => {
        if (u[c]! > 1e-12 && lambda[i]! / u[c]! < partial) [partial, blocking] = [lambda[i]! / u[c]!, c];
      });
      const t = Math.min(full, partial);
      if (!Number.isFinite(t)) return { converged: false, notes: ["the region is empty"] };
      for (let j = 0; j < n; j++) y[j]! -= t * z[j]!;
      active.forEach((i, c) => (lambda[i] = Math.max(0, lambda[i]! - t * u[c]!)));
      lambda[p]! += t;
      record(ctx, y, violation(rows, y));
      if (full <= partial) {
        active.push(p);
        break;
      }
      lambda[active[blocking]!] = 0;
      active.splice(blocking, 1);
      if (steps >= budget) return { converged: false };
    }
  }
  return { converged: false };
}

// Douglas–Rachford in Pierra's product space (1984): one copy z_i of the point per half-plane,
// reflected through the diagonal and through its own half-plane; the shadow y = mean(z_i) is the
// output. A feasibility method like the sweeps (Borwein, Tam, Aragón Artacho and others study it
// for nonconvex feasibility too); from inside, every z_i stays at x.
function douglasRachford(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const m = rows.length;
  const copies = rows.map(() => Float64Array.from(x));
  const y = Float64Array.from(x);
  const reflected = new Float64Array(n);
  record(ctx, y, violation(rows, y));
  for (let k = 0; k < options.maxit; k++) {
    if (violation(rows, y) <= options.tol) return { converged: true };
    copies.forEach((z, i) => {
      // z_i += P_i(2y - z_i) - y
      for (let j = 0; j < n; j++) reflected[j] = 2 * y[j]! - z[j]!;
      relaxedStep(rows[i]!, reflected, 1);
      for (let j = 0; j < n; j++) z[j]! += reflected[j]! - y[j]!;
    });
    y.fill(0);
    for (const z of copies) for (let j = 0; j < n; j++) y[j]! += z[j]! / m;
    record(ctx, y, violation(rows, y));
  }
  return { converged: violation(rows, y) <= options.tol };
}

/** argmin ||y - x||^2/2 + rho/2 sum_i max(0, a_i y - b_i + s_i)^2, by damped active-set Newton (see penalty). */
function shiftedPenaltyArgmin(rows: readonly Row[], n: number, x: Float64Array, rho: number, shift: Float64Array, start: Float64Array): Float64Array | null {
  const objective = (w: ArrayLike<number>) => 0.5 * dist(w, x) ** 2 + 0.5 * rho * rows.reduce((sum, { a, b }, i) => sum + Math.max(0, dotv(a, w) - b + shift[i]!) ** 2, 0);
  let y = Float64Array.from(start);
  let previous = "";
  for (let k = 0; k < 100; k++) {
    const active = rows.flatMap(({ a, b }, i) => (dotv(a, y) - b + shift[i]! > 0 ? [i] : []));
    const key = active.join(",");
    if (key === previous) return y;
    const M = new Float64Array(n * n);
    const rhs = Float64Array.from(x);
    for (let j = 0; j < n; j++) M[j * n + j] = 1;
    for (const i of active) {
      const { a, b } = rows[i]!;
      for (let p = 0; p < n; p++) {
        rhs[p]! += rho * (b - shift[i]!) * a[p]!;
        for (let q = 0; q < n; q++) M[p * n + q]! += rho * a[p]! * a[q]!;
      }
    }
    const next = new Float64Array(n);
    if (!trySolveDenseSystem(M, n, rhs, next)) return null;
    // the Newton point minimizes this piece's quadratic; if it lies on the same piece it is the argmin
    if (rows.every(({ a, b }, i) => dotv(a, next) - b + shift[i]! > 0 === active.includes(i))) return next;
    const now = objective(y);
    let t = 1;
    let candidate = next;
    while (t > 1e-10 && objective(candidate) > now - 1e-12 * Math.abs(now)) {
      t /= 2;
      candidate = Float64Array.from(y, (v, j) => v + t * (next[j]! - v));
    }
    if (t <= 1e-10) return y;
    previous = t === 1 ? key : "";
    y = candidate;
  }
  return y;
}

// The augmented Lagrangian method (Hestenes 1969, Powell 1969, Rockafellar 1973): each outer step
// minimizes the shifted quadratic penalty exactly, then moves the multipliers by
// l <- max(0, l + rho (Ay - b)). Unlike the plain penalty it reaches the exact projection at a fixed
// rho. The Lagrangian-dual training of Fioretto et al. (2020) and PDL (Park & Van Hentenryck 2023)
// run this outer loop over a network instead of an exact inner solve.
function augLagrangian(ctx: Context): Outcome {
  const { rows, n, x, options } = ctx;
  const { rho } = options;
  const lambda = new Float64Array(rows.length);
  let y: Float64Array<ArrayBufferLike> = Float64Array.from(x);
  record(ctx, y, 0);
  for (let k = 0; k < options.maxit; k++) {
    const next = shiftedPenaltyArgmin(
      rows,
      n,
      x,
      rho,
      Float64Array.from(lambda, (l) => l / rho),
      y,
    );
    if (!next) return { converged: false };
    y = next;
    let change = 0;
    rows.forEach(({ a, b }, i) => {
      const updated = Math.max(0, lambda[i]! + rho * (dotv(a, y) - b));
      change = Math.max(change, Math.abs(updated - lambda[i]!));
      lambda[i] = updated;
    });
    record(ctx, y, change);
    if (change <= options.tol && violation(rows, y) <= options.tol) return { converged: true };
  }
  return { converged: false };
}

const MEASURE: Record<ProjectionMethod, string> = {
  euclidean: "Dist*",
  alternating: "Viol",
  kaczmarz: "Resid",
  dykstra: "dCorr",
  admm: "Resid",
  frankWolfe: "FW gap",
  barrier: "mu",
  dc3: "|grad|",
  radial: "Gauge",
  bisection: "Bracket",
  gauge: "|z|inf",
  vertexSoftmax: "Entropy",
  haugazeau: "Resid",
  hildreth: "dLambda",
  dualAscent: "dLambda",
  kktNewton: "|F|",
  awayFrankWolfe: "FW gap",
  wolfeMinNorm: "Gap",
  cimmino: "Viol",
  randomKaczmarz: "Viol",
  skm: "Resid",
  safetyLayer: "Resid",
  penalty: "Viol",
  pdhg: "Resid",
  fistaDual: "|G|",
  goldfarbIdnani: "Viol",
  douglasRachford: "Viol",
  augLagrangian: "dLambda",
};

/** The size of the region around its vertices (or the input), for the scale-dependent knobs. */
function regionScale(options: ProjectionOptions): number {
  const points = options.vertices.length > 0 ? options.vertices : [options.point];
  let extent = 0;
  for (let j = 0; j < options.point.length; j++) {
    const values = points.map((p) => p[j]!);
    extent = Math.max(extent, Math.max(...values) - Math.min(...values));
  }
  return Math.max(extent / 2, 1);
}

export function project(constraints: readonly Constraint[], options: ProjectionOptions): SolverResult {
  const n = options.point.length;
  const rows = normalizedRows(constraints, n);
  const x = Float64Array.from(options.point);
  const trace = new NumericTrace(n, MEASURE[options.method], Math.min(Math.max(options.maxit, 1) * Math.max(rows.length, 1) + 2, MAX_ITERATIONS), "Dist");
  let interiorCache: ReturnType<typeof interiorPointOf> | undefined;
  const resolveInterior = () =>
    interiorCache === undefined ? (interiorCache = interiorPointOf(constraints, options.vertices, options.interior, options.interiorPoint, options.anchors ?? options.vertices)) : interiorCache;
  const interior = () => resolveInterior()?.point ?? null;
  const interiorKind = () => resolveInterior()?.kind ?? "chebyshev";
  const ctx: Context = { rows, n, x, options, trace, interior, interiorKind };
  const scale = regionScale(options);
  const run: Record<ProjectionMethod, () => Outcome> = {
    euclidean: () => euclidean(ctx),
    alternating: () => alternating(ctx),
    kaczmarz: () => kaczmarz(ctx),
    dykstra: () => dykstra(ctx),
    admm: () => admm(ctx),
    frankWolfe: () => frankWolfe(ctx),
    barrier: () => barrier(ctx, scale),
    dc3: () => dc3(ctx),
    radial: () => radial(ctx),
    bisection: () => bisection(ctx),
    gauge: () => gauge(ctx, scale),
    vertexSoftmax: () => vertexSoftmax(ctx, scale),
    haugazeau: () => haugazeau(ctx),
    hildreth: () => hildreth(ctx),
    dualAscent: () => dualAscent(ctx),
    kktNewton: () => kktNewton(ctx),
    awayFrankWolfe: () => awayFrankWolfe(ctx),
    wolfeMinNorm: () => wolfeMinNorm(ctx),
    cimmino: () => cimmino(ctx),
    randomKaczmarz: () => randomKaczmarz(ctx),
    skm: () => skm(ctx),
    safetyLayer: () => safetyLayer(ctx),
    penalty: () => penalty(ctx),
    pdhg: () => pdhg(ctx),
    fistaDual: () => fistaDual(ctx),
    goldfarbIdnani: () => goldfarbIdnani(ctx),
    douglasRachford: () => douglasRachford(ctx),
    augLagrangian: () => augLagrangian(ctx),
  };
  const { converged, notes = [] } =
    NEEDS_BOUNDED.has(options.method) && options.vertices.length === 0 ? { converged: false, notes: ["this method needs a bounded region's vertices"] } : run[options.method]();
  if (trace.count === 0) trace.record(x, 0, violation(rows, x), 0);
  const last = trace.pointAt(trace.count - 1);
  const finalViolation = violation(rows, last);
  // the label reads at display precision: a run stopped at tol can leave a violation of about tol
  const feasibleShown = (v: number) => v <= Math.max(options.tol, 1e-6);
  const summary = [
    ...notes,
    `x was ${feasibleShown(violation(rows, x)) ? "inside" : "outside"} the region; output is ${feasibleShown(finalViolation) ? "feasible" : `infeasible (violation ${finalViolation.toExponential(1)})`}`,
    `||y - x|| = ${dist(last, x).toFixed(4)}`,
  ];
  // one section is shown as a virtual list with only its footer under it, so the notes lead the footer
  // there is no LP optimum here: a converged run reached its own fixed point, which for some maps is not the projection
  return trace.result(trace.footerOf({ converged, lead: "Stopped", before: summary.join("\n") }).replace("Converged to optimal solution", "Converged"));
}
