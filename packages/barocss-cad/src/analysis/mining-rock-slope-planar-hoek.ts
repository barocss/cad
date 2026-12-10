/**
 * Hoek & Bray (1981) Planar Rock Slope Sliding Stability & Rockbolt Reinforcement Solver
 *
 * Benchmarks Rocscience RocPlane & Hoek-Bray Rock Slope Engineering (Ch. 7):
 * - Planar daylighting rock bench geometry with optional upper-bench tension crack depth z
 * - Hydrostatic tension-crack water thrust V and sliding-plane triangular uplift U
 * - Pseudo-static horizontal seismic loading k_h and pre-tensioned rockbolt reinforcement
 * - Factor of safety FS, critical tension crack depth, and required bolt force for target FS
 */

export interface RockSlopePlanarHoekInput {
  /** Bench / slope height H (m) */
  slopeHeightM: number;
  /** Slope face dip angle psi_f (deg, e.g. 65) */
  slopeFaceAngleDeg: number;
  /** Daylighting failure plane dip angle psi_p (deg, 0 < psi_p < psi_f, e.g. 35) */
  failurePlaneAngleDeg: number;
  /** Rock mass unit weight gamma_r (kN/m^3, default 26) */
  rockUnitWeightKnPerM3?: number;
  /** Joint cohesion c (kPa, >= 0) */
  jointCohesionKpa: number;
  /** Joint friction angle phi (deg, > 0) */
  jointFrictionAngleDeg: number;
  /** Tension crack depth z in upper bench (m; omit to use Hoek-Bray dry critical depth) */
  tensionCrackDepthM?: number;
  /** Water column depth inside tension crack z_w (m, 0 <= z_w <= z; default 0 dry) */
  waterDepthInCrackM?: number;
  /** Water unit weight gamma_w (kN/m^3, default 9.81) */
  waterUnitWeightKnPerM3?: number;
  /** Pseudo-static horizontal seismic coefficient k_h (default 0) */
  seismicCoeffKh?: number;
  /** Existing pre-tensioned rockbolt anchor force per unit slope width T_b (kN/m, default 0) */
  rockboltForceKnPerM?: number;
  /** Rockbolt plunge angle below horizontal theta_b (deg, positive downward into rock, default 15) */
  rockboltPlungeAngleDeg?: number;
  /** Target minimum Factor of Safety for bolt sizing (default 1.5) */
  targetFactorOfSafety?: number;
}

export interface RockSlopePlanarHoekResult {
  /** Tension crack depth z used (m) and distance behind slope crest b (m) */
  tensionCrackDepthM: number;
  tensionCrackDistanceBehindCrestM: number;
  /** Sliding plane length A per unit width (m^2/m) */
  slidingPlaneAreaM2PerM: number;
  /** Sliding rock block weight W per unit width (kN/m) */
  blockWeightKnPerM: number;
  /** Hydrostatic thrust in tension crack V & base uplift U (kN/m) */
  crackWaterThrustKnPerM: number;
  baseWaterUpliftKnPerM: number;
  /** Effective normal force N', driving force & resisting force (kN/m) */
  effectiveNormalForceKnPerM: number;
  drivingForceKnPerM: number;
  resistingForceKnPerM: number;
  /** Computed sliding Factor of Safety FS */
  factorOfSafety: number;
  /** True when FS >= targetFactorOfSafety */
  isSlopeStable: boolean;
  /** Optimal rockbolt plunge angle below horizontal maximizing FS (deg) */
  optimalBoltPlungeAngleDeg: number;
  /** Additional rockbolt force required per unit slope width to reach targetFactorOfSafety (kN/m) */
  requiredAdditionalBoltForceKnPerM: number;
}

const DEG2RAD = Math.PI / 180;

/**
 * Evaluates Hoek & Bray (1981) planar rock slope sliding stability with water pressure,
 * seismic loading, and pre-tensioned rockbolt anchor sizing.
 */
export function analyzeRockSlopePlanarHoek(
  input: RockSlopePlanarHoekInput
): RockSlopePlanarHoekResult {
  const {
    slopeHeightM: H,
    slopeFaceAngleDeg: psiFDeg,
    failurePlaneAngleDeg: psiPDeg,
    rockUnitWeightKnPerM3: gammaR = 26,
    jointCohesionKpa: c,
    jointFrictionAngleDeg: phiDeg,
    tensionCrackDepthM,
    waterDepthInCrackM: zw = 0,
    waterUnitWeightKnPerM3: gammaW = 9.81,
    seismicCoeffKh: kh = 0,
    rockboltForceKnPerM: tb = 0,
    rockboltPlungeAngleDeg: thetaBDeg = 15,
    targetFactorOfSafety: fsTarget = 1.5,
  } = input;

  if (
    H <= 0 ||
    psiPDeg <= 0 ||
    psiFDeg <= psiPDeg ||
    psiFDeg >= 90 ||
    gammaR <= 0 ||
    c < 0 ||
    phiDeg <= 0 ||
    phiDeg >= 85 ||
    zw < 0 ||
    gammaW <= 0 ||
    kh < 0 ||
    tb < 0 ||
    fsTarget <= 0
  ) {
    throw new Error('Rock slope geometry, strength, water, seismic, and bolt inputs must be valid');
  }

  const psiF = psiFDeg * DEG2RAD;
  const psiP = psiPDeg * DEG2RAD;
  const phi = phiDeg * DEG2RAD;
  const cotF = 1 / Math.tan(psiF);
  const cotP = 1 / Math.tan(psiP);
  const tanP = Math.tan(psiP);
  const tanPhi = Math.tan(phi);

  const zMaxUpperSurface = H * (1 - cotF * tanP);
  const zCritDry = H * (1 - Math.sqrt(cotF * tanP));
  const z = tensionCrackDepthM !== undefined ? tensionCrackDepthM : zCritDry;

  if (z < 0 || z > zMaxUpperSurface + 1e-6) {
    throw new Error('Tension crack depth z must lie between 0 and H*(1 - cot(psi_f)*tan(psi_p))');
  }
  if (zw > z + 1e-9) {
    throw new Error('Water depth in tension crack cannot exceed tension crack depth z');
  }

  const tensionCrackDistanceBehindCrestM = Math.max(0, (H - z) * cotP - H * cotF);
  const slidingPlaneAreaM2PerM = (H - z) / Math.sin(psiP);
  const blockWeightKnPerM =
    0.5 * gammaR * H * H * ((1 - (z / H) * (z / H)) * cotP - cotF);

  const crackWaterThrustKnPerM = 0.5 * gammaW * zw * zw;
  const baseWaterUpliftKnPerM = 0.5 * gammaW * zw * slidingPlaneAreaM2PerM;

  const betaRad = (psiPDeg + thetaBDeg) * DEG2RAD;
  const sinP = Math.sin(psiP);
  const cosP = Math.cos(psiP);

  const normalNoBolt =
    blockWeightKnPerM * (cosP - kh * sinP) -
    baseWaterUpliftKnPerM -
    crackWaterThrustKnPerM * sinP;
  const drivingNoBolt =
    blockWeightKnPerM * (sinP + kh * cosP) + crackWaterThrustKnPerM * cosP;

  const effectiveNormalForceKnPerM = normalNoBolt + tb * Math.sin(betaRad);
  const drivingForceKnPerM = drivingNoBolt - tb * Math.cos(betaRad);
  const resistingForceKnPerM =
    c * slidingPlaneAreaM2PerM + Math.max(0, effectiveNormalForceKnPerM) * tanPhi;

  const factorOfSafety =
    drivingForceKnPerM <= 1e-9 ? 999 : resistingForceKnPerM / drivingForceKnPerM;
  const isSlopeStable = factorOfSafety + 1e-9 >= fsTarget;

  // Optimal bolt plunge angle below horizontal: psi_p + theta_opt = phi -> theta_opt = phi - psi_p
  const optimalBoltPlungeAngleDeg = phiDeg - psiPDeg;

  // Additional bolt force needed at thetaBDeg to reach targetFactorOfSafety
  const boltEffectiveness = Math.sin(betaRad) * tanPhi + fsTarget * Math.cos(betaRad);
  let requiredAdditionalBoltForceKnPerM = 0;
  if (!isSlopeStable && boltEffectiveness > 1e-6) {
    const deficit = fsTarget * drivingForceKnPerM - resistingForceKnPerM;
    requiredAdditionalBoltForceKnPerM = Math.max(0, deficit / boltEffectiveness);
  }

  return {
    tensionCrackDepthM: z,
    tensionCrackDistanceBehindCrestM,
    slidingPlaneAreaM2PerM,
    blockWeightKnPerM,
    crackWaterThrustKnPerM,
    baseWaterUpliftKnPerM,
    effectiveNormalForceKnPerM,
    drivingForceKnPerM,
    resistingForceKnPerM,
    factorOfSafety,
    isSlopeStable,
    optimalBoltPlungeAngleDeg,
    requiredAdditionalBoltForceKnPerM,
  };
}
