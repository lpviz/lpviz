import { DEFAULT_REPLAY_DURATION_MS } from "@/features/solver/replayDuration";
import { INDEX_ORDERS, type IndexOrder } from "@lpviz/solver-engine/crissCross";
import type { QueryPoint } from "@lpviz/solver-engine/cuttingPlane";
import { INTERIOR_POINTS, type InteriorPointKind, PROJECTION_METHODS, type ProjectionMethod } from "@lpviz/solver-engine/projection";
import { ENTERING_RULES, type EnteringRule, LEAVING_RULES, type LeavingRule } from "@lpviz/solver-engine/simplex";

// Index order is the share link's wire identity (compactUrl): only ever append.
export const SOLVER_MODES = ["central", "ipm", "simplex", "pdhg", "ellipsoid", "activeSet", "projection"] as const;
export type SolverMode = (typeof SOLVER_MODES)[number];

export const SOLVER_LABELS: Record<SolverMode, string> = {
  central: "Central Path",
  ipm: "IPM",
  simplex: "Simplex",
  pdhg: "PDHG",
  ellipsoid: "Query-Point",
  activeSet: "Active-Set",
  projection: "Projection",
};

// Which point of the localizing set the ellipsoid mode queries next: "ellipsoid" is the ellipsoid
// method proper, the rest localize with a polyhedron of cuts (see @lpviz/solver-engine/cuttingPlane),
// "lpOptimum" being constraint generation. Appended only: a link carries the index.
const QUERY_POINTS = ["ellipsoid", "chebyshev", "analytic", "volumetric", "lpOptimum"] as const satisfies readonly ("ellipsoid" | QueryPoint)[];
export type EllipsoidQueryPoint = (typeof QUERY_POINTS)[number];

// Which interior method the IPM mode runs: Mehrotra's predictor–corrector, HALO-LP (see
// @lpviz/solver-engine/halo), or the primal method before them, Karmarkar's projective method
// (see karmarkar). Appended only: a link carries the index.
const IPM_METHODS = ["mpc", "halo", "karmarkar"] as const;
export type IpmMethod = (typeof IPM_METHODS)[number];

// Which first-order splitting the PDHG mode runs: PDHG itself (with H-PDLP behind its own box), SCS's
// ADMM on the homogeneous embedding, or HPR-LP's Halpern Peaceman–Rachford (see @lpviz/solver-engine/scs
// and hpr). Appended only: a link carries the index.
const PDHG_METHODS = ["pdhg", "scs", "hpr"] as const;
export type PdhgMethod = (typeof PDHG_METHODS)[number];

// Which active-set method the Active-Set mode runs (see @lpviz/solver-engine/pdas, crissCross, seidel and megiddo).
const ACTIVE_SET_METHODS = ["pdas", "crissCross", "seidel", "megiddo"] as const;
export type ActiveSetMethod = (typeof ACTIVE_SET_METHODS)[number];

// /projection's sidebar buttons: families of methods, each with its own method select (the first is
// the one a button picks). Every method is in exactly one family.
export const PROJECTION_GROUPS = [
  {
    id: "exact",
    label: "Exact",
    methods: ["euclidean", "dykstra", "hildreth", "haugazeau", "admm", "dualAscent", "kktNewton", "goldfarbIdnani", "pdhg", "fistaDual", "frankWolfe", "awayFrankWolfe", "wolfeMinNorm"],
  },
  { id: "sweeps", label: "Sweeps", methods: ["alternating", "kaczmarz", "cimmino", "randomKaczmarz", "skm", "douglasRachford"] },
  { id: "correction", label: "Correction", methods: ["dc3", "safetyLayer", "penalty", "augLagrangian"] },
  { id: "ray", label: "Ray", methods: ["radial", "bisection"] },
  { id: "interior", label: "Interior", methods: ["barrier", "gauge", "vertexSoftmax"] },
] as const satisfies readonly { id: string; label: string; methods: readonly ProjectionMethod[] }[];

export const projectionGroupOf = (method: ProjectionMethod) => PROJECTION_GROUPS.find((g) => (g.methods as readonly ProjectionMethod[]).includes(method))!;

export type SolverSettings = {
  alphaMax: number;
  correctorThreshold: number;
  maxitIPM: number;
  ipmMethod: IpmMethod;
  haloRhoN: number;
  haloHomogeneous: boolean;
  ipmHomogeneous: boolean;
  simplexDualMode: boolean;
  simplexEnteringRule: EnteringRule;
  simplexLeavingRule: LeavingRule;
  pdhgMethod: PdhgMethod;
  pdhgEta: number;
  pdhgTau: number;
  maxitPDHG: number;
  pdhgIneqMode: boolean;
  pdhgHalpernMode: boolean;
  pdhgHsd: boolean;
  pdhgHsdNu: number;
  pdhgHsdAdaptiveWeight: boolean;
  pdhgColorByBasis: boolean;
  centralPathIter: number;
  maxitEllipsoid: number;
  ellipsoidDeepCuts: boolean;
  ellipsoidRayShoot: boolean;
  ellipsoidQueryPoint: EllipsoidQueryPoint;
  ellipsoidInitialScale: number;
  activeSetMethod: ActiveSetMethod;
  activeSetRho: number;
  activeSetDelta: number;
  activeSetShrinkWeights: boolean;
  activeSetIdentify: boolean;
  activeSetSeed: number;
  activeSetIndexOrder: IndexOrder;
  maxitActiveSet: number;
  projectionMethod: ProjectionMethod;
  projectionRelax: number;
  projectionInterior: InteriorPointKind;
  projectionMu: number;
  projectionRho: number;
  maxitProjection: number;
  objectiveAngleStep: number;
  objectiveRotationSpeed: number;
  // Total wall-clock length of an "Animate" replay: the replay maps elapsed time onto the whole
  // iterate path (see replayController). Adjusted with the +/- keys.
  replayDurationMs: number;
};

export type SolverSettingUpdater = <K extends keyof SolverSettings>(key: K, value: SolverSettings[K]) => void;

/** The settings a `<select>` chooses from a vocabulary. */
export type SelectSettingKey = { [K in keyof SolverSettings]: SolverSettings[K] extends string ? K : never }[keyof SolverSettings];
/** The numeric settings. */
export type NumberSettingKey = { [K in keyof SolverSettings]: SolverSettings[K] extends number ? K : never }[keyof SolverSettings];
/** A slider's range, as its min, max and step attributes (strings, exactly as the panel writes them). */
export type SliderRange = readonly [min: string, max: string, step: string];

// how a setting travels in a share link: its slot is its identity on the wire, so a slot never
// changes or is reused; a new shared setting takes the next free one
type SettingWire = { slot: number; codec: "bool" | "int" | { scaled: number } | { enumeration: readonly string[] } };

type SettingSpec<V> = {
  default: V;
  /** the solver whose panel shows it and whose links carry it; "global": every link; "local": never shared */
  owner: SolverMode | "global" | "local";
  /** a select's vocabulary in the panel's order (the wire's order is its codec's); a link's value must be one of them */
  values?: [V] extends [string] ? readonly V[] : never;
  /** a slider setting's range */
  range?: [V] extends [number] ? SliderRange : never;
  /** absent for a setting that links do not carry */
  wire?: SettingWire;
  /** its key in a link from before the compact codec (see legacyLink) */
  legacyKey?: string;
};

// Every solver setting in one place: its default, who owns it, and how it is shared. The share
// codec, the legacy link reader and the per-solver link contents all derive from this table, so
// adding a setting is one entry here (plus its control in the panel).
const SOLVER_SETTING_SPECS: { [K in keyof SolverSettings]: SettingSpec<SolverSettings[K]> } = {
  alphaMax: { default: 0.1, owner: "ipm", range: ["0.001", "1", "0.001"], wire: { slot: 0, codec: { scaled: 1e4 } }, legacyKey: "a" },
  correctorThreshold: { default: 0.9, owner: "ipm", range: ["0.001", "0.999", "0.001"], wire: { slot: 1, codec: { scaled: 1e4 } }, legacyKey: "f" },
  maxitIPM: { default: 1000, owner: "ipm", wire: { slot: 2, codec: "int" }, legacyKey: "i" },
  // HALO-LP takes Newton steps on the homogeneous embedding with shifted NCP functions; Karmarkar steps
  // along the Dikin ellipsoid (slot 28 never shipped as anything else)
  ipmMethod: { default: "mpc", owner: "ipm", values: IPM_METHODS, wire: { slot: 28, codec: { enumeration: IPM_METHODS } } },
  haloRhoN: { default: 0.01, owner: "ipm", range: ["0.001", "1", "0.001"], wire: { slot: 29, codec: { scaled: 1e4 } } },
  // unchecked: no homogeneous embedding, which is ODYN on the LP
  haloHomogeneous: { default: true, owner: "ipm", wire: { slot: 30, codec: "bool" } },
  // the predictor–corrector on the homogeneous self-dual embedding; off keeps older links' paths
  ipmHomogeneous: { default: false, owner: "ipm", wire: { slot: 31, codec: "bool" } },
  simplexDualMode: { default: false, owner: "simplex", wire: { slot: 3, codec: "bool" }, legacyKey: "d" },
  // the pivot rules have no slot yet: a link does not carry them (a codec bump, to be its own decision)
  simplexEnteringRule: { default: "first", owner: "simplex", values: ENTERING_RULES, legacyKey: "E" },
  simplexLeavingRule: { default: "first", owner: "simplex", values: LEAVING_RULES, legacyKey: "L" },
  pdhgMethod: { default: "pdhg", owner: "pdhg", values: PDHG_METHODS, wire: { slot: 33, codec: { enumeration: PDHG_METHODS } } },
  pdhgEta: { default: 0.25, owner: "pdhg", range: ["0.001", "0.750", "0.001"], wire: { slot: 4, codec: { scaled: 1e4 } }, legacyKey: "e" },
  pdhgTau: { default: 0.25, owner: "pdhg", range: ["0.001", "0.750", "0.001"], wire: { slot: 5, codec: { scaled: 1e4 } }, legacyKey: "t" },
  maxitPDHG: { default: 1000, owner: "pdhg", wire: { slot: 6, codec: "int" }, legacyKey: "p" },
  pdhgIneqMode: { default: true, owner: "pdhg", wire: { slot: 7, codec: "bool" }, legacyKey: "m" },
  pdhgHalpernMode: { default: false, owner: "pdhg", wire: { slot: 8, codec: "bool" }, legacyKey: "j" },
  pdhgColorByBasis: { default: false, owner: "pdhg", wire: { slot: 9, codec: "bool" }, legacyKey: "h" },
  // H-PDLP: the homogeneous self-dual embedding with its own Halpern scheme, on PDHG's eta and tau
  pdhgHsd: { default: false, owner: "pdhg", wire: { slot: 25, codec: "bool" } },
  pdhgHsdNu: { default: 0.998, owner: "pdhg", range: ["0.010", "0.999", "0.001"], wire: { slot: 26, codec: { scaled: 1e4 } } },
  pdhgHsdAdaptiveWeight: { default: false, owner: "pdhg", wire: { slot: 27, codec: "bool" } },
  centralPathIter: { default: 75, owner: "central", range: ["2", "100", "1"], wire: { slot: 10, codec: "int" }, legacyKey: "c" },
  maxitEllipsoid: { default: 500, owner: "ellipsoid", wire: { slot: 11, codec: "int" }, legacyKey: "n" },
  ellipsoidDeepCuts: { default: true, owner: "ellipsoid", wire: { slot: 12, codec: "bool" }, legacyKey: "u" },
  ellipsoidRayShoot: { default: true, owner: "ellipsoid", wire: { slot: 13, codec: "bool" }, legacyKey: "z" },
  // every lowercase legacy letter is taken; uppercase never collides with them
  ellipsoidQueryPoint: { default: "ellipsoid", owner: "ellipsoid", values: QUERY_POINTS, wire: { slot: 14, codec: { enumeration: QUERY_POINTS } }, legacyKey: "Q" },
  ellipsoidInitialScale: { default: 1.5, owner: "ellipsoid", range: ["1.05", "4", "0.05"], wire: { slot: 15, codec: { scaled: 1e4 } }, legacyKey: "w" },
  activeSetMethod: { default: "pdas", owner: "activeSet", values: ACTIVE_SET_METHODS, wire: { slot: 18, codec: { enumeration: ACTIVE_SET_METHODS } } },
  activeSetRho: { default: 0.3, owner: "activeSet", range: ["0.01", "3", "0.01"], wire: { slot: 19, codec: { scaled: 1e4 } } },
  maxitActiveSet: { default: 1000, owner: "activeSet", wire: { slot: 20, codec: "int" } },
  activeSetIndexOrder: { default: "first", owner: "activeSet", values: INDEX_ORDERS, wire: { slot: 21, codec: { enumeration: INDEX_ORDERS } } },
  activeSetDelta: { default: 0.3, owner: "activeSet", range: ["0.01", "3", "0.01"], wire: { slot: 22, codec: { scaled: 1e4 } } },
  activeSetShrinkWeights: { default: true, owner: "activeSet", wire: { slot: 23, codec: "bool" } },
  activeSetIdentify: { default: true, owner: "activeSet", wire: { slot: 24, codec: "bool" } },
  // Seidel's insertion order: the seed of its shuffle
  activeSetSeed: { default: 1, owner: "activeSet", range: ["1", "50", "1"], wire: { slot: 32, codec: "int" } },
  // /projection: the map that takes the start marker into the region (see @lpviz/solver-engine/projection)
  projectionMethod: { default: "euclidean", owner: "projection", values: PROJECTION_METHODS, wire: { slot: 34, codec: { enumeration: PROJECTION_METHODS } } },
  projectionRelax: { default: 1, owner: "projection", range: ["0.05", "1.95", "0.05"], wire: { slot: 35, codec: { scaled: 1e4 } } },
  projectionMu: { default: 0.01, owner: "projection", range: ["0.001", "0.5", "0.001"], wire: { slot: 36, codec: { scaled: 1e4 } } },
  projectionRho: { default: 1, owner: "projection", range: ["0.05", "10", "0.05"], wire: { slot: 37, codec: { scaled: 1e4 } } },
  // the ray and gauge methods' interior point; dragging its marker selects "dragged"
  projectionInterior: { default: "chebyshev", owner: "projection", values: INTERIOR_POINTS, wire: { slot: 39, codec: { enumeration: INTERIOR_POINTS } } },
  maxitProjection: { default: 200, owner: "projection", wire: { slot: 38, codec: "int" } },
  objectiveAngleStep: { default: 0.1, owner: "global", range: ["0.01", "0.5", "0.01"], wire: { slot: 16, codec: { scaled: 1e4 } }, legacyKey: "r" },
  objectiveRotationSpeed: { default: 1, owner: "global", range: ["0.2", "3", "0.1"], wire: { slot: 17, codec: { scaled: 1e4 } }, legacyKey: "q" },
  replayDurationMs: { default: DEFAULT_REPLAY_DURATION_MS, owner: "local" },
};

const SOLVER_SETTING_KEYS = Object.keys(SOLVER_SETTING_SPECS) as (keyof SolverSettings)[];

// exported so share links can omit any setting still at its default
export const DEFAULT_SOLVER_SETTINGS = Object.fromEntries(SOLVER_SETTING_KEYS.map((key) => [key, SOLVER_SETTING_SPECS[key].default])) as SolverSettings;

/** A slider setting's range. */
export function settingRange(key: NumberSettingKey): SliderRange {
  const { range } = SOLVER_SETTING_SPECS[key];
  if (!range) throw new Error(`${key} has no slider range`);
  return range;
}

/** A select's vocabulary, in the panel's order. */
export const settingValues = <K extends SelectSettingKey>(key: K): readonly SolverSettings[K][] => SOLVER_SETTING_SPECS[key].values as readonly SolverSettings[K][];

/**
 * Whether an untrusted value may be stored under `key`: one of a select's values, else the
 * default's shape (a finite number, a boolean). Anything else would blank a `<select>` or throw
 * inside the settings panel's store subscriber.
 */
export function isSettingValue<K extends keyof SolverSettings>(key: K, value: unknown): value is SolverSettings[K] {
  const { default: fallback, values } = SOLVER_SETTING_SPECS[key];
  if (values) return (values as readonly unknown[]).includes(value);
  return typeof fallback === "number" ? Number.isFinite(value) : typeof value === typeof fallback;
}

/** The settings a share link may carry (every one but the local replay length). */
export type ShareSettings = Partial<Omit<SolverSettings, "replayDurationMs">>;
export type SharedSettingKey = keyof ShareSettings;

const isShared = (key: keyof SolverSettings): key is SharedSettingKey => SOLVER_SETTING_SPECS[key].owner !== "local";

export const SHARED_SETTING_KEYS: readonly SharedSettingKey[] = SOLVER_SETTING_KEYS.filter(isShared);

/** The settings a link for `mode` carries: the global ones and the mode's own. */
export const sharedSettingKeys = (mode: SolverMode): SharedSettingKey[] => SHARED_SETTING_KEYS.filter((key) => [mode, "global"].includes(SOLVER_SETTING_SPECS[key].owner));

/** The shared settings on the wire, in slot order (so the index is the slot). */
export const WIRED_SETTINGS: readonly { key: SharedSettingKey; wire: SettingWire }[] = SHARED_SETTING_KEYS.flatMap((key) => {
  const { wire } = SOLVER_SETTING_SPECS[key];
  return wire ? [{ key, wire }] : [];
}).sort((a, b) => a.wire.slot - b.wire.slot);

/** The settings' keys in a link from before the compact codec. */
export const LEGACY_SETTING_KEYS: Record<string, string> = Object.fromEntries(
  SOLVER_SETTING_KEYS.flatMap((key) => {
    const { legacyKey } = SOLVER_SETTING_SPECS[key];
    return legacyKey ? [[key, legacyKey]] : [];
  }),
);
