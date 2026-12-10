/**
 * NDS 2018 / Eurocode 5 Bolted Timber Connection Solver (Johansen European Yield Model)
 *
 * Benchmarks RFEM Timber, ForteWEB & ANSI/AWC NDS 2018 Table 12.3.1A:
 * - Hankinson formula dowel bearing strength F_e(theta) at arbitrary angle to wood grain
 * - All six European Yield Model (EYM) failure modes (Im, Is, II, IIIm, IIIs, IV) for
 *   single-shear and double-shear timber-to-timber or steel-to-timber connections
 * - NDS reduction term R_d -> reference lateral design value Z & multi-bolt group action C_g
 */

export type TimberShearPlaneConfig = 'single_shear' | 'double_shear';
export type TimberYieldModeName = 'Im' | 'Is' | 'II' | 'IIIm' | 'IIIs' | 'IV';

export interface TimberBoltedConnectionInput {
  shearPlaneConfig: TimberShearPlaneConfig;
  /** Bolt / dowel shank diameter D (mm, e.g. 16 or 20) */
  boltDiameterMm: number;
  /** Fastener bending yield strength F_yb (MPa, e.g. 310 for ASTM A307) */
  boltBendingYieldMpa: number;
  /** Main timber member thickness l_m (mm) */
  mainMemberThicknessMm: number;
  /** Side member thickness l_s (mm, thickness of each side member) */
  sideMemberThicknessMm: number;
  /** Main member dowel bearing strength parallel to grain F_e,par,m (MPa) */
  mainBearingParallelMpa: number;
  /** Main member dowel bearing strength perpendicular to grain F_e,perp,m (MPa) */
  mainBearingPerpMpa: number;
  /** Angle of load to main member grain theta_m (degrees, 0..90, default 0) */
  mainLoadAngleDeg?: number;
  /** Side member dowel bearing strength parallel to grain F_e,par,s (MPa) */
  sideBearingParallelMpa: number;
  /** Side member dowel bearing strength perpendicular to grain (MPa, defaults to parallel for steel) */
  sideBearingPerpMpa?: number;
  /** Angle of load to side member grain theta_s (degrees, 0..90, default 0) */
  sideLoadAngleDeg?: number;
  /** Number of bolts in a single row parallel to load n (default 1) */
  boltsPerRow?: number;
  /** Number of parallel bolt rows n_rows (default 1) */
  numberOfRows?: number;
}

export interface TimberYieldModeCapacity {
  mode: TimberYieldModeName;
  /** Raw Johansen plastic yield force (kN) */
  rawYieldKn: number;
  /** NDS Table 12.3.1B reduction term R_d */
  reductionTermRd: number;
  /** NDS reference ASD lateral design value Z_mode = rawYield / R_d (kN) */
  referenceDesignValueKn: number;
}

export interface TimberBoltedConnectionResult {
  shearPlaneConfig: TimberShearPlaneConfig;
  /** Hankinson effective dowel bearing strengths (MPa) */
  effectiveMainBearingMpa: number;
  effectiveSideBearingMpa: number;
  /** Nondimensional bearing ratio R_e = F_em / F_es and thickness ratio R_t = l_m / l_s */
  ratioRe: number;
  ratioRt: number;
  /** All active Johansen yield modes evaluated */
  modes: TimberYieldModeCapacity[];
  /** Governing failure mode */
  governingMode: TimberYieldModeName;
  /** Governing raw Johansen plastic yield load per bolt (kN) */
  governingRawYieldPerBoltKn: number;
  /** Governing NDS reference lateral design value Z per bolt (kN) */
  referenceDesignValueZPerBoltKn: number;
  /** Multi-fastener row group action factor C_g */
  groupActionFactorCg: number;
  /** Total connection reference lateral design capacity across all bolts (kN) */
  totalConnectionDesignCapacityKn: number;
}

/**
 * Evaluates Hankinson's formula for timber dowel bearing strength at angle theta (deg) to grain.
 */
export function computeHankinsonBearingStrength(
  parallelStrengthMpa: number,
  perpStrengthMpa: number,
  angleToGrainDeg: number
): number {
  if (parallelStrengthMpa <= 0 || perpStrengthMpa <= 0) {
    throw new Error('Parallel and perpendicular dowel bearing strengths must be positive');
  }
  if (angleToGrainDeg < 0 || angleToGrainDeg > 90) {
    throw new Error('Angle to grain must lie in [0, 90] degrees');
  }
  const rad = (angleToGrainDeg * Math.PI) / 180;
  const s2 = Math.sin(rad) * Math.sin(rad);
  const c2 = Math.cos(rad) * Math.cos(rad);
  return (parallelStrengthMpa * perpStrengthMpa) / (parallelStrengthMpa * s2 + perpStrengthMpa * c2);
}

/**
 * Solves bolted/doweled timber connection lateral yield capacities across all active
 * Johansen European Yield Model (EYM) modes per NDS 2018 Table 12.3.1A.
 */
export function analyzeTimberBoltedConnection(
  input: TimberBoltedConnectionInput
): TimberBoltedConnectionResult {
  const {
    shearPlaneConfig,
    boltDiameterMm: D,
    boltBendingYieldMpa: fyb,
    mainMemberThicknessMm: lm,
    sideMemberThicknessMm: ls,
    mainBearingParallelMpa,
    mainBearingPerpMpa,
    mainLoadAngleDeg = 0,
    sideBearingParallelMpa,
    sideBearingPerpMpa = input.sideBearingParallelMpa,
    sideLoadAngleDeg = 0,
    boltsPerRow = 1,
    numberOfRows = 1,
  } = input;

  if (D <= 0 || fyb <= 0 || lm <= 0 || ls <= 0) {
    throw new Error('Bolt diameter, bending yield strength, and member thicknesses must be positive');
  }
  if (!Number.isInteger(boltsPerRow) || boltsPerRow < 1 || !Number.isInteger(numberOfRows) || numberOfRows < 1) {
    throw new Error('Bolts per row and number of rows must be integers >= 1');
  }

  const fem = computeHankinsonBearingStrength(
    mainBearingParallelMpa,
    mainBearingPerpMpa,
    mainLoadAngleDeg
  );
  const fes = computeHankinsonBearingStrength(
    sideBearingParallelMpa,
    sideBearingPerpMpa,
    sideLoadAngleDeg
  );

  const re = fem / fes;
  const rt = lm / ls;

  const k1 =
    (Math.sqrt(re + 2 * re * re * (1 + rt + rt * rt) + rt * rt * re * re * re) - re * (1 + rt)) /
    (1 + re);
  const k2 = -1 + Math.sqrt(2 * (1 + re) + (2 * fyb * (1 + 2 * re) * D * D) / (3 * fem * lm * lm));
  const k3 = -1 + Math.sqrt((2 * (1 + re)) / re + (2 * fyb * (2 + re) * D * D) / (3 * fem * ls * ls));

  // NDS Table 12.3.1B reduction term R_d for D >= 6.35 mm
  const maxTheta = Math.max(mainLoadAngleDeg, sideLoadAngleDeg);
  const kTheta = 1 + 0.25 * (maxTheta / 90);
  const rdModeI = 4.0 * kTheta;
  const rdModeII = 3.6 * kTheta;
  const rdModeIII_IV = 3.2 * kTheta;

  const modes: TimberYieldModeCapacity[] = [];
  const pushMode = (mode: TimberYieldModeName, rawN: number, rd: number): void => {
    const rawYieldKn = rawN / 1000;
    modes.push({
      mode,
      rawYieldKn,
      reductionTermRd: rd,
      referenceDesignValueKn: rawYieldKn / rd,
    });
  };

  if (shearPlaneConfig === 'single_shear') {
    pushMode('Im', D * lm * fem, rdModeI);
    pushMode('Is', D * ls * fes, rdModeI);
    pushMode('II', k1 * D * ls * fes, rdModeII);
    pushMode('IIIm', (k2 * D * lm * fem) / (1 + 2 * re), rdModeIII_IV);
    pushMode('IIIs', (k3 * D * ls * fem) / (2 + re), rdModeIII_IV);
    pushMode('IV', D * D * Math.sqrt((2 * fem * fyb) / (3 * (1 + re))), rdModeIII_IV);
  } else {
    pushMode('Im', D * lm * fem, rdModeI);
    pushMode('Is', 2 * D * ls * fes, rdModeI);
    pushMode('IIIs', (2 * k3 * D * ls * fem) / (2 + re), rdModeIII_IV);
    pushMode('IV', 2 * D * D * Math.sqrt((2 * fem * fyb) / (3 * (1 + re))), rdModeIII_IV);
  }

  let governing = modes[0];
  for (const m of modes) {
    if (m.referenceDesignValueKn < governing.referenceDesignValueKn) {
      governing = m;
    }
  }

  // Group action factor C_g (EC5 n_ef = n^0.9 for row parallel to grain)
  const groupActionFactorCg = boltsPerRow === 1 ? 1.0 : Math.pow(boltsPerRow, -0.1);
  const totalConnectionDesignCapacityKn =
    numberOfRows * boltsPerRow * groupActionFactorCg * governing.referenceDesignValueKn;

  return {
    shearPlaneConfig,
    effectiveMainBearingMpa: fem,
    effectiveSideBearingMpa: fes,
    ratioRe: re,
    ratioRt: rt,
    modes,
    governingMode: governing.mode,
    governingRawYieldPerBoltKn: governing.rawYieldKn,
    referenceDesignValueZPerBoltKn: governing.referenceDesignValueKn,
    groupActionFactorCg,
    totalConnectionDesignCapacityKn,
  };
}
