/**
 * Wave 34 Item 4 (#2462): Geotechnical Shallow Footing Bearing & Retaining Wall Stability.
 *
 * Implements Meyerhof (1963) / Terzaghi / Rankine geotechnical foundation engineering:
 *   - Meyerhof bearing capacity factors (N_c, N_q, N_gamma) & shape factors (s_c, s_q, s_gamma)
 *   - Groundwater table submergence reduction & Meyerhof effective footing width B' = B - 2*e
 *   - Rankine active/passive earth pressure coefficients K_a, K_p
 *   - Cantilever retaining wall overturning, sliding, middle-third eccentricity & toe/heel bearing checks
 */

const DEG2RAD = Math.PI / 180;
const GAMMA_WATER_KN_M3 = 9.81;

export interface ShallowFootingInput {
  /** Footing width B (m, > 0). */
  readonly widthM: number;
  /** Footing length L (m, >= widthM). */
  readonly lengthM: number;
  /** Embedment depth D_f below grade (m, >= 0). */
  readonly embedmentDepthM: number;
  /** Soil cohesion c (kPa, >= 0). */
  readonly cohesionKPa: number;
  /** Soil internal friction angle phi (deg, 0..48). */
  readonly frictionAngleDeg: number;
  /** Soil moist/bulk unit weight gamma (kN/m^3, > 0). */
  readonly soilUnitWeightKNPerM3: number;
  /** Applied vertical column load Q (kN, > 0). */
  readonly appliedLoadKN: number;
  /** Optional one-way load eccentricity along width e_B (m, 0 <= e_B < B/2, default 0). */
  readonly eccentricityM?: number;
  /** Optional groundwater table depth below grade (m; omitted = deep dry soil). */
  readonly waterTableDepthM?: number;
  /** Required bearing capacity safety factor (default 3.0). */
  readonly requiredSafetyFactor?: number;
}

export interface ShallowFootingResult {
  readonly nc: number;
  readonly nq: number;
  readonly nGamma: number;
  readonly effectiveWidthM: number;
  readonly overburdenStressKPa: number;
  readonly ultimateBearingCapacityKPa: number;
  readonly allowableBearingCapacityKPa: number;
  readonly appliedBearingPressureKPa: number;
  readonly bearingSafetyFactor: number;
  readonly passesBearing: boolean;
}

export interface RetainingWallInput {
  /** Retained backfill height H above base bottom (m, > 0). */
  readonly wallHeightM: number;
  /** Footing base width B (m, > 0). */
  readonly baseWidthM: number;
  /** Total stabilizing vertical weight per unit length W (kN/m, > 0; wall + backfill on heel). */
  readonly stabilizingWeightKNPerM: number;
  /** Horizontal distance from toe to line of action of W (m, 0 < x_W < B). */
  readonly weightLeverArmFromToeM: number;
  /** Granular backfill bulk unit weight gamma (kN/m^3, > 0). */
  readonly backfillUnitWeightKNPerM3: number;
  /** Granular backfill internal friction angle phi (deg, 15..45). */
  readonly backfillFrictionAngleDeg: number;
  /** Uniform surface surcharge q_s behind wall (kPa, default 0). */
  readonly surchargeKPa?: number;
  /** Base-to-soil friction angle delta_b (deg, default 2/3 * phi). */
  readonly baseFrictionAngleDeg?: number;
  /** Optional passive soil depth in front of toe D_toe (m, default 0). */
  readonly passiveToeDepthM?: number;
  /** Optional allowable foundation bearing pressure (kPa) for toe check. */
  readonly allowableBearingKPa?: number;
}

export interface RetainingWallResult {
  readonly rankineKa: number;
  readonly rankineKp: number;
  readonly activeSoilThrustKNPerM: number;
  readonly surchargeThrustKNPerM: number;
  readonly totalHorizontalThrustKNPerM: number;
  readonly passiveResistanceKNPerM: number;
  readonly overturningMomentKNmPerM: number;
  readonly resistingMomentKNmPerM: number;
  readonly overturningSafetyFactor: number;
  readonly slidingSafetyFactor: number;
  readonly eccentricityFromCenterM: number;
  readonly withinMiddleThird: boolean;
  readonly toePressureKPa: number;
  readonly heelPressureKPa: number;
  readonly passesOverturning: boolean;
  readonly passesSliding: boolean;
  readonly passesBearing: boolean;
  readonly overallStable: boolean;
}

export function evaluateShallowFootingBearing(
  input: ShallowFootingInput,
): ShallowFootingResult {
  if (input.widthM <= 0 || input.lengthM < input.widthM) {
    throw new Error('lengthM must be >= positive widthM');
  }
  if (input.embedmentDepthM < 0 || input.cohesionKPa < 0) {
    throw new Error('embedmentDepthM and cohesionKPa must be >= 0');
  }
  if (input.frictionAngleDeg < 0 || input.frictionAngleDeg > 48) {
    throw new Error('frictionAngleDeg must be in [0, 48]');
  }
  if (input.soilUnitWeightKNPerM3 <= 0 || input.appliedLoadKN <= 0) {
    throw new Error('soilUnitWeightKNPerM3 and appliedLoadKN must be positive');
  }
  const eB = input.eccentricityM ?? 0;
  if (eB < 0 || eB >= input.widthM / 2) {
    throw new Error('eccentricityM must be in [0, widthM / 2)');
  }
  const reqFs = input.requiredSafetyFactor ?? 3.0;

  const phi = input.frictionAngleDeg * DEG2RAD;
  const tanPhi = Math.tan(phi);
  const kp = Math.pow(Math.tan(Math.PI / 4 + phi / 2), 2);

  // Meyerhof (1963) bearing capacity factors
  const nq = kp * Math.exp(Math.PI * tanPhi);
  const nc = input.frictionAngleDeg < 1e-6 ? 5.14159 : (nq - 1) / tanPhi;
  const nGamma = input.frictionAngleDeg < 1e-6 ? 0 : (nq - 1) * Math.tan(1.4 * phi);

  const bEff = input.widthM - 2 * eB;
  const ratioBL = bEff / input.lengthM;
  // Meyerhof shape factors
  const sc = 1 + 0.2 * kp * ratioBL;
  const sq = input.frictionAngleDeg > 10 ? 1 + 0.1 * kp * ratioBL : 1.0;
  const sGamma = sq;

  // Groundwater effect on overburden q and below-base unit weight gamma_eff
  const gamma = input.soilUnitWeightKNPerM3;
  const gammaSub = Math.max(1.0, gamma - GAMMA_WATER_KN_M3);
  const df = input.embedmentDepthM;
  const zw = input.waterTableDepthM;

  let overburdenStressKPa = gamma * df;
  let gammaEffBase = gamma;
  if (zw !== undefined) {
    if (zw <= df) {
      overburdenStressKPa = gamma * Math.max(0, zw) + gammaSub * (df - Math.max(0, zw));
      gammaEffBase = gammaSub;
    } else if (zw < df + bEff) {
      const dw = zw - df;
      gammaEffBase = gammaSub + (dw / bEff) * (gamma - gammaSub);
    }
  }

  const ultimateBearingCapacityKPa =
    input.cohesionKPa * nc * sc +
    overburdenStressKPa * nq * sq +
    0.5 * gammaEffBase * bEff * nGamma * sGamma;

  const allowableBearingCapacityKPa = ultimateBearingCapacityKPa / reqFs;
  const appliedBearingPressureKPa = input.appliedLoadKN / (bEff * input.lengthM);
  const bearingSafetyFactor = ultimateBearingCapacityKPa / appliedBearingPressureKPa;

  return {
    nc,
    nq,
    nGamma,
    effectiveWidthM: bEff,
    overburdenStressKPa,
    ultimateBearingCapacityKPa,
    allowableBearingCapacityKPa,
    appliedBearingPressureKPa,
    bearingSafetyFactor,
    passesBearing: bearingSafetyFactor >= reqFs,
  };
}

export function evaluateCantileverRetainingWall(
  input: RetainingWallInput,
): RetainingWallResult {
  const H = input.wallHeightM;
  const B = input.baseWidthM;
  const W = input.stabilizingWeightKNPerM;
  const xW = input.weightLeverArmFromToeM;
  const gamma = input.backfillUnitWeightKNPerM3;
  const phiDeg = input.backfillFrictionAngleDeg;

  if (H <= 0 || B <= 0 || W <= 0 || gamma <= 0) {
    throw new Error('wallHeightM, baseWidthM, stabilizingWeightKNPerM, and backfillUnitWeightKNPerM3 must be positive');
  }
  if (xW <= 0 || xW >= B) throw new Error('weightLeverArmFromToeM must lie strictly inside (0, baseWidthM)');
  if (phiDeg <= 0 || phiDeg >= 50) throw new Error('backfillFrictionAngleDeg must be in (0, 50)');

  const qS = input.surchargeKPa ?? 0;
  const deltaB = (input.baseFrictionAngleDeg ?? (2 / 3) * phiDeg) * DEG2RAD;
  const dToe = input.passiveToeDepthM ?? 0;
  if (qS < 0 || dToe < 0) throw new Error('surchargeKPa and passiveToeDepthM must be >= 0');

  const phi = phiDeg * DEG2RAD;
  const rankineKa = Math.pow(Math.tan(Math.PI / 4 - phi / 2), 2);
  const rankineKp = Math.pow(Math.tan(Math.PI / 4 + phi / 2), 2);

  const activeSoilThrustKNPerM = 0.5 * rankineKa * gamma * H * H;
  const surchargeThrustKNPerM = rankineKa * qS * H;
  const totalHorizontalThrustKNPerM = activeSoilThrustKNPerM + surchargeThrustKNPerM;
  const passiveResistanceKNPerM = 0.5 * rankineKp * gamma * dToe * dToe;

  const overturningMomentKNmPerM =
    activeSoilThrustKNPerM * (H / 3) + surchargeThrustKNPerM * (H / 2);
  const resistingMomentKNmPerM = W * xW;
  const overturningSafetyFactor = resistingMomentKNmPerM / overturningMomentKNmPerM;

  const slidingResistance = W * Math.tan(deltaB) + passiveResistanceKNPerM;
  const slidingSafetyFactor = slidingResistance / totalHorizontalThrustKNPerM;

  const xNet = (resistingMomentKNmPerM - overturningMomentKNmPerM) / W;
  const eccentricityFromCenterM = B / 2 - xNet;
  const withinMiddleThird = Math.abs(eccentricityFromCenterM) <= B / 6;

  let toePressureKPa: number;
  let heelPressureKPa: number;
  if (withinMiddleThird) {
    toePressureKPa = (W / B) * (1 + (6 * eccentricityFromCenterM) / B);
    heelPressureKPa = (W / B) * (1 - (6 * eccentricityFromCenterM) / B);
  } else if (xNet > 0) {
    // Triangular bearing distribution (heel lifts off -> zero tension)
    toePressureKPa = (2 * W) / (3 * xNet);
    heelPressureKPa = 0;
  } else {
    toePressureKPa = Infinity;
    heelPressureKPa = 0;
  }

  const passesOverturning = overturningSafetyFactor >= 2.0;
  const passesSliding = slidingSafetyFactor >= 1.5;
  const passesBearing =
    input.allowableBearingKPa !== undefined
      ? toePressureKPa <= input.allowableBearingKPa
      : Number.isFinite(toePressureKPa);

  return {
    rankineKa,
    rankineKp,
    activeSoilThrustKNPerM,
    surchargeThrustKNPerM,
    totalHorizontalThrustKNPerM,
    passiveResistanceKNPerM,
    overturningMomentKNmPerM,
    resistingMomentKNmPerM,
    overturningSafetyFactor,
    slidingSafetyFactor,
    eccentricityFromCenterM,
    withinMiddleThird,
    toePressureKPa,
    heelPressureKPa,
    passesOverturning,
    passesSliding,
    passesBearing,
    overallStable: passesOverturning && passesSliding && withinMiddleThird && passesBearing,
  };
}
