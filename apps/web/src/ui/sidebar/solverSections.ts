import { projectionGroupOf } from "@/features/solver/solverSettings";
import type { SolverMode, SolverSettings } from "@/features/solver/solverSettings";
import { checkboxRow, fixed, group, labeledSelect, maxitSlider, numberSlider, type SectionContext, type SettingControl, shownWhen } from "./solverSettingControls";

// The labels of each select's vocabulary (the settings table has the values); a Record turns a
// value without a label into a compile error.
const ENTERING_RULE_LABELS: Record<SolverSettings["simplexEnteringRule"], string> = { coeff: "Dantzig", first: "Bland (low)", last: "Bland (high)" };
const LEAVING_RULE_LABELS: Record<SolverSettings["simplexLeavingRule"], string> = { first: "Lowest index", last: "Highest index" };
const QUERY_POINT_LABELS: Record<SolverSettings["ellipsoidQueryPoint"], string> = {
  ellipsoid: "Ellipsoid",
  chebyshev: "Chebyshev",
  analytic: "Analytic",
  volumetric: "Volumetric",
  lpOptimum: "Constraint gen.",
};

const IPM_METHOD_LABELS: Record<SolverSettings["ipmMethod"], string> = { mpc: "Predictor–corrector", halo: "HALO-LP", karmarkar: "Karmarkar" };
const PDHG_METHOD_LABELS: Record<SolverSettings["pdhgMethod"], string> = { pdhg: "PDHG", scs: "SCS (ADMM)", hpr: "HPR-LP" };
const ACTIVE_SET_METHOD_LABELS: Record<SolverSettings["activeSetMethod"], string> = { pdas: "PDAS (proximal)", crissCross: "Criss-cross", seidel: "Seidel (incremental)", megiddo: "Megiddo (2D)" };
const INDEX_ORDER_LABELS: Record<SolverSettings["activeSetIndexOrder"], string> = { first: "Lowest first", last: "Highest first" };

export type SettingsSync = SettingControl["sync"];

// HALO-LP globalizes by line search, so the step knobs are hidden for it; Karmarkar takes αmax
// as its step fraction, and have no corrector and no embedding
const isPredictorCorrector = (settings: SolverSettings) => settings.ipmMethod === "mpc";
const isHalo = (settings: SolverSettings) => settings.ipmMethod === "halo";
const ipmSection = (ctx: SectionContext): SettingControl[] => [
  group("settings-inline-row", [labeledSelect(ctx, "ipmMethod", "Method:", IPM_METHOD_LABELS)]),
  shownWhen(numberSlider(ctx, { key: "alphaMax", label: "αmax (maximum step size ratio):" }), (settings) => !isHalo(settings)),
  shownWhen(numberSlider(ctx, { key: "correctorThreshold", label: "Corrector threshold:" }), isPredictorCorrector),
  shownWhen(numberSlider(ctx, { key: "haloRhoN", label: "ρₙ (NCP proximal weight):", format: fixed(3) }), isHalo),
  maxitSlider(ctx, "maxitSliderIPM", "maxitIPM"),
  // one "Homogeneous" box, bound to the active method's own setting: the predictor–corrector's
  // defaults off (its links and pictures predate it), HALO-LP's on (the paper's method)
  checkboxRow(ctx, { ipmHomogeneous: "Homogeneous", haloHomogeneous: "Homogeneous" }, undefined, (next, key) => (key === "ipmHomogeneous" ? isPredictorCorrector(next) : isHalo(next))),
];

// H-PDLP always runs its own Halpern scheme on the inequality form; eta and tau are its eta and sigma
// SCS and HPR-LP set their own steps (SCS's relaxation, HPR-LP's adaptive σ), so PDHG's knobs are hidden for them
const isPdhg = (settings: SolverSettings) => settings.pdhgMethod === "pdhg";
const isClassicPdhg = (settings: SolverSettings) => isPdhg(settings) && !settings.pdhgHsd;
const isHsd = (settings: SolverSettings) => isPdhg(settings) && settings.pdhgHsd;
const pdhgSection = (ctx: SectionContext): SettingControl[] => [
  group("settings-inline-row", [labeledSelect(ctx, "pdhgMethod", "Method:", PDHG_METHOD_LABELS)]),
  shownWhen(numberSlider(ctx, { key: "pdhgEta", label: "η (primal step size factor):" }), isPdhg),
  shownWhen(numberSlider(ctx, { key: "pdhgTau", label: "τ (dual step size factor):" }), isPdhg),
  shownWhen(numberSlider(ctx, { key: "pdhgHsdNu", label: "ν (homogeneous step coupling):", format: fixed(3) }), isHsd),
  maxitSlider(ctx, "maxitSliderPDHG", "maxitPDHG"),
  checkboxRow(ctx, { pdhgHsd: "H-PDLP", pdhgHsdAdaptiveWeight: "Adaptive weight", pdhgIneqMode: "Inequality mode", pdhgHalpernMode: "Halpern", pdhgColorByBasis: "Color by basis" }, (next, key) =>
    key === "pdhgHsdAdaptiveWeight" ? isHsd(next) : isClassicPdhg(next) || ((key === "pdhgHsd" || key === "pdhgColorByBasis") && isPdhg(next)),
  ),
];

const ellipsoidSection = (ctx: SectionContext): SettingControl[] => [
  numberSlider(ctx, { key: "ellipsoidInitialScale", label: "Initial ellipsoid size:", format: fixed(2) }),
  maxitSlider(ctx, "maxitSliderEllipsoid", "maxitEllipsoid"),
  group("settings-inline-row", [labeledSelect(ctx, "ellipsoidQueryPoint", "Query point:", QUERY_POINT_LABELS)]),
  // the cut shape options belong to the ellipsoid update itself; the
  // other query points localize with a polyhedron and never form one. Constraint generation's
  // feasible query is already optimal, so it has nothing to ray-shoot either
  checkboxRow(
    ctx,
    { ellipsoidDeepCuts: "Deep cuts", ellipsoidRayShoot: "Ray shoot" },
    (next, key) => next.ellipsoidQueryPoint === "ellipsoid" || (key === "ellipsoidRayShoot" && next.ellipsoidQueryPoint !== "lpOptimum"),
  ),
];

const simplexSection = (ctx: SectionContext): SettingControl[] => [
  checkboxRow(ctx, { simplexDualMode: "Dual simplex mode" }),
  // label + dropdown on one line, selects aligned via a 2-column grid
  group("settings-select-grid", [labeledSelect(ctx, "simplexEnteringRule", "Entering:", ENTERING_RULE_LABELS), labeledSelect(ctx, "simplexLeavingRule", "Leaving:", LEAVING_RULE_LABELS)]),
];

// each method shows only its own knobs; the iteration cap is shared
const isPdas = (settings: SolverSettings) => settings.activeSetMethod === "pdas";
// Seidel visits every row once, and Megiddo prunes a quarter of them per round: neither has an iteration cap
const isSeidel = (settings: SolverSettings) => settings.activeSetMethod === "seidel";
const activeSetSection = (ctx: SectionContext): SettingControl[] => [
  group("settings-inline-row", [labeledSelect(ctx, "activeSetMethod", "Method:", ACTIVE_SET_METHOD_LABELS)]),
  shownWhen(group("settings-inline-row", [labeledSelect(ctx, "activeSetIndexOrder", "Index order:", INDEX_ORDER_LABELS)]), (settings) => settings.activeSetMethod === "crissCross"),
  shownWhen(numberSlider(ctx, { key: "activeSetSeed", label: "Insertion order seed:", format: String, parse: (v) => parseInt(v, 10) }), isSeidel),
  shownWhen(
    group("settings-pdas", [
      numberSlider(ctx, { key: "activeSetRho", label: "ρ (primal proximal weight):", format: fixed(2) }),
      numberSlider(ctx, { key: "activeSetDelta", label: "δ (dual proximal weight):", format: fixed(2) }),
    ]),
    isPdas,
  ),
  shownWhen(maxitSlider(ctx, "maxitSliderActiveSet", "maxitActiveSet"), (settings) => !isSeidel(settings) && settings.activeSetMethod !== "megiddo"),
  shownWhen(checkboxRow(ctx, { activeSetShrinkWeights: "Shrink weights", activeSetIdentify: "Identify vertex" }), isPdas),
];

const centralSection = (ctx: SectionContext): SettingControl[] => [
  numberSlider(ctx, { key: "centralPathIter", label: "N (number of steps):", format: String, parse: (v) => parseInt(v, 10), br: false }),
];

const INTERIOR_POINT_LABELS: Record<SolverSettings["projectionInterior"], string> = {
  chebyshev: "Chebyshev center",
  analytic: "Analytic center",
  centroid: "Vertex centroid",
  dragged: "Dragged (blue square)",
};

const PROJECTION_METHOD_LABELS: Record<SolverSettings["projectionMethod"], string> = {
  euclidean: "Euclidean (exact)",
  alternating: "Alternating (POCS)",
  kaczmarz: "Most-violated (AMS)",
  dykstra: "Dykstra",
  admm: "ADMM / DR (Π-net)",
  frankWolfe: "Frank–Wolfe",
  barrier: "Log-barrier",
  dc3: "DC3 correction",
  radial: "Radial (RAYEN)",
  bisection: "Bisection (Homeomorphic)",
  gauge: "Gauge map (LOOP-LC)",
  vertexSoftmax: "Vertex softmax",
  haugazeau: "Haugazeau (1968)",
  hildreth: "Hildreth (1957)",
  dualAscent: "Dual ascent (PDL)",
  kktNewton: "KKT Newton (KKT-Hardnet)",
  awayFrankWolfe: "Away-step Frank–Wolfe",
  wolfeMinNorm: "Wolfe min-norm point",
  cimmino: "Cimmino (simultaneous)",
  randomKaczmarz: "Randomized Kaczmarz",
  skm: "Sampling Kaczmarz–Motzkin",
  safetyLayer: "Safety layer (Dalal)",
  penalty: "Quadratic penalty (soft)",
  pdhg: "PDHG (Chambolle–Pock)",
  fistaDual: "FISTA on the dual",
  goldfarbIdnani: "Goldfarb–Idnani (1983)",
  douglasRachford: "Douglas–Rachford (product space)",
  augLagrangian: "Augmented Lagrangian",
};

// each method shows only the knobs it reads
const projectionUses =
  (...methods: SolverSettings["projectionMethod"][]) =>
  (settings: SolverSettings) =>
    methods.includes(settings.projectionMethod);
// the method select lists only the active family's methods (the family buttons pick the family)
function methodsOfGroup(control: SettingControl): SettingControl {
  return {
    nodes: control.nodes,
    sync: (next) => {
      const { methods } = projectionGroupOf(next.projectionMethod);
      for (const node of control.nodes) {
        if (!(node instanceof HTMLElement)) continue;
        for (const option of node.querySelectorAll("option")) option.hidden = !(methods as readonly string[]).includes(option.value);
      }
      control.sync(next);
    },
  };
}

const projectionSection = (ctx: SectionContext): SettingControl[] => [
  methodsOfGroup(group("settings-inline-row", [labeledSelect(ctx, "projectionMethod", "Method:", PROJECTION_METHOD_LABELS)])),
  shownWhen(group("settings-inline-row", [labeledSelect(ctx, "projectionInterior", "Interior point:", INTERIOR_POINT_LABELS)]), projectionUses("radial", "bisection", "gauge")),
  shownWhen(
    numberSlider(ctx, { key: "projectionRelax", label: "λ (relaxation / step size):", format: fixed(2) }),
    projectionUses("alternating", "kaczmarz", "dc3", "cimmino", "randomKaczmarz", "skm", "dualAscent"),
  ),
  shownWhen(numberSlider(ctx, { key: "projectionMu", label: "μ (barrier weight / temperature):", format: fixed(3) }), projectionUses("barrier", "vertexSoftmax")),
  shownWhen(numberSlider(ctx, { key: "projectionRho", label: "ρ (penalty weight):", format: fixed(2) }), projectionUses("admm", "penalty", "augLagrangian")),
  shownWhen(
    maxitSlider(ctx, "maxitSliderProjection", "maxitProjection"),
    projectionUses(
      "alternating",
      "kaczmarz",
      "dykstra",
      "admm",
      "frankWolfe",
      "barrier",
      "dc3",
      "bisection",
      "haugazeau",
      "hildreth",
      "dualAscent",
      "kktNewton",
      "awayFrankWolfe",
      "wolfeMinNorm",
      "cimmino",
      "randomKaczmarz",
      "skm",
      "pdhg",
      "fistaDual",
      "goldfarbIdnani",
      "douglasRachford",
      "augLagrangian",
    ),
  ),
];

const SECTIONS: Record<SolverMode, (ctx: SectionContext) => SettingControl[]> = {
  ipm: ipmSection,
  pdhg: pdhgSection,
  ellipsoid: ellipsoidSection,
  simplex: simplexSection,
  activeSet: activeSetSection,
  central: centralSection,
  projection: projectionSection,
};

// Fills `sec` with the solver's controls and returns the sync that refreshes
// them from the settings.
export function buildSolverSection(mode: SolverMode, sec: HTMLElement, ctx: SectionContext): SettingsSync {
  const controls = SECTIONS[mode](ctx);
  sec.append(...controls.flatMap((control) => control.nodes));
  return (settings) => {
    for (const control of controls) control.sync(settings);
  };
}
