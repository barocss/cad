/**
 * FHWA HDS-5 / HY-8 Highway Reinforced Concrete Box Culvert Hydraulics Analyzer.
 *
 * Benchmarks FHWA HY-8 / StormCAD / HDS-5 (Hydraulic Design of Highway Culverts):
 *  - Rectangular barrel critical depth dc, hydraulic radius Rh & full-flow velocity
 *  - FHWA HDS-5 unsubmerged & submerged inlet-control headwater HWi
 *  - Full-barrel Manning friction + entrance/exit outlet-control headwater HWo
 *  - Governing control regime, headwater-to-rise ratio HW/D & outlet scour velocity
 */

export type CulvertControlRegime = 'inlet-control' | 'outlet-control';

export interface BoxCulvertInput {
  /** Total design storm discharge Q (m^3/s). */
  designDischargeM3PerS: number;
  /** Number of identical parallel culvert barrels N_b (default 1). */
  barrelCount?: number;
  /** Single barrel clear interior span width B (m). */
  barrelSpanM: number;
  /** Single barrel clear interior rise height D (m). */
  barrelRiseM: number;
  /** Culvert barrel length L (m). */
  culvertLengthM: number;
  /** Culvert longitudinal invert slope S0 (m/m, e.g., 0.005). */
  barrelSlope: number;
  /** Downstream tailwater depth above outlet invert TW (m). */
  tailwaterDepthM: number;
  /** Barrel Manning roughness coefficient n (default 0.012 reinforced concrete). */
  manningN?: number;
  /** Entrance head-loss coefficient k_e (default 0.5 square-edge 30-75 deg wingwall). */
  entranceLossKe?: number;
  /** Maximum allowable headwater-to-rise ratio HW / D (default 1.2). */
  maxAllowableHwToD?: number;
}

export interface BoxCulvertResult {
  /** Discharge per single barrel Q_b (m^3/s). */
  dischargePerBarrelM3PerS: number;
  /** Full-barrel flow area A = B * D (m^2). */
  barrelAreaM2: number;
  /** Full-barrel hydraulic radius R_h (m). */
  hydraulicRadiusM: number;
  /** Critical flow depth in barrel d_c (m, capped at D). */
  criticalDepthM: number;
  /** Inlet-control headwater depth above inlet invert HW_i (m). */
  inletControlHeadwaterM: number;
  /** Full-barrel outlet-control total head loss H_L (m). */
  outletControlHeadLossM: number;
  /** Outlet-control headwater depth above inlet invert HW_o (m). */
  outletControlHeadwaterM: number;
  /** Governing hydraulic control regime ('inlet-control' or 'outlet-control'). */
  governingRegime: CulvertControlRegime;
  /** Governing upstream headwater depth HW = max(HW_i, HW_o) (m). */
  governingHeadwaterM: number;
  /** Dimensionless headwater-to-rise ratio HW / D. */
  hwToDRatio: number;
  /** True when HW / D <= maxAllowableHwToD. */
  passesHeadwaterLimit: boolean;
  /** Full-barrel flow velocity V_full = Q_b / A (m/s). */
  fullBarrelVelocityMPerS: number;
  /** Estimated culvert outlet exit velocity for riprap scour sizing (m/s). */
  outletVelocityMPerS: number;
}

const GRAVITY_M_PER_S2 = 9.80665;
// Exact SI-to-US discharge intensity conversion factor: 1 / sqrt(0.3048 m/ft) = 1.81131
const SI_TO_US_Q_FACTOR = 1 / Math.sqrt(0.3048);

/**
 * Computes full-barrel outlet-control head loss H_L (m) per FHWA HDS-5
 * (entrance + friction + exit velocity head).
 */
export function computeCulvertOutletHeadLossM(params: {
  dischargePerBarrelM3PerS: number;
  barrelSpanM: number;
  barrelRiseM: number;
  culvertLengthM: number;
  manningN?: number;
  entranceLossKe?: number;
}): number {
  const {
    dischargePerBarrelM3PerS: qb,
    barrelSpanM: b,
    barrelRiseM: d,
    culvertLengthM: len,
    manningN: n = 0.012,
    entranceLossKe: ke = 0.5,
  } = params;

  if (qb <= 0 || b <= 0 || d <= 0 || len <= 0 || n <= 0 || ke < 0) {
    throw new Error('Discharge, barrel geometry, length, and Manning n must be positive.');
  }

  const area = b * d;
  const rh = area / (2 * (b + d));
  const vFull = qb / area;
  const frictionFactor = (2 * GRAVITY_M_PER_S2 * n * n * len) / Math.pow(rh, 4 / 3);
  return (1 + ke + frictionFactor) * ((vFull * vFull) / (2 * GRAVITY_M_PER_S2));
}

/**
 * Analyzes a highway reinforced concrete box culvert under both FHWA HDS-5
 * inlet-control and outlet-control hydraulics.
 */
export function analyzeConcreteBoxCulvertHds5(
  input: BoxCulvertInput,
): BoxCulvertResult {
  const barrelCount = input.barrelCount ?? 1;
  const manningN = input.manningN ?? 0.012;
  const ke = input.entranceLossKe ?? 0.5;
  const maxHwToD = input.maxAllowableHwToD ?? 1.2;

  if (
    input.designDischargeM3PerS <= 0 ||
    !Number.isInteger(barrelCount) ||
    barrelCount < 1 ||
    input.barrelSpanM <= 0 ||
    input.barrelRiseM <= 0 ||
    input.culvertLengthM <= 0 ||
    input.barrelSlope < 0 ||
    input.tailwaterDepthM < 0
  ) {
    throw new Error('Invalid culvert discharge, barrel dimensions, slope, or tailwater depth.');
  }

  const b = input.barrelSpanM;
  const d = input.barrelRiseM;
  const qb = input.designDischargeM3PerS / barrelCount;
  const area = b * d;
  const rh = area / (2 * (b + d));
  const fullBarrelVelocityMPerS = qb / area;

  // Rectangular critical depth dc = ((Qb/B)^2 / g)^(1/3), capped at barrel rise D
  const dcRaw = Math.cbrt((qb / b) ** 2 / GRAVITY_M_PER_S2);
  const criticalDepthM = Math.min(d, dcRaw);
  const hc = criticalDepthM + (qb / (b * criticalDepthM)) ** 2 / (2 * GRAVITY_M_PER_S2);

  // FHWA HDS-5 concrete box wingwall (30-75 deg flare, square edge) coefficients:
  // K = 0.026, M = 1.0, c = 0.0347, Y = 0.81
  const qStarUs = (qb / (area * Math.sqrt(d))) * SI_TO_US_Q_FACTOR;
  const hwUnsubRatio = hc / d + 0.026 * qStarUs - 0.5 * input.barrelSlope;
  const hwSubRatio = 0.0347 * qStarUs * qStarUs + 0.81 - 0.5 * input.barrelSlope;

  let hwInletRatio: number;
  if (qStarUs <= 3.5) {
    hwInletRatio = hwUnsubRatio;
  } else if (qStarUs >= 4.0) {
    hwInletRatio = hwSubRatio;
  } else {
    const w = (qStarUs - 3.5) / 0.5;
    hwInletRatio = (1 - w) * hwUnsubRatio + w * hwSubRatio;
  }
  const inletControlHeadwaterM = Math.max(criticalDepthM, hwInletRatio * d);

  // Outlet control headwater (HDS-5 energy balance)
  const outletControlHeadLossM = computeCulvertOutletHeadLossM({
    dischargePerBarrelM3PerS: qb,
    barrelSpanM: b,
    barrelRiseM: d,
    culvertLengthM: input.culvertLengthM,
    manningN,
    entranceLossKe: ke,
  });
  const ho = Math.max(input.tailwaterDepthM, 0.5 * (criticalDepthM + d));
  const outletControlHeadwaterM = Math.max(
    criticalDepthM,
    ho + outletControlHeadLossM - input.culvertLengthM * input.barrelSlope,
  );

  const governingRegime: CulvertControlRegime =
    inletControlHeadwaterM >= outletControlHeadwaterM
      ? 'inlet-control'
      : 'outlet-control';
  const governingHeadwaterM = Math.max(
    inletControlHeadwaterM,
    outletControlHeadwaterM,
  );
  const hwToDRatio = governingHeadwaterM / d;
  const passesHeadwaterLimit = hwToDRatio <= maxHwToD + 1e-9;

  // Outlet depth bounded between critical depth and barrel rise (or tailwater if higher)
  const exitDepthM = Math.min(d, Math.max(criticalDepthM, input.tailwaterDepthM));
  const outletVelocityMPerS = qb / (b * exitDepthM);

  return {
    dischargePerBarrelM3PerS: qb,
    barrelAreaM2: area,
    hydraulicRadiusM: rh,
    criticalDepthM,
    inletControlHeadwaterM,
    outletControlHeadLossM,
    outletControlHeadwaterM,
    governingRegime,
    governingHeadwaterM,
    hwToDRatio,
    passesHeadwaterLimit,
    fullBarrelVelocityMPerS,
    outletVelocityMPerS,
  };
}
