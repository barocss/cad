/**
 * Wave 35 Item 4 (#2467): ISO 14644-1 Cleanroom & HEPA Airflow / Pressurization Sizing.
 *
 * Implements ISO 14644-1:2015 / ISO 14644-3 / ASHRAE HVAC Applications Ch. 19:
 *   - ISO Class 3-8 maximum airborne particle concentration limits C_N(d)
 *   - Air-change rate (ACH) supply airflow sizing
 *   - Positive-pressure cascade door/envelope crack leakage airflow (orifice law)
 *   - HEPA/ULPA ceiling filter count, ceiling coverage ratio, actual face velocity & fan power
 *   - ISO 14644-3 100:1 exponential particle decay recovery time
 */

export type IsoCleanroomClass = 3 | 4 | 5 | 6 | 7 | 8;

export interface CleanroomHepaInput {
  readonly isoClass: IsoCleanroomClass;
  /** Room floor length (m, > 0). */
  readonly lengthM: number;
  /** Room floor width (m, > 0). */
  readonly widthM: number;
  /** Room ceiling height (m, > 0). */
  readonly heightM: number;
  /** Optional explicit design Air Changes per Hour (defaults to ASHRAE midpoint for ISO class). */
  readonly airChangesPerHour?: number;
  /** Room positive differential pressure vs adjacent space (Pa, default 15 Pa). */
  readonly differentialPressurePa?: number;
  /** Total equivalent door/envelope crack leakage area (m^2, default 0.02 m^2 per door). */
  readonly crackLeakageAreaM2?: number;
  /** Process / fume-hood exhaust airflow leaving room (m^3/h, default 0). */
  readonly processExhaustM3PerH?: number;
  /** Single HEPA filter nominal face area (m^2, default 0.61 * 1.22 = 0.7442 m^2 for 2x4 ft). */
  readonly hepaFilterAreaM2?: number;
  /** Target HEPA filter face velocity (m/s, default 0.45 m/s). */
  readonly targetFaceVelocityMPerS?: number;
  /** Total air-handling system static pressure drop (Pa, default 650 Pa). */
  readonly systemStaticPressurePa?: number;
  /** Supply fan total efficiency (0.3..0.95, default 0.70). */
  readonly fanEfficiency?: number;
  /** Ventilation mixing effectiveness factor (0.5..1.2, default 1.0). */
  readonly mixingEffectiveness?: number;
}

export interface CleanroomHepaResult {
  readonly isoClass: IsoCleanroomClass;
  readonly maxParticles05UmPerM3: number;
  readonly maxParticles01UmPerM3: number;
  readonly floorAreaM2: number;
  readonly roomVolumeM3: number;
  readonly designAch: number;
  readonly supplyAirflowM3PerH: number;
  readonly supplyAirflowCfm: number;
  readonly crackLeakageM3PerH: number;
  readonly requiredMakeupAirM3PerH: number;
  readonly recirculationRatioPct: number;
  readonly requiredHepaFilterCount: number;
  readonly ceilingCoveragePct: number;
  readonly actualFaceVelocityMPerS: number;
  readonly recoveryTime100To1Min: number;
  readonly fanElectricalPowerKW: number;
  readonly meetsCeilingCoverageLimit: boolean;
}

const DEFAULT_ACH_BY_CLASS: Readonly<Record<IsoCleanroomClass, number>> = {
  3: 600,
  4: 450,
  5: 300,
  6: 120,
  7: 45,
  8: 15,
};

const AIR_DENSITY = 1.2; // kg/m^3
const CRACK_CD = 0.65;

/** ISO 14644-1:2015 maximum concentration limit C_N = 10^N * (0.1 / D_um)^2.08 (particles / m^3). */
export function iso14644MaxParticleCount(
  isoClass: IsoCleanroomClass,
  particleDiameterUm: number,
): number {
  if (particleDiameterUm <= 0) throw new Error('particleDiameterUm must be positive');
  return Math.pow(10, isoClass) * Math.pow(0.1 / particleDiameterUm, 2.08);
}

export function evaluateCleanroomHepaAirflow(
  input: CleanroomHepaInput,
): CleanroomHepaResult {
  if (input.lengthM <= 0 || input.widthM <= 0 || input.heightM <= 0) {
    throw new Error('lengthM, widthM, and heightM must be positive');
  }
  const designAch = input.airChangesPerHour ?? DEFAULT_ACH_BY_CLASS[input.isoClass];
  if (designAch <= 0) throw new Error('airChangesPerHour must be positive');

  const dP = input.differentialPressurePa ?? 15;
  const crackArea = input.crackLeakageAreaM2 ?? 0.02;
  const exhaustM3H = input.processExhaustM3PerH ?? 0;
  const filterArea = input.hepaFilterAreaM2 ?? 0.61 * 1.22;
  const targetVf = input.targetFaceVelocityMPerS ?? 0.45;
  const sysDp = input.systemStaticPressurePa ?? 650;
  const fanEff = input.fanEfficiency ?? 0.7;
  const mixEff = input.mixingEffectiveness ?? 1.0;

  if (dP < 0 || crackArea < 0 || exhaustM3H < 0) {
    throw new Error('differentialPressurePa, crackLeakageAreaM2, and processExhaustM3PerH must be >= 0');
  }
  if (filterArea <= 0 || targetVf <= 0 || sysDp <= 0) {
    throw new Error('hepaFilterAreaM2, targetFaceVelocityMPerS, and systemStaticPressurePa must be positive');
  }
  if (fanEff <= 0 || fanEff > 1 || mixEff <= 0) {
    throw new Error('fanEfficiency must be in (0, 1] and mixingEffectiveness > 0');
  }

  const floorAreaM2 = input.lengthM * input.widthM;
  const roomVolumeM3 = floorAreaM2 * input.heightM;
  const supplyAirflowM3PerH = roomVolumeM3 * designAch;
  const supplyAirflowM3PerS = supplyAirflowM3PerH / 3600;
  const supplyAirflowCfm = supplyAirflowM3PerH * 0.588578;

  // Pressurization crack leakage via orifice equation Q = Cd * A * sqrt(2*dP / rho)
  const crackLeakageM3PerS =
    dP > 0 ? CRACK_CD * crackArea * Math.sqrt((2 * dP) / AIR_DENSITY) : 0;
  const crackLeakageM3PerH = crackLeakageM3PerS * 3600;

  const requiredMakeupAirM3PerH = crackLeakageM3PerH + exhaustM3H;
  const recirculationRatioPct = Math.max(
    0,
    (1 - requiredMakeupAirM3PerH / supplyAirflowM3PerH) * 100,
  );

  // HEPA filter count & ceiling coverage
  const flowPerFilterM3PerS = filterArea * targetVf;
  const requiredHepaFilterCount = Math.max(1, Math.ceil(supplyAirflowM3PerS / flowPerFilterM3PerS));
  const totalFilterAreaM2 = requiredHepaFilterCount * filterArea;
  const ceilingCoveragePct = (totalFilterAreaM2 / floorAreaM2) * 100;
  const actualFaceVelocityMPerS = supplyAirflowM3PerS / totalFilterAreaM2;

  // ISO 14644-3 100:1 recovery time: t = ln(100) / (ACH * eps_v) * 60 min
  const recoveryTime100To1Min = (Math.log(100) / (designAch * mixEff)) * 60;
  const fanElectricalPowerKW = (supplyAirflowM3PerS * sysDp) / (fanEff * 1000);

  return {
    isoClass: input.isoClass,
    maxParticles05UmPerM3: iso14644MaxParticleCount(input.isoClass, 0.5),
    maxParticles01UmPerM3: iso14644MaxParticleCount(input.isoClass, 0.1),
    floorAreaM2,
    roomVolumeM3,
    designAch,
    supplyAirflowM3PerH,
    supplyAirflowCfm,
    crackLeakageM3PerH,
    requiredMakeupAirM3PerH,
    recirculationRatioPct,
    requiredHepaFilterCount,
    ceilingCoveragePct,
    actualFaceVelocityMPerS,
    recoveryTime100To1Min,
    fanElectricalPowerKW,
    meetsCeilingCoverageLimit: ceilingCoveragePct <= 95,
  };
}
