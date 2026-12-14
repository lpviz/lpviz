import { centroid } from "@lpviz/math/polygon";
import { mulberry32, type Rng } from "@lpviz/math/random";
import type { Vec } from "@lpviz/math/types";
import { IS_PROJECTION_SITE } from "@/app/site";
import { randomConvexPolygon, randomObjective } from "./randomPolygon";

export type GalleryProblem = {
  id: string;
  name: string;
  vertices: Vec[];
  interiorPoint: Vec;
  /** the LP objective; null for a projection preset */
  objectiveVector: Vec | null;
  /** the point to project, for a projection preset */
  point?: Vec;
  isRandom?: boolean;
};

const RANDOM_POLYGON_MIN_VERTICES = 3;
const RANDOM_POLYGON_MAX_VERTICES = 50;
const DEFAULT_RANDOM_POLYGON_VERTICES = 10;
// Typed into the vertex prompt, asks for a random count each time
const RANDOM_VERTEX_COUNT_INPUT = "-1";
const RANDOM_POLYGON_PREVIEW_SEED = 0x5eed64;

const regularPolygon = (count: number, radiusX: number, radiusY: number): Vec[] =>
  Array.from({ length: count }, (_, index) => {
    const angle = (index * 2 * Math.PI) / count;
    return [radiusX * Math.cos(angle), radiusY * Math.sin(angle)];
  });

function createRandomConvexPolygonProblem(count: number, rng: Rng = Math.random): GalleryProblem {
  const vertices = randomConvexPolygon(count, rng);
  return { id: "random-convex-polygon", name: "Random", vertices, interiorPoint: centroid(vertices), ...forSite(vertices, randomObjective(rng)) };
}

/** A random shape's objective on the LP site; on /projection, a point outside instead, off in that direction past the farthest vertex. */
export function forSite(vertices: Vec[], direction: Vec): Pick<GalleryProblem, "objectiveVector" | "point"> {
  if (!IS_PROJECTION_SITE) return { objectiveVector: direction };
  const center = centroid(vertices);
  const length = Math.hypot(direction[0], direction[1]) || 1;
  const reach = Math.max(...vertices.map((v) => Math.hypot(v[0] - center[0], v[1] - center[1]))) * 1.6;
  return { objectiveVector: null, point: [center[0] + (direction[0] / length) * reach, center[1] + (direction[1] / length) * reach] };
}

const randomVertexCount = (rng: Rng): number => RANDOM_POLYGON_MIN_VERTICES + Math.floor(rng() * (RANDOM_POLYGON_MAX_VERTICES - RANDOM_POLYGON_MIN_VERTICES + 1));

// The prompt offers the previous answer as its default, so once a vertex
// count is chosen, Random Convex → Enter → Random Convex → Enter keeps
// drawing fresh regions of that size without retyping it — and remembering
// "-1" the same way keeps drawing regions of a fresh random size.
let lastVertexCountInput = String(DEFAULT_RANDOM_POLYGON_VERTICES);

export function requestRandomConvexPolygonProblem(): GalleryProblem | null {
  const input = window.prompt(`Number of vertices (${RANDOM_POLYGON_MIN_VERTICES}-${RANDOM_POLYGON_MAX_VERTICES}, or ${RANDOM_VERTEX_COUNT_INPUT} for random):`, lastVertexCountInput);
  if (input === null) return null;
  const trimmed = input.trim();
  const wantsRandomCount = trimmed === RANDOM_VERTEX_COUNT_INPUT;
  const count = wantsRandomCount ? randomVertexCount(Math.random) : Number.parseInt(trimmed, 10);
  if (count < RANDOM_POLYGON_MIN_VERTICES || count > RANDOM_POLYGON_MAX_VERTICES || (!wantsRandomCount && String(count) !== trimmed)) {
    window.alert(`Vertex count must be an integer between ${RANDOM_POLYGON_MIN_VERTICES} and ${RANDOM_POLYGON_MAX_VERTICES}, or ${RANDOM_VERTEX_COUNT_INPUT} for a random count.`);
    return null;
  }
  lastVertexCountInput = trimmed;
  return createRandomConvexPolygonProblem(count);
}

const LP_GALLERY_PROBLEMS: GalleryProblem[] = [
  {
    id: "pentagon",
    name: "Pentagon",
    vertices: [
      [-8, -5],
      [-9, 4],
      [-2, 9],
      [7, 5],
      [8, -4],
    ],
    interiorPoint: [-1, 1],
    objectiveVector: [7, 3],
  },
  {
    id: "corridor",
    name: "Hexagon",
    vertices: [
      [-12, -3],
      [-8, 5],
      [4, 6],
      [12, 1],
      [9, -5],
      [-4, -6],
    ],
    interiorPoint: [0, 0],
    objectiveVector: [9, 2],
  },
  {
    id: "wide-box",
    name: "Rectangle",
    vertices: [
      [-14, -4],
      [-14, 4],
      [14, 4],
      [14, -4],
    ],
    interiorPoint: [0, 0],
    objectiveVector: [3, 7],
  },
  {
    id: "needle",
    name: "Needle",
    vertices: [
      [-30, -0.35],
      [-30, 0.35],
      [30, 0.35],
      [30, -0.35],
    ],
    interiorPoint: [0, 0],
    objectiveVector: [10, 0.1],
  },
  { ...createRandomConvexPolygonProblem(DEFAULT_RANDOM_POLYGON_VERTICES, mulberry32(RANDOM_POLYGON_PREVIEW_SEED)), isRandom: true },
  {
    id: "slanted-strip",
    name: "Slanted Strip",
    vertices: [
      [-24, -8],
      [-23, -6],
      [24, 8],
      [23, 6],
    ],
    interiorPoint: [0, 0],
    objectiveVector: [8, 6],
  },
  { id: "many-facets", name: "Many Facets", vertices: regularPolygon(28, 12, 10), interiorPoint: [0, 0], objectiveVector: [5, 7] },
  { id: "flat-many", name: "Flat Facets", vertices: regularPolygon(32, 24, 2.2), interiorPoint: [0, 0], objectiveVector: [9, 1] },
  {
    id: "tight-corner",
    name: "Tight Corner",
    vertices: [
      [-10, -6],
      [-10, 6],
      [2, 6],
      [9, 0.25],
      [9.25, -0.25],
      [2, -6],
    ],
    interiorPoint: [-1, 0],
    objectiveVector: [10, 0.2],
  },
];

// /projection's presets: a region and a point to project, each picked to show something the methods
// disagree on (a corner's normal cone, the zig-zag of sweeps in a thin wedge, a sliver's slow
// convergence, an acute vertex, a near-circle).
const PROJECTION_GALLERY_PROBLEMS: GalleryProblem[] = [
  {
    id: "proj-square",
    name: "Corner",
    vertices: [
      [-6, -6],
      [6, -6],
      [6, 6],
      [-6, 6],
    ],
    interiorPoint: [0, 0],
    objectiveVector: null,
    point: [13, 10],
  },
  {
    id: "proj-triangle",
    name: "Triangle",
    vertices: [
      [-9, -6],
      [10, -6],
      [-1, 9],
    ],
    interiorPoint: [0, -1],
    objectiveVector: null,
    point: [9, 6],
  },
  {
    id: "proj-wedge",
    name: "Thin Wedge",
    vertices: [
      [-12, 0],
      [14, 2.5],
      [14, -2.5],
    ],
    interiorPoint: [6, 0],
    objectiveVector: null,
    point: [-20, 1.5],
  },
  {
    id: "proj-sliver",
    name: "Sliver",
    vertices: [
      [-24, -8],
      [-23, -6],
      [24, 8],
      [23, 6],
    ],
    interiorPoint: [0, 0],
    objectiveVector: null,
    point: [30, 1],
  },
  { ...createRandomConvexPolygonProblem(DEFAULT_RANDOM_POLYGON_VERTICES, mulberry32(RANDOM_POLYGON_PREVIEW_SEED)), isRandom: true },
  {
    id: "proj-sharp",
    name: "Sharp Vertex",
    vertices: [
      [-10, -6],
      [-10, 6],
      [2, 6],
      [9, 0.25],
      [9.25, -0.25],
      [2, -6],
    ],
    interiorPoint: [-1, 0],
    objectiveVector: null,
    point: [15, 2],
  },
  { id: "proj-circle", name: "Near-Circle", vertices: regularPolygon(28, 10, 8), interiorPoint: [0, 0], objectiveVector: null, point: [14, 10] },
  { id: "proj-flat", name: "Flat Facets", vertices: regularPolygon(32, 24, 2.2), interiorPoint: [0, 0], objectiveVector: null, point: [5, 9] },
];

export const GALLERY_PROBLEMS: GalleryProblem[] = IS_PROJECTION_SITE ? PROJECTION_GALLERY_PROBLEMS : LP_GALLERY_PROBLEMS;
