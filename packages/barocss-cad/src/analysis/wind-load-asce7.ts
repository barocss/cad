/**
 * ASCE 7-22 Structural Wind Loads — MWFRS Directional Procedure (Chapters 26 & 27)
 *
 * Benchmarks commercial structural CAE packages (SAP2000, ETABS, Tekla Structural Designer,
 * STAAD.Pro) with codified ASCE 7-22 wind load calculations:
 *  - Exposure Category B, C, D velocity pressure exposure coefficient K_z (Table 26.10-1)
 *  - Ground elevation factor K_e = exp(-0.000119 * z_e) (Table 26.9-1)
 *  - Velocity pressure q_z = 0.613 * K_z * K_zt * K_d * K_e * V^2 (Pa, SI)
 *  - External pressure coefficients C_p for windward wall, leeward wall (L/B), side walls,
 *    and flat/gabled roofs (h/L and slope angle theta) (Figure 27.3-1)
 *  - Internal pressure coefficient GC_pi for enclosed, partially enclosed, and open buildings
 *  - Height-integrated windward + leeward net lateral wind base shear V_wind,
 *    base overturning moment M_OT, roof uplift force, and resultant centroid height
 */

export type WindExposureCategory = 'B' | 'C' | 'D';
export type BuildingEnclosureClass = 'enclosed' | 'partially-enclosed' | 'open';

export interface WindVelocityPressureInput {
  /** Basic 3-second gust wind speed V (m/s). */
  readonly basicWindSpeedMPerS: number;
  /** Height above ground z (m). */
  readonly heightM: number;
  /** Terrain exposure category ('B' urban/suburban, 'C' open terrain, 'D' flat coastal). */
  readonly exposure: WindExposureCategory;
  /** Topographic factor K_zt (defaults to 1.0 for flat terrain). */
  readonly topographicFactorKzt?: number;
  /** Wind directionality factor K_d (defaults to 0.85 for MWFRS buildings per Table 26.6-1). */
  readonly directionalityFactorKd?: number;
  /** Ground elevation above sea level z_e (m, defaults to 0 m -> K_e = 1.0). */
  readonly groundElevationM?: number;
}

export interface WindVelocityPressureResult {
  readonly heightM: number;
  readonly exposureCoeffKz: number;
  readonly elevationFactorKe: number;
  readonly velocityPressurePa: number;
}

export interface BuildingWindLoadInput {
  /** Basic 3-second gust wind speed V (m/s). */
  readonly basicWindSpeedMPerS: number;
  /** Terrain exposure category B, C, or D. */
  readonly exposure: WindExposureCategory;
  /** Building enclosure classification (governs GC_pi). */
  readonly enclosure: BuildingEnclosureClass;
  /** Building width B perpendicular to wind direction (m). */
  readonly widthPerpendicularBM: number;
  /** Building length L parallel to wind direction (m). */
  readonly lengthParallelLM: number;
  /** Mean roof height h above ground (m). */
  readonly meanRoofHeightM: number;
  /** Roof slope angle theta (degrees, 0 = flat roof, up to 45 deg). */
  readonly roofSlopeDeg?: number;
  /** Gust-effect factor G (defaults to 0.85 for rigid structures per Section 26.11.1). */
  readonly gustEffectFactorG?: number;
  /** Topographic factor K_zt (defaults to 1.0). */
  readonly topographicFactorKzt?: number;
  /** Wind directionality factor K_d (defaults to 0.85). */
  readonly directionalityFactorKd?: number;
  /** Ground elevation above sea level (m, defaults to 0). */
  readonly groundElevationM?: number;
  /** Number of vertical integration strips along wall height (defaults to 20). */
  readonly verticalSlices?: number;
}

export interface WindHeightSlicePressure {
  readonly zBottomM: number;
  readonly zTopM: number;
  readonly zMidM: number;
  readonly kz: number;
  readonly qzPa: number;
  readonly windwardExternalPa: number;
  readonly leewardExternalPa: number;
  readonly netLateralPressurePa: number;
  readonly sliceShearForceN: number;
}

export interface BuildingWindLoadResult {
  readonly velocityPressureAtRoofQhPa: number;
  readonly exposureCoeffKh: number;
  readonly elevationFactorKe: number;
  readonly internalPressureCoeffGCpi: number;
  readonly windwardWallCp: number;
  readonly leewardWallCp: number;
  readonly sideWallCp: number;
  readonly roofWindwardCpMin: number;
  readonly roofWindwardCpMax: number;
  readonly roofLeewardCp: number;
  readonly maxWindwardNetPressurePa: number;
  readonly maxLeewardNetSuctionPa: number;
  readonly maxSideWallSuctionPa: number;
  readonly peakRoofUpliftPressurePa: number;
  readonly totalRoofUpliftForceN: number;
  readonly baseShearN: number;
  readonly baseOverturningMomentNM: number;
  readonly resultantHeightM: number;
  readonly slices: readonly WindHeightSlicePressure[];
}

interface ExposureParams {
  readonly alpha: number;
  readonly zgM: number;
  readonly zMinM: number;
}

// ASCE 7-22 Table 26.11-1 / Table 26.10-1 power-law exposure parameters (SI meters)
const EXPOSURE_TABLE: Record<WindExposureCategory, ExposureParams> = {
  B: { alpha: 7.0, zgM: 365.76, zMinM: 9.14 },
  C: { alpha: 9.5, zgM: 274.32, zMinM: 4.57 },
  D: { alpha: 11.5, zgM: 213.36, zMinM: 4.57 },
};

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
 * Computes ASCE 7-22 velocity pressure exposure coefficient K_z for Exposure B, C, or D.
 * Clamps z below 4.57 m (15 ft) per Table 26.10-1 Note 1 (and 9.14 m for Exposure B MWFRS).
 */
export function computeAsce7ExposureKz(
  heightM: number,
  exposure: WindExposureCategory,
): number {
  assertNonNegative(heightM, 'heightM');
  const params = EXPOSURE_TABLE[exposure];
  const zEff = Math.min(params.zgM, Math.max(params.zMinM, heightM));
  return 2.01 * Math.pow(zEff / params.zgM, 2 / params.alpha);
}

/**
 * Computes ASCE 7-22 Table 26.9-1 ground elevation air-density factor K_e = exp(-0.000119 * z_e).
 */
export function computeAsce7ElevationFactorKe(groundElevationM: number): number {
  if (!Number.isFinite(groundElevationM) || groundElevationM < -500 || groundElevationM > 6000) {
    throw new Error('groundElevationM must be within [-500, 6000] m');
  }
  return Math.exp(-0.000119 * Math.max(0, groundElevationM));
}

/**
 * Computes ASCE 7-22 Section 26.10.2 velocity pressure q_z (Pa) in SI units:
 * q_z = 0.613 * K_z * K_zt * K_d * K_e * V^2.
 */
export function computeWindVelocityPressure(
  input: WindVelocityPressureInput,
): WindVelocityPressureResult {
  assertPositive(input.basicWindSpeedMPerS, 'basicWindSpeedMPerS');
  assertNonNegative(input.heightM, 'heightM');
  const kzt = input.topographicFactorKzt ?? 1.0;
  const kd = input.directionalityFactorKd ?? 0.85;
  const elevM = input.groundElevationM ?? 0;
  assertPositive(kzt, 'topographicFactorKzt');
  assertPositive(kd, 'directionalityFactorKd');

  const exposureCoeffKz = computeAsce7ExposureKz(input.heightM, input.exposure);
  const elevationFactorKe = computeAsce7ElevationFactorKe(elevM);
  const velocityPressurePa =
    0.613 * exposureCoeffKz * kzt * kd * elevationFactorKe * input.basicWindSpeedMPerS * input.basicWindSpeedMPerS;

  return {
    heightM: input.heightM,
    exposureCoeffKz,
    elevationFactorKe,
    velocityPressurePa,
  };
}

/**
 * Computes ASCE 7-22 Figure 27.3-1 MWFRS external pressure coefficients C_p
 * for windward/leeward/side walls and windward/leeward roof surfaces.
 */
export function computeMwfrsExternalCp(
  lengthParallelLM: number,
  widthPerpendicularBM: number,
  meanRoofHeightM: number,
  roofSlopeDeg = 0,
): {
  readonly windwardWallCp: number;
  readonly leewardWallCp: number;
  readonly sideWallCp: number;
  readonly roofWindwardCpMin: number;
  readonly roofWindwardCpMax: number;
  readonly roofLeewardCp: number;
} {
  assertPositive(lengthParallelLM, 'lengthParallelLM');
  assertPositive(widthPerpendicularBM, 'widthPerpendicularBM');
  assertPositive(meanRoofHeightM, 'meanRoofHeightM');
  if (!Number.isFinite(roofSlopeDeg) || roofSlopeDeg < 0 || roofSlopeDeg > 60) {
    throw new Error('roofSlopeDeg must be within [0, 60] degrees');
  }

  const lOverB = lengthParallelLM / widthPerpendicularBM;
  let leewardWallCp: number;
  if (lOverB <= 1.0) {
    leewardWallCp = -0.5;
  } else if (lOverB <= 2.0) {
    leewardWallCp = -0.5 + 0.2 * (lOverB - 1.0); // -0.5 -> -0.3
  } else if (lOverB <= 4.0) {
    leewardWallCp = -0.3 + 0.05 * (lOverB - 2.0); // -0.3 -> -0.2
  } else {
    leewardWallCp = -0.2;
  }

  // Simplified ASCE 7 Fig. 27.3-1 windward/leeward roof Cp by h/L and slope angle
  const hOverL = meanRoofHeightM / lengthParallelLM;
  let roofWindwardCpMin: number;
  let roofWindwardCpMax: number;
  let roofLeewardCp: number;

  if (roofSlopeDeg < 10) {
    // Low-slope / flat roof: suction -0.9 (h/L <= 0.5) to -1.3 (h/L >= 1.0) near windward edge
    if (hOverL <= 0.5) {
      roofWindwardCpMin = -0.9;
      roofWindwardCpMax = -0.18;
      roofLeewardCp = -0.5;
    } else if (hOverL >= 1.0) {
      roofWindwardCpMin = -1.3;
      roofWindwardCpMax = -0.18;
      roofLeewardCp = -0.7;
    } else {
      const t = (hOverL - 0.5) / 0.5;
      roofWindwardCpMin = -0.9 - 0.4 * t;
      roofWindwardCpMax = -0.18;
      roofLeewardCp = -0.5 - 0.2 * t;
    }
  } else {
    // Sloped gable roof interpolation (10 deg to 45 deg)
    const slopeT = Math.min(1, (roofSlopeDeg - 10) / 35);
    roofWindwardCpMin = -0.9 + 0.9 * slopeT; // -0.9 at 10 deg -> 0.0 at 45 deg
    roofWindwardCpMax = -0.18 + 0.58 * slopeT; // -0.18 -> +0.40 at 45 deg
    roofLeewardCp = hOverL >= 1.0 ? -0.7 : -0.6;
  }

  return {
    windwardWallCp: 0.8,
    leewardWallCp,
    sideWallCp: -0.7,
    roofWindwardCpMin,
    roofWindwardCpMax,
    roofLeewardCp,
  };
}

/**
 * Full ASCE 7-22 Chapter 27 MWFRS directional wind load analysis for a rectangular building.
 */
export function analyzeBuildingWindLoadAsce7(
  input: BuildingWindLoadInput,
): BuildingWindLoadResult {
  assertPositive(input.basicWindSpeedMPerS, 'basicWindSpeedMPerS');
  assertPositive(input.widthPerpendicularBM, 'widthPerpendicularBM');
  assertPositive(input.lengthParallelLM, 'lengthParallelLM');
  assertPositive(input.meanRoofHeightM, 'meanRoofHeightM');

  const G = input.gustEffectFactorG ?? 0.85;
  const kzt = input.topographicFactorKzt ?? 1.0;
  const kd = input.directionalityFactorKd ?? 0.85;
  const elevM = input.groundElevationM ?? 0;
  const roofSlopeDeg = input.roofSlopeDeg ?? 0;
  const nSlices = input.verticalSlices ?? 20;

  assertPositive(G, 'gustEffectFactorG');
  if (!Number.isInteger(nSlices) || nSlices < 1) {
    throw new Error('verticalSlices must be a positive integer');
  }

  const gcpi =
    input.enclosure === 'enclosed'
      ? 0.18
      : input.enclosure === 'partially-enclosed'
        ? 0.55
        : 0.0;

  const qhRes = computeWindVelocityPressure({
    basicWindSpeedMPerS: input.basicWindSpeedMPerS,
    heightM: input.meanRoofHeightM,
    exposure: input.exposure,
    topographicFactorKzt: kzt,
    directionalityFactorKd: kd,
    groundElevationM: elevM,
  });

  const cp = computeMwfrsExternalCp(
    input.lengthParallelLM,
    input.widthPerpendicularBM,
    input.meanRoofHeightM,
    roofSlopeDeg,
  );

  // Leeward external pressure is uniform over height using q_h
  const leewardExternalPa = qhRes.velocityPressurePa * G * cp.leewardWallCp; // negative (suction)

  const dz = input.meanRoofHeightM / nSlices;
  const slices: WindHeightSlicePressure[] = [];
  let baseShearN = 0;
  let baseOverturningMomentNM = 0;
  let maxWindwardExternalPa = 0;

  for (let i = 0; i < nSlices; i += 1) {
    const zBottomM = i * dz;
    const zTopM = (i + 1) * dz;
    const zMidM = 0.5 * (zBottomM + zTopM);

    const qzRes = computeWindVelocityPressure({
      basicWindSpeedMPerS: input.basicWindSpeedMPerS,
      heightM: zMidM,
      exposure: input.exposure,
      topographicFactorKzt: kzt,
      directionalityFactorKd: kd,
      groundElevationM: elevM,
    });

    const windwardExternalPa = qzRes.velocityPressurePa * G * cp.windwardWallCp;
    if (windwardExternalPa > maxWindwardExternalPa) {
      maxWindwardExternalPa = windwardExternalPa;
    }

    // Internal pressures cancel between windward & leeward walls for total lateral shear
    const netLateralPressurePa = windwardExternalPa - leewardExternalPa;
    const sliceShearForceN = netLateralPressurePa * input.widthPerpendicularBM * dz;
    baseShearN += sliceShearForceN;
    baseOverturningMomentNM += sliceShearForceN * zMidM;

    slices.push({
      zBottomM,
      zTopM,
      zMidM,
      kz: qzRes.exposureCoeffKz,
      qzPa: qzRes.velocityPressurePa,
      windwardExternalPa,
      leewardExternalPa,
      netLateralPressurePa,
      sliceShearForceN,
    });
  }

  const internalPressurePa = qhRes.velocityPressurePa * gcpi;
  // Governing individual surface design pressures (including worst-case +/- GC_pi)
  const maxWindwardNetPressurePa = maxWindwardExternalPa + internalPressurePa;
  const maxLeewardNetSuctionPa = leewardExternalPa - internalPressurePa; // most negative
  const maxSideWallSuctionPa = qhRes.velocityPressurePa * G * cp.sideWallCp - internalPressurePa;

  // Governing roof uplift (negative = upward suction): external suction + positive internal pressure
  const worstRoofCp = Math.min(cp.roofWindwardCpMin, cp.roofLeewardCp);
  const peakRoofUpliftPressurePa =
    qhRes.velocityPressurePa * G * worstRoofCp - internalPressurePa;

  // Total roof uplift force using average of windward & leeward roof Cp across plan area
  const avgRoofUpliftCp = 0.5 * (cp.roofWindwardCpMin + cp.roofLeewardCp);
  const avgRoofNetUpliftPa = qhRes.velocityPressurePa * G * avgRoofUpliftCp - internalPressurePa;
  const planAreaM2 = input.widthPerpendicularBM * input.lengthParallelLM;
  const totalRoofUpliftForceN = Math.abs(Math.min(0, avgRoofNetUpliftPa)) * planAreaM2;

  const resultantHeightM = baseShearN > 0 ? baseOverturningMomentNM / baseShearN : 0;

  return {
    velocityPressureAtRoofQhPa: qhRes.velocityPressurePa,
    exposureCoeffKh: qhRes.exposureCoeffKz,
    elevationFactorKe: qhRes.elevationFactorKe,
    internalPressureCoeffGCpi: gcpi,
    windwardWallCp: cp.windwardWallCp,
    leewardWallCp: cp.leewardWallCp,
    sideWallCp: cp.sideWallCp,
    roofWindwardCpMin: cp.roofWindwardCpMin,
    roofWindwardCpMax: cp.roofWindwardCpMax,
    roofLeewardCp: cp.roofLeewardCp,
    maxWindwardNetPressurePa,
    maxLeewardNetSuctionPa,
    maxSideWallSuctionPa,
    peakRoofUpliftPressurePa,
    totalRoofUpliftForceN,
    baseShearN,
    baseOverturningMomentNM,
    resultantHeightM,
    slices,
  };
}
