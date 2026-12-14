// #2386 Wave 22 Item 1: AISC 360-22 Structural Steel Bolted/Welded Connection & Column Base-Plate Analyzer

import { assertAllFiniteFields } from '../internal/validation.js';

const DEG_TO_RAD = Math.PI / 180;

export interface AiscBoltBearingInput {
  /** Nominal bolt diameter d in mm. */
  readonly boltDiameterMm: number;
  /** Bolt hole diameter d_h in mm (default boltDiameterMm + 2 mm). */
  readonly holeDiameterMm?: number;
  /** Connected plate thickness t in mm. */
  readonly plateThicknessMm: number;
  /** Plate ultimate tensile strength F_u in MPa (e.g. 400 MPa A36, 450 MPa A992/A572-50). */
  readonly plateFuMpa: number;
  /** Center-to-edge distance L_e in load direction in mm. */
  readonly edgeDistanceMm: number;
  /** Center-to-center bolt spacing s in load direction in mm. */
  readonly boltSpacingMm: number;
  /** Number of edge bolts (leading row in load direction). */
  readonly edgeBoltCount: number;
  /** Number of interior bolts behind the leading row (default 0). */
  readonly interiorBoltCount?: number;
  /** Whether hole deformation at service load is a design consideration (default true -> 1.2/2.4). */
  readonly deformationConsidered?: boolean;
  /** Optional factored demand shear force V_u in kN for utilization check. */
  readonly factoredDemandKn?: number;
}

export interface AiscBoltBearingResult {
  readonly edgeClearDistanceMm: number;
  readonly interiorClearDistanceMm: number;
  readonly perEdgeBoltNominalKn: number;
  readonly perInteriorBoltNominalKn: number;
  readonly nominalCapacityKn: number;
  readonly designCapacityLrfdKn: number;
  readonly utilizationRatio: number | null;
  readonly passes: boolean;
}

export interface AiscBlockShearInput {
  /** Gross area subject to shear A_gv in mm^2. */
  readonly grossShearAreaMm2: number;
  /** Net area subject to shear A_nv in mm^2. */
  readonly netShearAreaMm2: number;
  /** Net area subject to tension A_nt in mm^2. */
  readonly netTensionAreaMm2: number;
  /** Plate yield strength F_y in MPa. */
  readonly plateFyMpa: number;
  /** Plate ultimate tensile strength F_u in MPa. */
  readonly plateFuMpa: number;
  /** Tension stress uniformity factor U_bs (1.0 uniform, 0.5 non-uniform coped beam; default 1.0). */
  readonly ubsFactor?: number;
  /** Optional factored demand P_u in kN. */
  readonly factoredDemandKn?: number;
}

export interface AiscBlockShearResult {
  readonly shearRupturePathKn: number;
  readonly shearYieldPathKn: number;
  readonly governingMode: 'shear-rupture' | 'shear-yield';
  readonly nominalCapacityKn: number;
  readonly designCapacityLrfdKn: number;
  readonly utilizationRatio: number | null;
  readonly passes: boolean;
}

export interface AiscFilletWeldInput {
  /** Fillet weld leg size w in mm. */
  readonly weldLegMm: number;
  /** Total effective weld length L_w in mm. */
  readonly weldLengthMm: number;
  /** Electrode tensile classification F_EXX in MPa (e.g. 480 MPa for E70XX). */
  readonly electrodeFexxMpa: number;
  /** Angle theta in degrees between line of action of force and weld longitudinal axis (0..90 deg, default 0). */
  readonly loadAngleDeg?: number;
  /** Optional factored demand R_u in kN. */
  readonly factoredDemandKn?: number;
}

export interface AiscFilletWeldResult {
  readonly effectiveThroatMm: number;
  readonly effectiveAreaMm2: number;
  readonly directionalStrengthFactor: number;
  readonly nominalWeldStressMpa: number;
  readonly nominalCapacityKn: number;
  readonly designCapacityLrfdKn: number;
  readonly utilizationRatio: number | null;
  readonly passes: boolean;
}

export interface AiscColumnBasePlateInput {
  /** Factored axial compressive load P_u in kN. */
  readonly factoredAxialLoadKn: number;
  /** Base plate length N (parallel to column depth d) in mm. */
  readonly plateLengthNMm: number;
  /** Base plate width B (parallel to column flange b_f) in mm. */
  readonly plateWidthBMm: number;
  /** Provided steel base plate thickness in mm (optional; if omitted checks required thickness only). */
  readonly providedPlateThicknessMm?: number;
  /** Wide-flange column depth d in mm. */
  readonly columnDepthMm: number;
  /** Wide-flange column flange width b_f in mm. */
  readonly columnFlangeWidthMm: number;
  /** Steel base plate yield strength F_y in MPa (e.g. 250 MPa A36). */
  readonly plateFyMpa: number;
  /** Concrete 28-day compressive strength f'_c in MPa (e.g. 28 MPa). */
  readonly concreteFcMpa: number;
  /** Supporting concrete pedestal area A_2 in mm^2 (defaults to plate area A_1 = B*N). */
  readonly concreteSupportAreaMm2?: number;
}

export interface AiscColumnBasePlateResult {
  readonly plateAreaA1Mm2: number;
  readonly confinementFactor: number;
  readonly concreteBearingDesignCapacityKn: number;
  readonly concreteBearingPass: boolean;
  readonly cantileverM: number;
  readonly cantileverN: number;
  readonly cantileverLambdaNPrime: number;
  readonly governingCantileverMm: number;
  readonly requiredThicknessMm: number;
  readonly thicknessPass: boolean;
  readonly overallPass: boolean;
}

/**
 * Evaluates AISC 360-22 Section J3.10 bolt bearing and tearout capacity (LRFD phi = 0.75).
 */
export function analyzeAiscBoltBearing(
  input: AiscBoltBearingInput,
): AiscBoltBearingResult {
  assertAllFiniteFields(input, 'analyzeAiscBoltBearing');
  if (input.boltDiameterMm <= 0 || input.plateThicknessMm <= 0 || input.plateFuMpa <= 0) {
    throw new Error('boltDiameterMm, plateThicknessMm, and plateFuMpa must be positive.');
  }
  const dh = input.holeDiameterMm ?? input.boltDiameterMm + 2;
  const edgeCount = Math.max(0, Math.round(input.edgeBoltCount));
  const intCount = Math.max(0, Math.round(input.interiorBoltCount ?? 0));
  if (edgeCount + intCount < 1) throw new Error('At least one bolt is required.');

  const deform = input.deformationConsidered ?? true;
  const cTear = deform ? 1.2 : 1.5;
  const cBear = deform ? 2.4 : 3.0;

  const lcEdge = Math.max(0, input.edgeDistanceMm - dh / 2);
  const lcInt = Math.max(0, input.boltSpacingMm - dh);

  const bearLimitN = cBear * input.boltDiameterMm * input.plateThicknessMm * input.plateFuMpa;
  const edgeTearN = cTear * lcEdge * input.plateThicknessMm * input.plateFuMpa;
  const intTearN = cTear * lcInt * input.plateThicknessMm * input.plateFuMpa;

  const perEdgeBoltNominalKn = Math.min(bearLimitN, edgeTearN) / 1000;
  const perInteriorBoltNominalKn = Math.min(bearLimitN, intTearN) / 1000;
  const nominalCapacityKn = edgeCount * perEdgeBoltNominalKn + intCount * perInteriorBoltNominalKn;
  const designCapacityLrfdKn = 0.75 * nominalCapacityKn;

  const utilizationRatio =
    input.factoredDemandKn !== undefined && designCapacityLrfdKn > 0
      ? input.factoredDemandKn / designCapacityLrfdKn
      : null;

  return {
    edgeClearDistanceMm: lcEdge,
    interiorClearDistanceMm: lcInt,
    perEdgeBoltNominalKn,
    perInteriorBoltNominalKn,
    nominalCapacityKn,
    designCapacityLrfdKn,
    utilizationRatio,
    passes: utilizationRatio === null ? true : utilizationRatio <= 1.0,
  };
}

/**
 * Evaluates AISC 360-22 Section J4.3 block shear rupture strength (LRFD phi = 0.75).
 */
export function analyzeAiscBlockShear(
  input: AiscBlockShearInput,
): AiscBlockShearResult {
  assertAllFiniteFields(input, 'analyzeAiscBlockShear');
  if (
    input.grossShearAreaMm2 < 0 ||
    input.netShearAreaMm2 < 0 ||
    input.netTensionAreaMm2 < 0 ||
    input.plateFyMpa <= 0 ||
    input.plateFuMpa <= 0
  ) {
    throw new Error('Invalid block shear areas or material strengths.');
  }
  const ubs = input.ubsFactor ?? 1.0;
  const tensionTermN = ubs * input.plateFuMpa * input.netTensionAreaMm2;
  const shearRupturePathKn = (0.6 * input.plateFuMpa * input.netShearAreaMm2 + tensionTermN) / 1000;
  const shearYieldPathKn = (0.6 * input.plateFyMpa * input.grossShearAreaMm2 + tensionTermN) / 1000;

  const governingMode = shearRupturePathKn <= shearYieldPathKn ? 'shear-rupture' : 'shear-yield';
  const nominalCapacityKn = Math.min(shearRupturePathKn, shearYieldPathKn);
  const designCapacityLrfdKn = 0.75 * nominalCapacityKn;
  const utilizationRatio =
    input.factoredDemandKn !== undefined && designCapacityLrfdKn > 0
      ? input.factoredDemandKn / designCapacityLrfdKn
      : null;

  return {
    shearRupturePathKn,
    shearYieldPathKn,
    governingMode,
    nominalCapacityKn,
    designCapacityLrfdKn,
    utilizationRatio,
    passes: utilizationRatio === null ? true : utilizationRatio <= 1.0,
  };
}

/**
 * Evaluates AISC 360-22 Section J2.4 directional fillet weld throat strength (LRFD phi = 0.75).
 */
export function analyzeAiscFilletWeld(
  input: AiscFilletWeldInput,
): AiscFilletWeldResult {
  assertAllFiniteFields(input, 'analyzeAiscFilletWeld');
  if (input.weldLegMm <= 0 || input.weldLengthMm <= 0 || input.electrodeFexxMpa <= 0) {
    throw new Error('weldLegMm, weldLengthMm, and electrodeFexxMpa must be positive.');
  }
  const angle = Math.min(90, Math.max(0, input.loadAngleDeg ?? 0));
  const effectiveThroatMm = input.weldLegMm * Math.SQRT1_2;
  const effectiveAreaMm2 = effectiveThroatMm * input.weldLengthMm;
  const directionalStrengthFactor = 1.0 + 0.5 * Math.pow(Math.sin(angle * DEG_TO_RAD), 1.5);
  const nominalWeldStressMpa = 0.6 * input.electrodeFexxMpa * directionalStrengthFactor;
  const nominalCapacityKn = (nominalWeldStressMpa * effectiveAreaMm2) / 1000;
  const designCapacityLrfdKn = 0.75 * nominalCapacityKn;
  const utilizationRatio =
    input.factoredDemandKn !== undefined && designCapacityLrfdKn > 0
      ? input.factoredDemandKn / designCapacityLrfdKn
      : null;

  return {
    effectiveThroatMm,
    effectiveAreaMm2,
    directionalStrengthFactor,
    nominalWeldStressMpa,
    nominalCapacityKn,
    designCapacityLrfdKn,
    utilizationRatio,
    passes: utilizationRatio === null ? true : utilizationRatio <= 1.0,
  };
}

/**
 * Evaluates a concentric wide-flange steel column base plate per AISC Design Guide 1 (LRFD):
 * concrete pedestal bearing with confinement factor sqrt(A2/A1) <= 2 and cantilevered plate thickness.
 */
export function analyzeColumnBasePlateAisc(
  input: AiscColumnBasePlateInput,
): AiscColumnBasePlateResult {
  assertAllFiniteFields(input, 'analyzeColumnBasePlateAisc');
  if (
    input.factoredAxialLoadKn <= 0 ||
    input.plateLengthNMm <= 0 ||
    input.plateWidthBMm <= 0 ||
    input.columnDepthMm <= 0 ||
    input.columnFlangeWidthMm <= 0 ||
    input.plateFyMpa <= 0 ||
    input.concreteFcMpa <= 0
  ) {
    throw new Error('All base plate dimensions, loads, and strengths must be positive.');
  }

  const a1 = input.plateLengthNMm * input.plateWidthBMm;
  const a2 = Math.max(a1, input.concreteSupportAreaMm2 ?? a1);
  const confinementFactor = Math.min(2.0, Math.sqrt(a2 / a1));

  // phi_c * P_p = 0.65 * 0.85 * f'c * A1 * min(2, sqrt(A2/A1))
  const concreteBearingDesignCapacityKn =
    (0.65 * 0.85 * input.concreteFcMpa * a1 * confinementFactor) / 1000;
  const concreteBearingPass = input.factoredAxialLoadKn <= concreteBearingDesignCapacityKn;

  const m = Math.max(0, (input.plateLengthNMm - 0.95 * input.columnDepthMm) / 2);
  const n = Math.max(0, (input.plateWidthBMm - 0.8 * input.columnFlangeWidthMm) / 2);
  const nPrime = Math.sqrt(input.columnDepthMm * input.columnFlangeWidthMm) / 4;

  const xRaw =
    ((4 * input.columnDepthMm * input.columnFlangeWidthMm) /
      Math.pow(input.columnDepthMm + input.columnFlangeWidthMm, 2)) *
    (input.factoredAxialLoadKn / concreteBearingDesignCapacityKn);
  const x = Math.min(1.0, Math.max(0, xRaw));
  const lambda = Math.min(1.0, (2 * Math.sqrt(x)) / (1 + Math.sqrt(1 - x)));
  const cantileverLambdaNPrime = lambda * nPrime;
  const governingCantileverMm = Math.max(m, n, cantileverLambdaNPrime);

  // t_req = l * sqrt(2 * P_u[N] / (0.9 * F_y[MPa] * B * N))
  const requiredThicknessMm =
    governingCantileverMm *
    Math.sqrt((2 * input.factoredAxialLoadKn * 1000) / (0.9 * input.plateFyMpa * a1));

  const thicknessPass =
    input.providedPlateThicknessMm === undefined
      ? true
      : input.providedPlateThicknessMm >= requiredThicknessMm;

  return {
    plateAreaA1Mm2: a1,
    confinementFactor,
    concreteBearingDesignCapacityKn,
    concreteBearingPass,
    cantileverM: m,
    cantileverN: n,
    cantileverLambdaNPrime,
    governingCantileverMm,
    requiredThicknessMm,
    thicknessPass,
    overallPass: concreteBearingPass && thicknessPass,
  };
}
