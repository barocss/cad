// CAD numeric policy v1 — the single home for the kernel's shared numeric rules.
// Phase 1 of the unification: values every module already uses, plus the "exact or one-rounding
// certified" rule for stored chart parameters. Later phases move per-module literals onto it.

/** NURBS curve, surface, weight, model and sampling bounds shared across math, B-rep and interchange validators. */
export const CadNurbsLimits = Object.freeze({
  minDegree: 1,
  maxDegree: 9,
  minPoles: 2,
  maxCurvePoles: 1024,
  maxAxisPoles: 1024,
  maxSurfacePoles: 65536,
  minWeight: 1e-6,
  maxWeight: 1e6,
  maxModelObjects: 16,
  maxSamples: 4096,
} as const);

/** Shared numeric rules. Values match what the kernel modules already apply locally. */
export const CadNumericPolicy = Object.freeze({
  version: 1 as const,
  /** Modeling coordinate range for authored and stored geometry. */
  coordinateAbs: 10000,
  /** Geometry / interchange coordinate range accepted by math validation (validateCurve, IGES import). */
  geometryCoordinateAbs: 1000000,
  /** Absolute linear comparison floor for native geometry bindings. */
  linearTolerance: 1e-7,
  /**
   * Scale-relative part of the linear tolerance: a 1e-12 parameter bracket on geometry of size S moves
   * points by ~1e-12·S, so comparisons use max(linearToleranceMM, relativeLinearTolerance·S). Equal to the
   * floor for S ≤ 10000 mm (the modeling range), so modeling results are unchanged.
   */
  relativeLinearTolerance: 1e-11,
  /** Comparison for dimensionless chart (UV) bindings; numerically the same as the mm floor, kept apart by meaning. */
  uvBindingTolerance: 1e-7,
  /** Dimensionless relative comparison (derivatives, chains: value · max(1, scale)). */
  relativeComparison: 1e-7,
  /** Normalized parameter bracket width for root refinement. */
  parameterWidth: 1e-12,
  /** NURBS curve and surface degree, pole count, weight, model object, and sampling limits. */
  limits: CadNurbsLimits,
  /**
   * A stored binary64 parameter derived from exact geometry is computed exactly and rounded once to
   * nearest. Proofs accept it when it is exact, or when its 3D deviation is within the bound that one
   * such rounding can cause; anything larger is still refused.
   */
  chartParameters: 'exact-or-one-rounding-certified-v1' as const,
});

const HALF_ULP = 2 ** -53;
/**
 * Per-coordinate 3D bound for lifting chart parameters (u, v) that were each rounded once:
 * |Δu| ≤ 2^-53·max(|u0|, |u1|) moves the point by |Δu|·|U_i|/(u1 − u0) along chart axis U, likewise
 * for v. Doubled for margin; still ~1e-15 of the chart size, far below the 1e-7 mm linear floor.
 */
export function chartRoundingBoundMM(axisU: readonly number[], domainU: readonly [number, number],
  axisV: readonly number[], domainV: readonly [number, number]): [number, number, number] {
  const reach = (domain: readonly [number, number]) => HALF_ULP * Math.max(Math.abs(domain[0]), Math.abs(domain[1])) / (domain[1] - domain[0]);
  const ru = reach(domainU), rv = reach(domainV);
  return [0, 1, 2].map(i => 2 * (ru * Math.abs(axisU[i]) + rv * Math.abs(axisV[i])) * (1 + 2 ** -40)) as [number, number, number];
}

/** Linear comparison tolerance for geometry whose coordinates reach `scaleMM` (see relativeLinearTolerance). */
export function linearToleranceMM(scaleMM: number): number {
  return Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * Math.abs(scaleMM));
}
/** Largest absolute coordinate over point lists (curve poles, surface poles, …). */
export function geometryScaleMM(...pointLists: readonly (readonly (readonly number[])[])[]): number {
  let scale = 0;
  for (const list of pointLists) for (const point of list) for (const value of point) scale = Math.max(scale, Math.abs(value));
  return scale;
}

/**
 * Semantic tolerance multipliers for analytic B-rep Booleans, anchored to `baseTol = 10 × linearToleranceMM(scaleMM)`.
 * Replaces scattered ad-hoc numeric factors (`10*tol`, `20*tol`, `50*tol`, `100*tol`, `300*tol`, `1000*tol`).
 */
export const BooleanToleranceFactors = Object.freeze({
  baseFromLinear: 10,
  solve: 1e-3,
  boundaryBisect: 1e-2,
  edgeFit: 0.25,
  curveSnap: 10,
  vertexMerge: 20,
  marchStepMin: 50,
  march: 100,
  marchEndSnap: 300,
  broadPhasePad: 1000,
});

/** Named semantic tolerances derived from `CadNumericPolicy` for analytic B-rep Booleans. */
export interface BooleanTolerances {
  /** Base boolean modeling tolerance (`10 × linearToleranceMM(scaleMM)`). */
  readonly baseTol: number;
  /** Exact curve recognition and Newton residual solve tolerance (`baseTol × 1e-3`). */
  readonly solveTol: number;
  /** Boundary-run bisection refinement tolerance (`baseTol × 1e-2`). */
  readonly boundaryBisectTol: number;
  /** Default cubic edge fit tolerance (`baseTol / 4`). */
  readonly edgeFitTol: number;
  /** Curve/boundary proximity, region location, and pole proximity tolerance (`10 × baseTol`). */
  readonly curveSnapTol: number;
  /** Stitch vertex merge radius, planar self-touch check, and ray region-box pad (`20 × baseTol`). */
  readonly vertexMergeTol: number;
  /** Minimum surface–surface marching step floor (`50 × baseTol`). */
  readonly marchStepMinTol: number;
  /** Marching convergence, cylinder seam width, ring-end aliasing, and face-name key tie-break (`100 × baseTol`). */
  readonly marchTol: number;
  /** Marched cut endpoint snap-to-boundary-crossing reach (`300 × baseTol`). */
  readonly marchEndSnapTol: number;
  /** Conservative broad-phase culling pad (patch clearance, far-face skip, self-touch step, pole overshoot) (`1000 × baseTol`). */
  readonly broadPhasePadTol: number;
}

/** Derive semantic analytic-Boolean tolerances from a precomputed base tolerance. */
export function booleanTolerancesFromBase(baseTol: number): BooleanTolerances {
  const f = BooleanToleranceFactors;
  return {
    baseTol,
    solveTol: baseTol * f.solve,
    boundaryBisectTol: baseTol * f.boundaryBisect,
    edgeFitTol: baseTol * f.edgeFit,
    curveSnapTol: baseTol * f.curveSnap,
    vertexMergeTol: baseTol * f.vertexMerge,
    marchStepMinTol: baseTol * f.marchStepMin,
    marchTol: baseTol * f.march,
    marchEndSnapTol: baseTol * f.marchEndSnap,
    broadPhasePadTol: baseTol * f.broadPhasePad,
  };
}

/** Derive semantic analytic-Boolean tolerances from `CadNumericPolicy` at the inputs' coordinate scale. */
export function booleanTolerancesMM(scaleMM: number): BooleanTolerances {
  return booleanTolerancesFromBase(linearToleranceMM(scaleMM) * BooleanToleranceFactors.baseFromLinear);
}
