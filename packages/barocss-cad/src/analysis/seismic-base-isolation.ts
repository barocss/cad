/**
 * Seismic Base Isolation & Lead-Rubber Bearing (LRB) Design (ASCE 7-22 Chapter 17)
 *
 * Benchmarks commercial structural seismic engineering packages (SAP2000, ETABS, MIDAS Gen)
 * with closed-form & iterative bilinear hysteretic isolation models:
 *  - Bilinear isolator effective stiffness k_eff(D), energy dissipated per cycle E_D,
 *    and equivalent viscous damping ratio beta_eff(D)
 *  - Lead-Rubber Bearing (LRB) elastomeric geometry, shape factors S1 & S2,
 *    compression modulus Ec, vertical stiffness kv, shear strain gamma_s,
 *    and overlap-reduced critical buckling load P_cr(D)
 *  - ASCE 7-22 Table 17.5-1 damping reduction coefficient B_M(beta)
 *  - Convergent fixed-point solver for MCE/design isolation displacement D_M,
 *    effective period T_M, base shear V_b, and fixed-base acceleration reduction ratio
 */

export interface BilinearIsolatorParams {
  /** Initial elastic stiffness k1 (N/m). */
  readonly initialStiffnessNPerM: number;
  /** Post-yield secondary stiffness kd (N/m). */
  readonly postYieldStiffnessNPerM: number;
  /** Characteristic strength Qd (zero-displacement force intercept, N). */
  readonly characteristicStrengthN: number;
}

export interface IsolatorHysteresisResult {
  readonly displacementM: number;
  readonly yieldDisplacementM: number;
  readonly yieldForceN: number;
  readonly peakForceN: number;
  readonly yielded: boolean;
  readonly effectiveStiffnessNPerM: number;
  readonly energyDissipatedPerCycleJ: number;
  readonly effectiveDampingRatio: number;
}

export interface LeadRubberBearingInput {
  /** Bonded outer rubber diameter D_b (mm). */
  readonly outerDiameterMM: number;
  /** Lead core diameter d_L (mm). Set 0 for pure elastomeric bearing without lead core. */
  readonly leadCoreDiameterMM: number;
  /** Single rubber layer thickness t_r (mm). */
  readonly rubberLayerThicknessMM: number;
  /** Number of rubber layers n. */
  readonly numRubberLayers: number;
  /** Rubber shear modulus G (MPa, typically 0.4 - 1.2 MPa). */
  readonly rubberShearModulusMPa: number;
  /** Rubber bulk modulus K (MPa, typically 2000 MPa). */
  readonly rubberBulkModulusMPa?: number;
  /** Lead core effective yield shear stress tau_yL (MPa, typically 8 - 10.5 MPa). */
  readonly leadYieldShearMPa?: number;
  /** Initial-to-post-yield stiffness ratio k1/kd (typically 10 for LRB). */
  readonly elasticStiffnessRatio?: number;
  /** Axial gravity load P on single bearing (kN). */
  readonly axialLoadKN: number;
  /** Evaluated lateral shear displacement D (mm). */
  readonly lateralDisplacementMM: number;
}

export interface LeadRubberBearingResult {
  readonly bondedRubberAreaMM2: number;
  readonly leadCoreAreaMM2: number;
  readonly totalRubberThicknessMM: number;
  readonly firstShapeFactorS1: number;
  readonly secondShapeFactorS2: number;
  readonly compressionModulusMPa: number;
  readonly verticalStiffnessKNPerMM: number;
  readonly postYieldStiffnessKNPerMM: number;
  readonly initialStiffnessKNPerMM: number;
  readonly characteristicStrengthKN: number;
  readonly shearStrainRatio: number;
  readonly verticalAxialStressMPa: number;
  readonly zeroDispBucklingLoadKN: number;
  readonly displacedBucklingLoadKN: number;
  readonly bucklingSafetyFactor: number;
  readonly overlapAreaRatio: number;
  readonly shearStrainAcceptable: boolean;
  readonly stableAgainstBuckling: boolean;
}

export interface SeismicBaseIsolationInput {
  /** Total seismic weight W of superstructure above isolation plane (kN). */
  readonly seismicWeightKN: number;
  /** Number of identical bilinear isolators supporting the structure. */
  readonly isolatorCount: number;
  /** Single-isolator bilinear properties. */
  readonly isolator: BilinearIsolatorParams;
  /** MCE_R 1-second spectral acceleration parameter S_M1 (in units of g). */
  readonly spectralAccelSM1G: number;
  /** Optional fixed-base fundamental period T_fixed (s) for base-shear reduction comparison. */
  readonly fixedBasePeriodS?: number;
  /** Optional MCE_R short-period spectral acceleration S_MS (g) for fixed-base comparison. */
  readonly spectralAccelSMSG?: number;
  /** Gravity acceleration g (m/s^2, defaults to 9.80665). */
  readonly gravityMPerS2?: number;
  /** Maximum allowable isolator lateral displacement D_max (mm). */
  readonly maxAllowedDisplacementMM?: number;
}

export interface SeismicBaseIsolationResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly designDisplacementMM: number;
  readonly effectivePeriodS: number;
  readonly effectiveDampingRatio: number;
  readonly dampingCoefficientBM: number;
  readonly totalEffectiveStiffnessKNPerMM: number;
  readonly baseShearKN: number;
  readonly baseShearCoefficientCs: number;
  readonly peakSpectralAccelG: number;
  readonly fixedBaseShearKN: number | null;
  readonly baseShearReductionRatio: number | null;
  readonly withinDisplacementLimit: boolean;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
}

/**
 * ASCE 7-22 Table 17.5-1 damping coefficient B_M as a function of effective viscous damping beta.
 * Uses standard linear interpolation between codified damping breakpoints (2%..50%).
 */
export function computeAsce7DampingCoefficientBM(effectiveDampingRatio: number): number {
  if (!Number.isFinite(effectiveDampingRatio) || effectiveDampingRatio < 0) {
    throw new Error('effectiveDampingRatio must be a non-negative finite number');
  }
  const table: readonly (readonly [number, number])[] = [
    [0.02, 0.8],
    [0.05, 1.0],
    [0.10, 1.2],
    [0.20, 1.5],
    [0.30, 1.7],
    [0.40, 1.9],
    [0.50, 2.0],
  ];
  if (effectiveDampingRatio <= table[0]![0]) return table[0]![1];
  const last = table[table.length - 1]!;
  if (effectiveDampingRatio >= last[0]) return last[1];

  for (let i = 0; i < table.length - 1; i += 1) {
    const [b0, bm0] = table[i]!;
    const [b1, bm1] = table[i + 1]!;
    if (effectiveDampingRatio >= b0 && effectiveDampingRatio <= b1) {
      const t = (effectiveDampingRatio - b0) / (b1 - b0);
      return bm0 + t * (bm1 - bm0);
    }
  }
  return 1.0;
}

/**
 * Evaluates bilinear hysteretic loop stiffness, energy dissipation E_D, and effective damping
 * beta_eff for a single seismic isolator at lateral displacement D.
 */
export function evaluateIsolatorHysteresis(
  params: BilinearIsolatorParams,
  displacementM: number,
): IsolatorHysteresisResult {
  assertPositive(params.initialStiffnessNPerM, 'initialStiffnessNPerM');
  assertPositive(params.postYieldStiffnessNPerM, 'postYieldStiffnessNPerM');
  assertNonNegative(params.characteristicStrengthN, 'characteristicStrengthN');
  assertPositive(displacementM, 'displacementM');

  if (params.initialStiffnessNPerM <= params.postYieldStiffnessNPerM) {
    throw new Error('initialStiffnessNPerM must exceed postYieldStiffnessNPerM');
  }

  const k1 = params.initialStiffnessNPerM;
  const kd = params.postYieldStiffnessNPerM;
  const Qd = params.characteristicStrengthN;

  const yieldDisplacementM = Qd / (k1 - kd);
  const yieldForceN = k1 * yieldDisplacementM;

  if (displacementM <= yieldDisplacementM || Qd === 0) {
    const peakForceN = k1 * displacementM;
    return {
      displacementM,
      yieldDisplacementM,
      yieldForceN,
      peakForceN,
      yielded: false,
      effectiveStiffnessNPerM: k1,
      energyDissipatedPerCycleJ: 0,
      effectiveDampingRatio: 0.02, // inherent elastic elastomer damping floor
    };
  }

  const peakForceN = Qd + kd * displacementM;
  const effectiveStiffnessNPerM = peakForceN / displacementM;
  const energyDissipatedPerCycleJ = 4 * Qd * (displacementM - yieldDisplacementM);
  const effectiveDampingRatio =
    energyDissipatedPerCycleJ / (2 * Math.PI * effectiveStiffnessNPerM * displacementM * displacementM);

  return {
    displacementM,
    yieldDisplacementM,
    yieldForceN,
    peakForceN,
    yielded: true,
    effectiveStiffnessNPerM,
    energyDissipatedPerCycleJ,
    effectiveDampingRatio,
  };
}

/**
 * Computes Lead-Rubber Bearing (LRB) mechanical stiffness, shape factors S1/S2,
 * shear strain, and overlap-reduced critical buckling load at lateral displacement D.
 */
export function designLeadRubberBearing(input: LeadRubberBearingInput): LeadRubberBearingResult {
  assertPositive(input.outerDiameterMM, 'outerDiameterMM');
  assertNonNegative(input.leadCoreDiameterMM, 'leadCoreDiameterMM');
  if (input.leadCoreDiameterMM >= input.outerDiameterMM * 0.6) {
    throw new Error('leadCoreDiameterMM must be smaller than 60% of outerDiameterMM');
  }
  assertPositive(input.rubberLayerThicknessMM, 'rubberLayerThicknessMM');
  if (!Number.isInteger(input.numRubberLayers) || input.numRubberLayers < 1) {
    throw new Error('numRubberLayers must be a positive integer');
  }
  assertPositive(input.rubberShearModulusMPa, 'rubberShearModulusMPa');
  assertPositive(input.axialLoadKN, 'axialLoadKN');
  assertNonNegative(input.lateralDisplacementMM, 'lateralDisplacementMM');

  const Db = input.outerDiameterMM;
  const dL = input.leadCoreDiameterMM;
  const tr = input.rubberLayerThicknessMM;
  const Tr = tr * input.numRubberLayers;
  const G = input.rubberShearModulusMPa;
  const K = input.rubberBulkModulusMPa ?? 2000;
  const tauYL = input.leadYieldShearMPa ?? 9.5;
  const stiffnessRatio = input.elasticStiffnessRatio ?? 10;

  assertPositive(K, 'rubberBulkModulusMPa');
  assertPositive(tauYL, 'leadYieldShearMPa');
  if (stiffnessRatio <= 1) {
    throw new Error('elasticStiffnessRatio must be greater than 1');
  }

  const grossAreaMM2 = (Math.PI / 4) * Db * Db;
  const leadCoreAreaMM2 = (Math.PI / 4) * dL * dL;
  const bondedRubberAreaMM2 = grossAreaMM2 - leadCoreAreaMM2;

  // First shape factor S1 = loaded area / bulge perimeter area
  // For an annular rubber pad with central lead core (confined inner hole): S1 = (Db^2 - dL^2) / (4 * Db * tr)
  const firstShapeFactorS1 = (Db * Db - dL * dL) / (4 * Db * tr);
  const secondShapeFactorS2 = Db / Tr;

  // Compressibility-modified compression modulus Ec (Kelly)
  const ecIncompressible = 6 * G * firstShapeFactorS1 * firstShapeFactorS1;
  const compressionModulusMPa = (ecIncompressible * K) / (ecIncompressible + K);

  // Stiffnesses: (MPa * mm^2) / mm = N/mm -> /1000 = kN/mm
  const verticalStiffnessKNPerMM = (compressionModulusMPa * grossAreaMM2) / Tr / 1000;
  const postYieldStiffnessKNPerMM = (G * bondedRubberAreaMM2) / Tr / 1000;
  const initialStiffnessKNPerMM = postYieldStiffnessKNPerMM * stiffnessRatio;
  const characteristicStrengthKN = (tauYL * leadCoreAreaMM2) / 1000;

  const shearStrainRatio = input.lateralDisplacementMM / Tr;
  const verticalAxialStressMPa = (input.axialLoadKN * 1000) / grossAreaMM2;

  // Kelly critical buckling load P_cr0 = sqrt(P_S * P_E)
  // Bending stiffness E_r*I where E_r ≈ Ec/3 for circular pad, I = pi*Db^4/64
  const I = (Math.PI * Math.pow(Db, 4)) / 64;
  const Er = compressionModulusMPa / 3;
  const PsN = G * grossAreaMM2; // G * A_s (Tr cancels in h/Tr ~ 1.2 -> conservative h = Tr)
  const PeN = (Math.PI * Math.PI * Er * I) / (Tr * Tr);
  const zeroDispBucklingLoadKN = Math.sqrt(PsN * PeN) / 1000;

  // Overlapping circular area ratio at lateral displacement D: Ar/A = (delta - sin(delta))/pi
  let overlapAreaRatio = 0;
  if (input.lateralDisplacementMM < Db) {
    const cosHalf = input.lateralDisplacementMM / Db;
    const delta = 2 * Math.acos(Math.min(1, Math.max(0, cosHalf)));
    overlapAreaRatio = (delta - Math.sin(delta)) / Math.PI;
  }
  const displacedBucklingLoadKN = zeroDispBucklingLoadKN * overlapAreaRatio;
  const bucklingSafetyFactor = displacedBucklingLoadKN / input.axialLoadKN;

  return {
    bondedRubberAreaMM2,
    leadCoreAreaMM2,
    totalRubberThicknessMM: Tr,
    firstShapeFactorS1,
    secondShapeFactorS2,
    compressionModulusMPa,
    verticalStiffnessKNPerMM,
    postYieldStiffnessKNPerMM,
    initialStiffnessKNPerMM,
    characteristicStrengthKN,
    shearStrainRatio,
    verticalAxialStressMPa,
    zeroDispBucklingLoadKN,
    displacedBucklingLoadKN,
    bucklingSafetyFactor,
    overlapAreaRatio,
    shearStrainAcceptable: shearStrainRatio <= 2.5,
    stableAgainstBuckling: bucklingSafetyFactor >= 1.5,
  };
}

/**
 * Solves ASCE 7-22 Chapter 17 equivalent lateral force base-isolation response via
 * under-relaxed fixed-point iteration on (D_M, K_eff, T_M, beta_eff, B_M).
 */
export function analyzeSeismicBaseIsolation(
  input: SeismicBaseIsolationInput,
): SeismicBaseIsolationResult {
  assertPositive(input.seismicWeightKN, 'seismicWeightKN');
  if (!Number.isInteger(input.isolatorCount) || input.isolatorCount < 1) {
    throw new Error('isolatorCount must be a positive integer');
  }
  assertPositive(input.spectralAccelSM1G, 'spectralAccelSM1G');
  const g = input.gravityMPerS2 ?? 9.80665;
  assertPositive(g, 'gravityMPerS2');

  const W_N = input.seismicWeightKN * 1000;
  const massKg = W_N / g;

  // Initial displacement seed from post-yield period T_d
  const KdTotal = input.isolatorCount * input.isolator.postYieldStiffnessNPerM;
  const Td = 2 * Math.PI * Math.sqrt(massKg / KdTotal);
  let dispM = Math.max(0.01, (g * input.spectralAccelSM1G * Td) / (4 * Math.PI * Math.PI * 1.2));

  let converged = false;
  let iterations = 0;
  let effectivePeriodS = Td;
  let effectiveDampingRatio = 0.05;
  let dampingCoefficientBM = 1.0;
  let totalKeffNPerM = KdTotal;

  for (let iter = 1; iter <= 80; iter += 1) {
    iterations = iter;
    const single = evaluateIsolatorHysteresis(input.isolator, dispM);
    totalKeffNPerM = input.isolatorCount * single.effectiveStiffnessNPerM;
    effectivePeriodS = 2 * Math.PI * Math.sqrt(massKg / totalKeffNPerM);
    effectiveDampingRatio = single.effectiveDampingRatio;
    dampingCoefficientBM = computeAsce7DampingCoefficientBM(effectiveDampingRatio);

    const nextDispM = (g * input.spectralAccelSM1G * effectivePeriodS) / (4 * Math.PI * Math.PI * dampingCoefficientBM);
    const relErr = Math.abs(nextDispM - dispM) / Math.max(1e-6, nextDispM);
    dispM = 0.65 * nextDispM + 0.35 * dispM;
    if (relErr < 1e-6) {
      converged = true;
      break;
    }
  }

  // Final consistent evaluation at converged dispM
  const finalSingle = evaluateIsolatorHysteresis(input.isolator, dispM);
  totalKeffNPerM = input.isolatorCount * finalSingle.effectiveStiffnessNPerM;
  effectivePeriodS = 2 * Math.PI * Math.sqrt(massKg / totalKeffNPerM);
  effectiveDampingRatio = finalSingle.effectiveDampingRatio;
  dampingCoefficientBM = computeAsce7DampingCoefficientBM(effectiveDampingRatio);

  const baseShearKN = (totalKeffNPerM * dispM) / 1000;
  const baseShearCoefficientCs = baseShearKN / input.seismicWeightKN;
  const peakSpectralAccelG = baseShearCoefficientCs;

  let fixedBaseShearKN: number | null = null;
  let baseShearReductionRatio: number | null = null;
  if (input.fixedBasePeriodS !== undefined) {
    assertPositive(input.fixedBasePeriodS, 'fixedBasePeriodS');
    const saFromSM1 = input.spectralAccelSM1G / input.fixedBasePeriodS;
    const saFixedG =
      input.spectralAccelSMSG !== undefined
        ? Math.min(input.spectralAccelSMSG, saFromSM1)
        : saFromSM1;
    fixedBaseShearKN = saFixedG * input.seismicWeightKN;
    baseShearReductionRatio = fixedBaseShearKN > 0 ? baseShearKN / fixedBaseShearKN : null;
  }

  const designDisplacementMM = dispM * 1000;
  const withinDisplacementLimit =
    input.maxAllowedDisplacementMM === undefined
      ? true
      : designDisplacementMM <= input.maxAllowedDisplacementMM + 1e-9;

  return {
    converged,
    iterations,
    designDisplacementMM,
    effectivePeriodS,
    effectiveDampingRatio,
    dampingCoefficientBM,
    totalEffectiveStiffnessKNPerMM: totalKeffNPerM / 1e6,
    baseShearKN,
    baseShearCoefficientCs,
    peakSpectralAccelG,
    fixedBaseShearKN,
    baseShearReductionRatio,
    withinDisplacementLimit,
  };
}
