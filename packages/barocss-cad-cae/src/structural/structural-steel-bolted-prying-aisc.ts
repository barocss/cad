/**
 * AISC Manual Part 9 (Thornton Method) Bolted T-Stub & Hanger Prying Action Solver
 *
 * Benchmarks IDEA StatiCa, RAM Connection & AISC Steel Construction Manual (Part 9):
 * - Effective lever arms b', a' (with 1.25*b cap), geometry ratios rho & net-section delta
 * - Minimum flange thickness t_c required to eliminate prying action at full bolt capacity B
 * - Available tensile capacity per bolt T_avail across bolt-tension, double-curvature prying,
 *   and flange-bending limit states
 * - Actual prying force Q at factored bolt tension T_u and total bolt utilization (T_u + Q) / B
 */

export type PryingGoverningLimitState =
  | 'bolt_tension_no_prying'
  | 'combined_bolt_and_flange_prying'
  | 'flange_bending_hinge';

export interface BoltedPryingAiscInput {
  /** Factored external applied tension per bolt T_u (kN) */
  factoredTensionPerBoltKn: number;
  /** Design tensile strength per bolt B = phi*r_n (kN, e.g. 220 kN for M24 10.9 / A490) */
  boltDesignTensionCapacityKn: number;
  /** Connecting flange thickness t_f (mm) */
  flangeThicknessMm: number;
  /** Flange steel specified minimum tensile strength F_u (MPa, e.g. 450 for A992/A572) */
  flangeTensileStrengthFuMpa: number;
  /** Tributary flange length per bolt p (mm, typically bolt pitch <= 2*b) */
  tributaryLengthPerBoltMm: number;
  /** Nominal bolt diameter d_b (mm) */
  boltDiameterMm: number;
  /** Bolt hole diameter d' (mm, defaults to d_b + 2 mm standard hole) */
  boltHoleDiameterMm?: number;
  /** Distance from bolt centerline to stem face / fillet toe b (mm) */
  boltToStemDistanceBMm: number;
  /** Distance from bolt centerline to flange outer edge a (mm) */
  boltToEdgeDistanceAMm: number;
  /** LRFD flange bending resistance factor phi_b (default 0.90 per AISC Part 9) */
  phiFlangeBending?: number;
}

export interface BoltedPryingAiscResult {
  /** Effective lever arms a_eff, b', a' (mm) */
  effectiveEdgeDistanceAMm: number;
  bPrimeMm: number;
  aPrimeMm: number;
  /** Dimensionless lever ratio rho = b' / a' and net-area ratio delta = 1 - d' / p */
  rho: number;
  delta: number;
  /** Flange thickness t_c (mm) required to develop full bolt tension B with zero prying */
  minThicknessNoPryingTcMm: number;
  /** Flange bending parameter alpha' */
  alphaPrime: number;
  /** Available tensile strength per bolt accounting for prying T_avail (kN) */
  availableTensionPerBoltKn: number;
  /** Governing limit state */
  governingLimitState: PryingGoverningLimitState;
  /** Actual prying force Q at factored load T_u (kN) */
  actualPryingForceQKn: number;
  /** Total tension in bolt including prying T_u + Q (kN) */
  totalBoltForceWithPryingKn: number;
  /** Prying amplification percentage 100 * Q / T_u (%) */
  pryingAmplificationPercent: number;
  /** Overall utilization ratio T_u / T_avail */
  utilizationRatio: number;
  /** True when T_u <= T_avail */
  isAdequate: boolean;
}

/**
 * Evaluates bolted hanger / T-stub flange prying action per AISC Steel Construction Manual Part 9.
 */
export function analyzeBoltedPryingAisc(
  input: BoltedPryingAiscInput
): BoltedPryingAiscResult {
  const {
    factoredTensionPerBoltKn: tuKn,
    boltDesignTensionCapacityKn: bCapKn,
    flangeThicknessMm: tf,
    flangeTensileStrengthFuMpa: fu,
    tributaryLengthPerBoltMm: p,
    boltDiameterMm: db,
    boltHoleDiameterMm: dHole = input.boltDiameterMm + 2,
    boltToStemDistanceBMm: b,
    boltToEdgeDistanceAMm: a,
    phiFlangeBending: phi = 0.9,
  } = input;

  if (
    !Number.isFinite(tuKn) || tuKn < 0 ||
    !Number.isFinite(bCapKn) || bCapKn <= 0 ||
    !Number.isFinite(tf) || tf <= 0 ||
    !Number.isFinite(fu) || fu <= 0 ||
    !Number.isFinite(p) || !Number.isFinite(dHole) || p <= dHole ||
    !Number.isFinite(db) || db <= 0 ||
    dHole <= 0 ||
    !Number.isFinite(b) || b <= db / 2 ||
    !Number.isFinite(a) || a <= 0 ||
    !Number.isFinite(phi) || phi <= 0 ||
    phi > 1
  ) {
    throw new RangeError('Bolt capacities, flange geometry, hole size, and lever arms must be valid finite numbers');
  }

  const effectiveEdgeDistanceAMm = Math.min(a, 1.25 * b);
  const bPrimeMm = b - db / 2;
  const aPrimeMm = effectiveEdgeDistanceAMm + db / 2;
  const rho = bPrimeMm / aPrimeMm;
  const delta = 1 - dHole / p;

  // t_c = sqrt(4 * B * b' / (phi * p * F_u)) with B in N
  const bCapN = bCapKn * 1000;
  const minThicknessNoPryingTcMm = Math.sqrt((4 * bCapN * bPrimeMm) / (phi * p * fu));

  const thicknessRatioSq = (tf / minThicknessNoPryingTcMm) * (tf / minThicknessNoPryingTcMm);
  const alphaPrime = (1 / (delta * (1 + rho))) * (1 / thicknessRatioSq - 1);

  let availableTensionPerBoltKn: number;
  let governingLimitState: PryingGoverningLimitState;

  if (alphaPrime <= 0) {
    availableTensionPerBoltKn = bCapKn;
    governingLimitState = 'bolt_tension_no_prying';
  } else if (alphaPrime <= 1) {
    availableTensionPerBoltKn = bCapKn * thicknessRatioSq * (1 + delta * alphaPrime);
    governingLimitState = 'combined_bolt_and_flange_prying';
  } else {
    availableTensionPerBoltKn = bCapKn * thicknessRatioSq * (1 + delta);
    governingLimitState = 'flange_bending_hinge';
  }

  // Actual prying force Q at factored external load T_u
  const singleCurvatureCapacityKn = bCapKn * thicknessRatioSq;
  const actualPryingForceQKn =
    tuKn > singleCurvatureCapacityKn ? rho * (tuKn - singleCurvatureCapacityKn) : 0;
  const totalBoltForceWithPryingKn = tuKn + actualPryingForceQKn;
  const pryingAmplificationPercent = tuKn > 0 ? (actualPryingForceQKn / tuKn) * 100 : 0;
  const utilizationRatio = tuKn / availableTensionPerBoltKn;
  const isAdequate = utilizationRatio <= 1.0 + 1e-9;

  return {
    effectiveEdgeDistanceAMm,
    bPrimeMm,
    aPrimeMm,
    rho,
    delta,
    minThicknessNoPryingTcMm,
    alphaPrime,
    availableTensionPerBoltKn,
    governingLimitState,
    actualPryingForceQKn,
    totalBoltForceWithPryingKn,
    pryingAmplificationPercent,
    utilizationRatio,
    isAdequate,
  };
}
