import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

/**
 * Aluminum Association ADM Structural Aluminum Compression Column & Weld HAZ Solver
 *
 * Benchmarks STAAD.Pro, Dlubal RFEM & Aluminum Design Manual (ADM Ch. B & E):
 * - Extruded 6061-T6, 6063-T6, and 5083-H116 alloys with unwelded vs welded HAZ properties
 * - ADM buckling constants (B_c, D_c, C_c) for artificially aged and non-artificially aged tempers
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

function computeAdmBucklingConstants(
  fcyMpa: number,
  ecMpa: number,
  useArtificiallyAgedCurve: boolean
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

/**
 * Evaluates structural aluminum compression column buckling capacity per Aluminum
 * Association ADM (Ch. B & E), including weld heat-affected zone (HAZ) softening.
 */
export function analyzeAluminumColumnAdm(
  input: AluminumColumnAdmInput
): AluminumColumnAdmResult {
  assertAllFiniteFields(input, 'analyzeAluminumColumnAdm');
  const {
    alloy,
    grossAreaMm2: ag,
    radiusOfGyrationMm: r,
    unbracedLengthM: L,
    effectiveLengthFactorK: K = 1.0,
    weldCondition = 'unwelded',
    factoredAxialLoadKn: puKn,
    phiCompression: phi = 0.9,
  } = input;

  if (ag <= 0 || r <= 0 || L <= 0 || K <= 0 || puKn < 0 || phi <= 0 || phi > 1) {
    throw new Error('Column area, radius of gyration, length, K-factor, load, and phi must be valid');
  }

  const props = assertOwnKey(ALLOY_PROPS, alloy, 'alloy');
  const slendernessRatio = (K * L * 1000) / r;

  const useHazForBuckling = weldCondition === 'welded_interior_or_full';
  const effectiveFcyMpa = useHazForBuckling ? props.fcyWeldedMpa : props.fcyUnweldedMpa;
  const useAgedCurve = props.artificiallyAged && !useHazForBuckling;

  const { bc, dc, cc } = computeAdmBucklingConstants(effectiveFcyMpa, props.ecMpa, useAgedCurve);

  let nominalCriticalStressMpa: number;
  let governingRegime: AluminumColumnRegime;

  if (slendernessRatio >= cc) {
    nominalCriticalStressMpa = (Math.PI * Math.PI * props.ecMpa) / (slendernessRatio * slendernessRatio);
    governingRegime = 'elastic_euler_buckling';
  } else {
    const inelastic = bc - dc * slendernessRatio;
    if (inelastic >= effectiveFcyMpa) {
      nominalCriticalStressMpa = effectiveFcyMpa;
      governingRegime = 'yielding';
    } else {
      nominalCriticalStressMpa = inelastic;
      governingRegime = 'inelastic_buckling';
    }
  }

  // ADM E.2: welded ends only cap yielding at welded HAZ F_cy,w while column buckling uses unwelded curve
  if (weldCondition === 'welded_ends_only' && nominalCriticalStressMpa > props.fcyWeldedMpa) {
    nominalCriticalStressMpa = props.fcyWeldedMpa;
    governingRegime = 'yielding';
  }

  const nominalAxialCapacityKn = (nominalCriticalStressMpa * ag) / 1000;
  const designAxialCapacityKn = phi * nominalAxialCapacityKn;
  const utilizationRatio = puKn / designAxialCapacityKn;
  const isAdequate = utilizationRatio <= 1.0 + 1e-9;

  return {
    alloy,
    weldCondition,
    effectiveFcyMpa: weldCondition === 'unwelded' ? props.fcyUnweldedMpa : props.fcyWeldedMpa,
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
