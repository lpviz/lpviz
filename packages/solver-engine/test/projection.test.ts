import { describe, expect, test } from "bun:test";
import type { Constraint, Vec } from "@lpviz/math/types";
import { interiorPointOf, project, PROJECTION_METHODS, type ProjectionMethod } from "../src/projection";

// the unit square [0, 1]^2
const SQUARE: Constraint[] = [
  [1, 0, 1],
  [-1, 0, 0],
  [0, 1, 1],
  [0, -1, 0],
];
const VERTICES: Vec[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

const run = (method: ProjectionMethod, point: Vec, overrides = {}) => {
  const { iterates } = project(SQUARE, { method, point, vertices: VERTICES, maxit: 500, relax: 1, mu: 1e-4, rho: 1, tol: 1e-7, interior: "chebyshev" as const, ...overrides });
  const last = iterates.count - 1;
  return [iterates.points[last * 2]!, iterates.points[last * 2 + 1]!];
};

describe("projection", () => {
  test.each([
    "euclidean",
    "dykstra",
    "admm",
    "frankWolfe",
    "haugazeau",
    "hildreth",
    "dualAscent",
    "kktNewton",
    "awayFrankWolfe",
    "wolfeMinNorm",
    "goldfarbIdnani",
    "pdhg",
    "fistaDual",
    "augLagrangian",
  ] as const)("%s finds the Euclidean projection", (method) => {
    const [x, y] = run(method, [2, 0.5]);
    expect(x).toBeCloseTo(1, 4);
    expect(y).toBeCloseTo(0.5, 4);
    const [cx, cy] = run(method, [3, 2]);
    expect(cx).toBeCloseTo(1, 4);
    expect(cy).toBeCloseTo(1, 4);
  });

  test("radial and bisection stop where the ray from the center leaves the square", () => {
    for (const method of ["radial", "bisection"] as const) {
      const [x, y] = run(method, [2, 1]);
      expect(x).toBeCloseTo(1, 5);
      expect(y).toBeCloseTo(2 / 3, 5);
    }
  });

  test.each([
    "euclidean",
    "alternating",
    "kaczmarz",
    "dykstra",
    "radial",
    "bisection",
    "dc3",
    "haugazeau",
    "hildreth",
    "dualAscent",
    "kktNewton",
    "cimmino",
    "randomKaczmarz",
    "skm",
    "safetyLayer",
    "penalty",
    "goldfarbIdnani",
    "pdhg",
    "fistaDual",
    "douglasRachford",
    "augLagrangian",
  ] as const)("%s keeps an interior point", (method) => {
    const [x, y] = run(method, [0.3, 0.6]);
    expect(x).toBeCloseTo(0.3, 5);
    expect(y).toBeCloseTo(0.6, 5);
  });

  test("every method's output is in the square for a far point, except the unguaranteed ones", () => {
    for (const method of PROJECTION_METHODS) {
      if (method === "dc3" || method === "safetyLayer" || method === "penalty") continue;
      const [x, y] = run(method, [-4, 7]);
      expect(x).toBeGreaterThanOrEqual(-1e-4);
      expect(x).toBeLessThanOrEqual(1 + 1e-4);
      expect(y).toBeGreaterThanOrEqual(-1e-4);
      expect(y).toBeLessThanOrEqual(1 + 1e-4);
    }
  });

  test("the barrier and the gauge map move interior points", () => {
    expect(run("barrier", [0.9, 0.5], { mu: 0.05 })[0]).toBeLessThan(0.9);
    expect(run("gauge", [0.9, 0.5])[0]).not.toBeCloseTo(0.9, 3);
  });
});

describe("interior points", () => {
  test("each kind, with fallbacks to the Chebyshev center", () => {
    const at = (kind: "chebyshev" | "analytic" | "centroid" | "dragged", dragged?: Vec, vertices = VERTICES) => interiorPointOf(SQUARE, vertices, kind, dragged);
    for (const kind of ["chebyshev", "analytic", "centroid"] as const) {
      const p = at(kind)!;
      expect(p.kind).toBe(kind);
      expect(p.point[0]).toBeCloseTo(0.5, 6);
      expect(p.point[1]).toBeCloseTo(0.5, 6);
    }
    expect(Array.from(at("dragged", [0.2, 0.9])!.point)).toEqual([0.2, 0.9]);
    expect(at("dragged", [2, 2])!.kind).toBe("chebyshev");
    expect(at("analytic", undefined, [])!.kind).toBe("chebyshev");
  });

  test("radial shoots from the dragged point", () => {
    const [x, y] = run("radial", [2, 0.2], { interior: "dragged", interiorPoint: [0.5, 0.2] });
    expect(x).toBeCloseTo(1, 6);
    expect(y).toBeCloseTo(0.2, 6);
  });
});

// regressions from the method audit
describe("audit regressions", () => {
  const options = { vertices: [] as Vec[], maxit: 200, relax: 1, mu: 0.01, rho: 1, tol: 1e-8, interior: "chebyshev" as const };
  const last = (r: ReturnType<typeof project>) => Array.from(r.iterates.points.slice(-2));
  const footer = (r: ReturnType<typeof project>) => r.log[0]!.footer ?? "";
  const polygon = (V: Vec[]): Constraint[] =>
    V.map((p, i) => {
      const q = V[(i + 1) % V.length]!;
      const a = [q[1] - p[1], -(q[0] - p[0])] as const;
      return [a[0], a[1], a[0] * p[0] + a[1] * p[1]];
    });

  test("Dykstra does not report convergence while its corrections still drift", () => {
    const V: Vec[] = [
      [-1.8648631572723389, 0.11116445064544678],
      [-1.447092890739441, -1.8620693683624268],
      [0.4203958511352539, -1.3374738693237305],
      [1.1227116584777832, -1.130509853363037],
      [1.989323616027832, 1.5252618789672852],
      [0.7645643949508667, 1.6125054359436035],
      [-0.20203304290771484, 1.1576204299926758],
    ];
    const result = project(polygon(V), { ...options, vertices: V, method: "dykstra", point: [96.69039770960808, -82.33327865600586] });
    const [x, y] = last(result);
    const converged = footer(result).includes("Converged");
    // either it is right, or it says it stopped
    expect(converged ? Math.hypot(x! - 1.1227116584777832, y! + 1.130509853363037) : 0).toBeLessThan(1e-5);
  });

  test("dual ascent's step survives a drawing whose all-ones vector is an eigenvector", () => {
    const s = Math.SQRT1_2;
    const C: Constraint[] = [
      [s, -s, 0.1],
      [-s, s, 0.1],
      [s, s, 2],
      [-s, -s, 2],
      [s, -s, 0.1],
      [-s, s, 0.1],
      [s, -s, 0.1],
      [-s, s, 0.1],
    ];
    const [x, y] = last(project(C, { ...options, method: "dualAscent", point: [3, 0] }));
    expect(x).toBeCloseTo(1.4849242404917498, 5);
    expect(y).toBeCloseTo(1.34350288425444, 5);
  });

  test("on an open strip the interior point stays near the drawing", () => {
    const strip: Constraint[] = [
      [0, 1, 1],
      [0, -1, 1],
    ];
    const anchors: Vec[] = [
      [-2, 1],
      [2, 1],
      [2, -1],
      [-2, -1],
    ];
    const [x] = last(project(strip, { ...options, method: "radial", point: [0, 5], anchors }));
    expect(Math.abs(x!)).toBeLessThan(10);
  });

  test("DC3 never returns NaN; a diverging run says so", () => {
    const wedge: Constraint[] = [
      [1, 0.05, 0],
      [-1, 0.05, 0],
      [0.02, 1, 0],
      [-0.02, 1, 0],
    ];
    const result = project(wedge, { ...options, method: "dc3", relax: 1.9, point: [3, 50] });
    expect(last(result).every(Number.isFinite)).toBe(true);
  });

  test("the penalty solver converges at a large rho on a many-sided polygon", () => {
    const V: Vec[] = Array.from({ length: 12 }, (_, k) => [Math.cos((2 * Math.PI * k) / 12) * (1 + 0.3 * (k % 2)), Math.sin((2 * Math.PI * k) / 12)] as Vec);
    const hull = polygon(V.filter((_, k) => k % 2 === 1));
    const result = project(hull, { ...options, method: "penalty", rho: 1000, maxit: 500, point: [7, 3] });
    expect(footer(result)).toContain("Converged");
  });
});
