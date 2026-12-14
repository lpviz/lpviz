// The /projection documentation pages in nav and reading order, rendered by ../render.ts exactly
// like the LP pages: the overview, then one article per family of methods, which are the app's
// buttons. Each method has its own section, anchored by its id in the method select.
import type { DocsPage } from "../pages";

const page = (slug: string, nav: string, pager: string, title: string, description: string): DocsPage => ({
  slug,
  nav,
  pager,
  description,
  og: { title, description },
  twitter: { title: `${title} — lpviz`, description },
  schema: { name: title, description },
});

export const PROJECTION_DOCS_PAGES: readonly DocsPage[] = [
  {
    ...page(
      "index",
      "Docs",
      "Projection docs overview",
      "lpviz projection — Visualize Projections onto Polyhedra",
      "Drag a point anywhere and watch 28 ways of mapping it into a polygon: the exact Euclidean projection, alternating projections, and the feasibility layers of hard-constrained neural networks.",
    ),
    title: "lpviz projection docs — Visualize Projections onto Polyhedra",
  },
  page(
    "exact",
    "Exact",
    "Exact projections",
    "Exact Euclidean Projection, Visualized",
    "Thirteen ways to compute the nearest point of a polyhedron: face enumeration, Dykstra, Hildreth, Haugazeau, ADMM (Π-net), dual ascent, semismooth KKT Newton (KKT-Hardnet), Goldfarb–Idnani, PDHG, FISTA on the dual, Frank–Wolfe and its away-step variant, and Wolfe's minimum-norm point.",
  ),
  page(
    "sweeps",
    "Sweeps",
    "Projection sweeps",
    "Alternating Projections and Kaczmarz, Visualized",
    "Feasibility by projecting onto one half-plane at a time: POCS, the Agmon–Motzkin–Schoenberg relaxation, Cimmino's simultaneous method, randomized Kaczmarz, sampling Kaczmarz–Motzkin and product-space Douglas–Rachford.",
  ),
  page(
    "correction",
    "Correction",
    "Correction layers",
    "Constraint Correction Layers, Visualized",
    "The cheap corrections hard-constrained neural networks use instead of a projection: DC3's gradient steps, the safety layer of Dalal et al., the quadratic penalty of soft constraints, and the augmented Lagrangian.",
  ),
  page(
    "ray",
    "Ray",
    "Ray methods",
    "Radial Projection (RAYEN) and Bisection, Visualized",
    "Feasibility by shooting a ray from an interior point: RAYEN's closed form and Homeomorphic Projection's bisection, with the Chebyshev center, analytic center, centroid or a dragged point as the origin.",
  ),
  page(
    "interior",
    "Interior",
    "Interior maps",
    "Barrier, Gauge and Softmax Maps into a Polytope, Visualized",
    "Maps that always land inside the region and move interior points too: the log-barrier projection, LOOP-LC's gauge map from the unit box, and the softmax-over-vertices parametrization.",
  ),
];
