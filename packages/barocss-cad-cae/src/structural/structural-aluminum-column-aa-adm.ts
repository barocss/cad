import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

/**
 * Aluminum Association ADM Structural Aluminum Compression Column & Weld HAZ Solver
 *
 * Reference formulation: Aluminum Design Manual (ADM 2020 Ch. B & E):
 * - Extruded 6061-T6, 6063-T6, and 5083-H116 alloys with unwelded vs welded HAZ properties
 * - ADM buckling constants (B_c, D_c, C_c) for artificially aged (Table B.4.2) and
 *   non-artificially aged / welded HAZ (Table B.4.1) tempers
 * - ADM Section E.3.1 Eq. E.3-1 welded member buckling capacity (including full-perimeter end welds)
 * - Yielding, inelastic straight-line buckling, and Euler elastic buckling limit states
 * - LRFD available axial capacity phi*P_n, demand utilization, and governing buckling regime
 */

export type AluminumStructuralAlloy = '6061-T6' | '6063-T6' | '5083-H116';
export type AluminumWeldCondition = 'unwelded' | 'welded_ends_only' | 'welded_interior_or_full';
export type AluminumColumnRegime = 'yielding' | 'inelastic_buckling' | 'elastic_euler_buckling';

export interface AluminumColumnAdmInput {
  /** Structural aluminum alloy and temper */
  alloy: AluminumStructuralAlloy;
  /** Gross cross-sectional area A_g (mm^2) */
  grossAreaMm2: number;
  /** Governing radius of gyration r (mm) */
  radiusOfGyrationMm: number;
  /** Unbraced column length L (m) */
  unbracedLengthM: number;
  /** Effective length factor K (default 1.0 pinned-pinned) */
  effectiveLengthFactorK?: number;
  /** Welding condition affecting Heat-Affected Zone (HAZ) strength (default 'unwelded') */
  weldCondition?: AluminumWeldCondition;
  /** Optional HAZ area ratio A_wz / A_g in (0, 1] for partial end welds (default 1.0 full-section weld) */
  weldAreaRatio?: number;
  /** Factored axial compression demand P_u (kN) */
  factoredAxialLoadKn: number;
  /** LRFD column compression resistance factor phi_c (default 0.90 per ADM) */
  phiCompression?: number;
}

export interface AluminumColumnAdmResult {
  alloy: AluminumStructuralAlloy;
  weldCondition: AluminumWeldCondition;
  /** Effective compressive yield strength F_cy (MPa) and compressive modulus E_c (MPa) */
  effectiveFcyMpa: number;
  compressiveModulusMpa: number;
  /** Effective slenderness ratio lambda = K * L / r */
  slendernessRatio: number;
  /** ADM buckling constants B_c (MPa), D_c (MPa), and slenderness transition C_c */
  bucklingConstBcMpa: number;
  bucklingConstDcMpa: number;
  slendernessLimitCc: number;
  /** Nominal critical buckling stress F_c (MPa) and governing buckling regime */
  nominalCriticalStressMpa: number;
  governingRegime: AluminumColumnRegime;
  /** Nominal capacity P_n (kN) and LRFD design capacity phi*P_n (kN) */
  nominalAxialCapacityKn: number;
  designAxialCapacityKn: number;
  /** Axial demand utilization ratio P_u / (phi*P_n) */
  utilizationRatio: number;
  /** True when P_u <= phi*P_n */
  isAdequate: boolean;
}

interface AlloyProps {
  ecMpa: number;
  fcyUnweldedMpa: number;
  fcyWeldedMpa: number;
  artificiallyAged: boolean;
}

const ALLOY_PROPS: Record<AluminumStructuralAlloy, AlloyProps> = {
  '6061-T6': {
    ecMpa: 69600,
    fcyUnweldedMpa: 240,
    fcyWeldedMpa: 105,
    artificiallyAged: true,
  },
  '6063-T6': {
    ecMpa: 69600,
    fcyUnweldedMpa: 170,
    fcyWeldedMpa: 55,
    artificiallyAged: true,
  },
  '5083-H116': {
    ecMpa: 71000,
    fcyUnweldedMpa: 215,
    fcyWeldedMpa: 165,
    artificiallyAged: false,
  },
};

const VALID_WELD_CONDITIONS: Record<AluminumWeldCondition, true> = {
  unwelded: true,
  welded_ends_only: true,
  welded_interior_or_full: true,
};

function computeAdmBucklingConstants(
  fcyMpa: number,
  ecMpa: number,
  useArtificiallyAgedCurve: boolean,
): { bc: number; dc: number; cc: number } {
  if (useArtificiallyAgedCurve) {
    // ADM Table B.4.2 (2250 ksi = 15513 MPa)
    const bc = fcyMpa * (1 + Math.sqrt(fcyMpa / 15513));
    const dc = (bc / 10) * Math.sqrt(bc / ecMpa);
    const cc = (0.41 * bc) / dc;
    return { bc, dc, cc };
  }
  // ADM Table B.4.1 non-artificially-aged & welded HAZ (1000 ksi = 6895 MPa)
  const bc = fcyMpa * (1 + Math.sqrt(fcyMpa / 6895));
  const dc = (bc / 20) * Math.sqrt((6 * bc) / ecMpa);
  const cc = (2 * bc) / (3 * dc);
  return { bc, dc, cc };
}

function evaluateColumnBucklingStress(
  slendernessRatio: number,
  fcyMpa: number,
  ecMpa: number,
  bc: number,
  dc: number,
  cc: number,
): { fcMpa: number; regime: AluminumColumnRegime } {
  if (slendernessRatio >= cc) {
    return {
      fcMpa: (Math.PI * Math.PI * ecMpa) / (slendernessRatio * slendernessRatio),
      regime: 'elastic_euler_buckling',
    };
  }
  const inelastic = bc - dc * slendernessRatio;
  if (inelastic >= fcyMpa) {
    return { fcMpa: fcyMpa, regime: 'yielding' };
  }
  return { fcMpa: inelastic, regime: 'inelastic_buckling' };
}

/**
 * Evaluates structural aluminum compression column buckling capacity per Aluminum
 * Association ADM (Ch. B & E), including weld heat-affected zone (HAZ) softening.
 */
export function analyzeAluminumColumnAdm(
  input: AluminumColumnAdmInput,
): AluminumColumnAdmResult {
  assertAllFiniteFields(input, 'analyzeAluminumColumnAdm');
  const {
    alloy,
    grossAreaMm2: ag,
    radiusOfGyrationMm: r,
    unbracedLengthM: L,
    effectiveLengthFactorK: K = 1.0,
    weldCondition = 'unwelded',
    weldAreaRatio = 1.0,
    factoredAxialLoadKn: puKn,
    phiCompression: phi = 0.9,
  } = input;

  if (
    ag <= 0 ||
    r <= 0 ||
    L <= 0 ||
    K <= 0 ||
    puKn < 0 ||
    phi <= 0 ||
    phi > 1 ||
    weldAreaRatio <= 0 ||
    weldAreaRatio > 1
  ) {
    throw new RangeError('Column area, radius of gyration, length, K-factor, weldAreaRatio, load, and phi must be valid');
  }

  const props = assertOwnKey(ALLOY_PROPS, alloy, 'alloy');
  assertOwnKey(VALID_WELD_CONDITIONS, weldCondition, 'weldCondition');

  const slendernessRatio = (K * L * 1000) / r;

  // ADM 2020 Section E.3.1 Eq. E.3-1: welded members use HAZ buckling constants (Table B.4.1, F_cyw)
  // across the HAZ area fraction A_wz / A_g (1.0 for full-section welds, including full-perimeter end welds).
  const isWelded = weldCondition !== 'unwelded';
  const effectiveFcyMpa = isWelded ? props.fcyWeldedMpa : props.fcyUnweldedMpa;
  const useAgedCurve = props.artificiallyAged && !isWelded;

  const { bc, dc, cc } = computeAdmBucklingConstants(effectiveFcyMpa, props.ecMpa, useAgedCurve);
  const hazEval = evaluateColumnBucklingStress(
    slendernessRatio,
    effectiveFcyMpa,
    props.ecMpa,
    bc,
    dc,
    cc,
  );

  let nominalCriticalStressMpa = hazEval.fcMpa;
  const governingRegime: AluminumColumnRegime = hazEval.regime;

  if (weldCondition === 'welded_ends_only' && weldAreaRatio < 1.0 && K <= 1.0) {
    const unweldedConsts = computeAdmBucklingConstants(
      props.fcyUnweldedMpa,
      props.ecMpa,
      props.artificiallyAged,
    );
    const unweldedEval = evaluateColumnBucklingStress(
      slendernessRatio,
      props.fcyUnweldedMpa,
      props.ecMpa,
      unweldedConsts.bc,
      unweldedConsts.dc,
      unweldedConsts.cc,
    );
    nominalCriticalStressMpa =
      weldAreaRatio * hazEval.fcMpa + (1 - weldAreaRatio) * unweldedEval.fcMpa;
  }

  const nominalAxialCapacityKn = (nominalCriticalStressMpa * ag) / 1000;
  const designAxialCapacityKn = phi * nominalAxialCapacityKn;
  const utilizationRatio = puKn / designAxialCapacityKn;
  const isAdequate = utilizationRatio <= 1.0 + 1e-9;

  return {
    alloy,
    weldCondition,
    effectiveFcyMpa,
    compressiveModulusMpa: props.ecMpa,
    slendernessRatio,
    bucklingConstBcMpa: bc,
    bucklingConstDcMpa: dc,
    slendernessLimitCc: cc,
    nominalCriticalStressMpa,
    governingRegime,
    nominalAxialCapacityKn,
    designAxialCapacityKn,
    utilizationRatio,
    isAdequate,
  };
}
