/**
 * Hydraulic Ogee Overflow Spillway & USBR Stilling Basin Solver
 *
 * Benchmarks HEC-RAS & USBR "Design of Small Dams" (Chapter IX):
 * - USBR ogee crest discharge rating Q = C * Le * He^(3/2) with pier/abutment end contractions
 * - WES/Creager downstream ogee crest profile coordinates y(x)
 * - Supercritical toe depth y1 & Froude number Fr1 via exact energy balance
 * - Belanger sequent depth y2, hydraulic jump energy dissipation & USBR basin length
 */

export type UsbrStillingBasinType = 'type_I_free_jump' | 'type_II_high_velocity' | 'type_III_baffled';

export interface OgeeSpillwayInput {
  /** Ogee crest design head H_d (m) */
  designHeadHdM: number;
  /** Actual operating total energy head above crest H_e (m) */
  operatingHeadHeM: number;
  /** Net clear spillway crest length L excluding piers (m) */
  netCrestLengthM: number;
  /** Upstream dam height P from approach floor to spillway crest (m) */
  crestHeightAboveApronPM: number;
  /** Vertical drop Z from spillway crest to stilling basin floor (m) */
  crestToBasinDropZM: number;
  /** Number of intermediate bridge/gate piers N (default 0) */
  numberOfPiers?: number;
  /** Pier contraction coefficient K_p (default 0.01 for rounded-nose piers) */
  pierContractionCoeffKp?: number;
  /** Abutment contraction coefficient K_a (default 0.10 for rounded abutments) */
  abutmentContractionCoeffKa?: number;
  /** Fraction of total head lost to friction along spillway chute (default 0.10) */
  chuteHeadLossFraction?: number;
  /** Optional downstream river tailwater depth y_tw (m) for jump containment check */
  tailwaterDepthM?: number;
}

export interface OgeeSpillwayResult {
  /** Effective spillway crest length L_e after pier & abutment contractions (m) */
  effectiveCrestLengthM: number;
  /** Head ratio H_e / H_d */
  headRatioHeOverHd: number;
  /** Discharge coefficient C (m^(1/2)/s) */
  dischargeCoeffC: number;
  /** Total spillway flood discharge Q (m^3/s) */
  totalDischargeM3PerS: number;
  /** Unit spillway discharge q = Q / L (m^2/s) */
  unitDischargeM2PerS: number;
  /** Critical flow depth y_c = (q^2 / g)^(1/3) (m) */
  criticalDepthM: number;
  /** Supercritical toe flow depth y_1 entering stilling basin (m) */
  toeDepthY1M: number;
  /** Supercritical toe flow velocity V_1 (m/s) */
  toeVelocityV1MPerS: number;
  /** Incoming stilling basin Froude number Fr_1 */
  toeFroudeNumberFr1: number;
  /** Belanger conjugate (sequent) tailwater depth y_2 (m) */
  sequentDepthY2M: number;
  /** Energy head dissipated across hydraulic jump Delta_E (m) */
  jumpEnergyLossM: number;
  /** Fractional energy dissipation efficiency Delta_E / E_1 */
  energyDissipationEfficiency: number;
  /** Hydraulic power dissipated in stilling basin (MW) */
  dissipatedPowerMw: number;
  /** Recommended USBR stilling basin type & apron length (m) */
  recommendedBasinType: UsbrStillingBasinType;
  recommendedBasinLengthM: number;
  /** True when tailwater depth >= sequent depth y_2 (or tailwater not specified) */
  jumpContainedByTailwater: boolean;
}

const GRAVITY_M_PER_S2 = 9.80665;
const WATER_DENSITY_KG_PER_M3 = 1000;

/**
 * Evaluates the WES/USBR standard vertical-upstream-face downstream ogee spillway
 * crest profile y(x) (m, negative downward from crest apex at x = 0, y = 0).
 */
export function evaluateWesOgeeProfileY(xDownstreamM: number, designHeadHdM: number): number {
  if (xDownstreamM < 0 || designHeadHdM <= 0) {
    throw new Error('Downstream distance x must be >= 0 and design head Hd must be > 0');
  }
  if (xDownstreamM === 0) return 0;
  return -0.5 * designHeadHdM * Math.pow(xDownstreamM / designHeadHdM, 1.85);
}

/**
 * Analyzes an USBR ogee overflow spillway discharge rating and downstream stilling basin
 * hydraulic jump energy dissipation.
 */
export function analyzeOgeeSpillway(input: OgeeSpillwayInput): OgeeSpillwayResult {
  const {
    designHeadHdM: hd,
    operatingHeadHeM: he,
    netCrestLengthM: L,
    crestHeightAboveApronPM: P,
    crestToBasinDropZM: Z,
    numberOfPiers: N = 0,
    pierContractionCoeffKp: kp = 0.01,
    abutmentContractionCoeffKa: ka = 0.1,
    chuteHeadLossFraction = 0.1,
    tailwaterDepthM,
  } = input;

  if (hd <= 0 || he <= 0 || L <= 0 || P <= 0 || Z <= 0) {
    throw new Error('Design head, operating head, crest length, P, and drop Z must be positive');
  }
  if (!Number.isInteger(N) || N < 0 || kp < 0 || ka < 0) {
    throw new Error('Pier count must be an integer >= 0 and contraction coefficients >= 0');
  }
  if (chuteHeadLossFraction < 0 || chuteHeadLossFraction >= 0.6) {
    throw new Error('Chute head loss fraction must lie in [0, 0.6)');
  }

  const effectiveCrestLengthM = L - 2 * (N * kp + ka) * he;
  if (effectiveCrestLengthM <= 0) {
    throw new Error('Effective crest length Le <= 0 due to excessive pier/abutment contractions');
  }

  const headRatioHeOverHd = he / hd;
  const approachFactor = 0.93 + 0.07 * Math.min(1, P / (1.33 * hd));
  const cDesign = 2.18 * approachFactor;
  const dischargeCoeffC = cDesign * Math.pow(headRatioHeOverHd, 0.12);

  const totalDischargeM3PerS = dischargeCoeffC * effectiveCrestLengthM * Math.pow(he, 1.5);
  const unitDischargeM2PerS = totalDischargeM3PerS / L;
  const criticalDepthM = Math.cbrt((unitDischargeM2PerS * unitDischargeM2PerS) / GRAVITY_M_PER_S2);

  // Solve supercritical toe depth y1 < yc satisfying y1 + q^2/(2*g*y1^2) = E1
  const e1Available = (1 - chuteHeadLossFraction) * (Z + he);
  const minEnergy = 1.5 * criticalDepthM;
  if (e1Available <= minEnergy) {
    throw new Error('Available specific energy at stilling basin toe is insufficient for supercritical flow');
  }

  let y1 = unitDischargeM2PerS / Math.sqrt(2 * GRAVITY_M_PER_S2 * e1Available);
  for (let i = 0; i < 30; i++) {
    const f = y1 + (unitDischargeM2PerS * unitDischargeM2PerS) / (2 * GRAVITY_M_PER_S2 * y1 * y1) - e1Available;
    const df = 1 - (unitDischargeM2PerS * unitDischargeM2PerS) / (GRAVITY_M_PER_S2 * y1 * y1 * y1);
    const next = y1 - f / df;
    if (Math.abs(next - y1) < 1e-12) {
      y1 = next;
      break;
    }
    y1 = Math.max(1e-6, Math.min(criticalDepthM * 0.999, next));
  }

  const toeVelocityV1MPerS = unitDischargeM2PerS / y1;
  const toeFroudeNumberFr1 = toeVelocityV1MPerS / Math.sqrt(GRAVITY_M_PER_S2 * y1);
  const sequentDepthY2M = 0.5 * y1 * (Math.sqrt(1 + 8 * toeFroudeNumberFr1 * toeFroudeNumberFr1) - 1);

  const jumpEnergyLossM = Math.pow(sequentDepthY2M - y1, 3) / (4 * y1 * sequentDepthY2M);
  const energyDissipationEfficiency = jumpEnergyLossM / e1Available;
  const dissipatedPowerMw =
    (WATER_DENSITY_KG_PER_M3 * GRAVITY_M_PER_S2 * totalDischargeM3PerS * jumpEnergyLossM) / 1e6;

  let recommendedBasinType: UsbrStillingBasinType;
  let recommendedBasinLengthM: number;
  if (toeFroudeNumberFr1 > 4.5 && toeVelocityV1MPerS > 15) {
    recommendedBasinType = 'type_II_high_velocity';
    recommendedBasinLengthM = 4.3 * sequentDepthY2M;
  } else if (toeFroudeNumberFr1 > 4.5) {
    recommendedBasinType = 'type_III_baffled';
    recommendedBasinLengthM = 2.8 * sequentDepthY2M;
  } else {
    recommendedBasinType = 'type_I_free_jump';
    recommendedBasinLengthM = 6.1 * sequentDepthY2M;
  }

  const jumpContainedByTailwater =
    tailwaterDepthM === undefined ? true : tailwaterDepthM >= sequentDepthY2M;

  return {
    effectiveCrestLengthM,
    headRatioHeOverHd,
    dischargeCoeffC,
    totalDischargeM3PerS,
    unitDischargeM2PerS,
    criticalDepthM,
    toeDepthY1M: y1,
    toeVelocityV1MPerS,
    toeFroudeNumberFr1,
    sequentDepthY2M,
    jumpEnergyLossM,
    energyDissipationEfficiency,
    dissipatedPowerMw,
    recommendedBasinType,
    recommendedBasinLengthM,
    jumpContainedByTailwater,
  };
}
