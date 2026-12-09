/**
 * Wave 31 Item 3 (#2442): Epicyclic / Planetary Gearset Synthesis & Willis Kinematics.
 *
 * Implements AGMA 6123-C16 / ISO 6336 / KISSsoft planetary gear design:
 *   - Concentricity condition Z_r = Z_s + 2 * Z_p
 *   - Equal-spacing assembly condition (Z_s + Z_r) mod N_p === 0
 *   - Adjacent planet tip-diameter clearance check
 *   - Willis kinematics & epicyclic efficiency for ring-fixed, carrier-fixed, and sun-fixed modes
 *   - Static torque balance (T_s + T_r + T_c = 0), AGMA mesh load-sharing K_gamma & tooth load
 */

export type PlanetaryOperatingMode = 'ring-fixed' | 'carrier-fixed' | 'sun-fixed';

export interface PlanetaryGearInput {
  /** Number of sun gear teeth Z_s (>= 6). */
  readonly sunTeeth: number;
  /** Number of planet gear teeth Z_p (>= 6). */
  readonly planetTeeth: number;
  /** Optional number of internal ring gear teeth Z_r (defaults to Z_s + 2 * Z_p). */
  readonly ringTeeth?: number;
  /** Number of equally spaced planets N_p (>= 2). */
  readonly planetCount: number;
  /** Gear module m (mm, > 0). */
  readonly moduleMM: number;
  readonly mode: PlanetaryOperatingMode;
  /** Input shaft speed (rpm). */
  readonly inputSpeedRpm: number;
  /** Input shaft torque (N·m). */
  readonly inputTorqueNm: number;
  /** Single gear mesh efficiency (0.8..0.999, default 0.985). */
  readonly singleMeshEfficiency?: number;
  /** Optional explicit AGMA 6123 mesh load-sharing factor K_gamma. */
  readonly loadSharingFactorKGamma?: number;
}

export interface PlanetaryGearResult {
  readonly sunTeeth: number;
  readonly planetTeeth: number;
  readonly ringTeeth: number;
  readonly planetCount: number;
  readonly centerDistanceMM: number;
  readonly sunPitchDiameterMM: number;
  readonly planetPitchDiameterMM: number;
  readonly ringPitchDiameterMM: number;
  readonly concentricityValid: boolean;
  readonly assemblyConditionValid: boolean;
  readonly adjacentTipClearanceMM: number;
  readonly adjacentClearanceValid: boolean;
  readonly geometricallyValid: boolean;
  readonly transmissionRatio: number;
  readonly sunSpeedRpm: number;
  readonly carrierSpeedRpm: number;
  readonly ringSpeedRpm: number;
  readonly planetRelativeSpinRpm: number;
  readonly meshFrequencyHz: number;
  readonly epicyclicEfficiency: number;
  readonly outputSpeedRpm: number;
  readonly outputTorqueNm: number;
  readonly reactionTorqueNm: number;
  readonly loadSharingFactorKGamma: number;
  readonly tangentialToothLoadPerPlanetN: number;
}

function defaultLoadSharingKGamma(planetCount: number): number {
  if (planetCount <= 3) return 1.0;
  if (planetCount === 4) return 1.1;
  if (planetCount === 5) return 1.15;
  return 1.25;
}

export function evaluatePlanetaryGearset(input: PlanetaryGearInput): PlanetaryGearResult {
  const zs = Math.round(input.sunTeeth);
  const zp = Math.round(input.planetTeeth);
  const zr = input.ringTeeth !== undefined ? Math.round(input.ringTeeth) : zs + 2 * zp;
  const np = Math.round(input.planetCount);
  const m = input.moduleMM;

  if (zs < 6 || zp < 6 || zr < 18) {
    throw new Error('sunTeeth >= 6, planetTeeth >= 6, and ringTeeth >= 18 required');
  }
  if (np < 2) throw new Error('planetCount must be >= 2');
  if (m <= 0) throw new Error('moduleMM must be positive');

  const etaMesh = input.singleMeshEfficiency ?? 0.985;
  if (etaMesh <= 0.5 || etaMesh > 1) {
    throw new Error('singleMeshEfficiency must be in (0.5, 1]');
  }
  const eta0 = etaMesh * etaMesh; // basic carrier-fixed efficiency (2 meshes in series)
  const u0 = zr / zs; // basic stationary-carrier ratio |Z_r / Z_s|

  // 1. Concentricity check: Z_r == Z_s + 2*Z_p
  const concentricityValid = zr === zs + 2 * zp;
  // 2. Equal-spacing assembly check: (Z_s + Z_r) divisible by N_p
  const assemblyConditionValid = (zs + zr) % np === 0;
  // 3. Adjacent planet tip clearance: chord between adjacent planet centers > planet tip OD
  const centerDistanceMM = (m * (zs + zp)) / 2;
  const planetTipDiameterMM = m * (zp + 2);
  const adjacentCenterChordMM = 2 * centerDistanceMM * Math.sin(Math.PI / np);
  const adjacentTipClearanceMM = adjacentCenterChordMM - planetTipDiameterMM;
  const adjacentClearanceValid = adjacentTipClearanceMM > 0;
  const geometricallyValid =
    concentricityValid && assemblyConditionValid && adjacentClearanceValid;

  let transmissionRatio: number;
  let sunSpeedRpm: number;
  let carrierSpeedRpm: number;
  let ringSpeedRpm: number;
  let epicyclicEfficiency: number;
  let outputSpeedRpm: number;
  let outputTorqueNm: number;
  let sunTorqueAbsNm: number;

  if (input.mode === 'ring-fixed') {
    // Sun input -> Carrier output, Ring fixed
    transmissionRatio = 1 + u0;
    sunSpeedRpm = input.inputSpeedRpm;
    ringSpeedRpm = 0;
    carrierSpeedRpm = sunSpeedRpm / transmissionRatio;
    outputSpeedRpm = carrierSpeedRpm;
    epicyclicEfficiency = (1 + u0 * eta0) / (1 + u0);
    outputTorqueNm = input.inputTorqueNm * transmissionRatio * epicyclicEfficiency;
    sunTorqueAbsNm = Math.abs(input.inputTorqueNm);
  } else if (input.mode === 'carrier-fixed') {
    // Sun input -> Ring output (reversing star gear)
    transmissionRatio = -u0;
    sunSpeedRpm = input.inputSpeedRpm;
    carrierSpeedRpm = 0;
    ringSpeedRpm = sunSpeedRpm / transmissionRatio;
    outputSpeedRpm = ringSpeedRpm;
    epicyclicEfficiency = eta0;
    outputTorqueNm = input.inputTorqueNm * transmissionRatio * epicyclicEfficiency;
    sunTorqueAbsNm = Math.abs(input.inputTorqueNm);
  } else {
    // Sun fixed: Ring input -> Carrier output
    transmissionRatio = 1 + 1 / u0;
    sunSpeedRpm = 0;
    ringSpeedRpm = input.inputSpeedRpm;
    carrierSpeedRpm = ringSpeedRpm / transmissionRatio;
    outputSpeedRpm = carrierSpeedRpm;
    epicyclicEfficiency = (u0 + eta0) / (u0 + 1);
    outputTorqueNm = input.inputTorqueNm * transmissionRatio * epicyclicEfficiency;
    // Static torque balance: |T_sun| = |T_ring| / u0
    sunTorqueAbsNm = Math.abs(input.inputTorqueNm) / u0;
  }

  // Reaction torque on the stationary member: T_in + T_out_reaction + T_fixed = 0
  // Using convention where output resists with -outputTorqueNm:
  const reactionTorqueNm = outputTorqueNm - input.inputTorqueNm;

  // Planet spin speed relative to carrier: (omega_s - omega_c) * Z_s = -omega_p_rel * Z_p
  const planetRelativeSpinRpm = -((sunSpeedRpm - carrierSpeedRpm) * zs) / zp;
  const meshFrequencyHz = (Math.abs(sunSpeedRpm - carrierSpeedRpm) * zs) / 60;

  const kGamma = input.loadSharingFactorKGamma ?? defaultLoadSharingKGamma(np);
  const sunPitchRadiusM = (m * zs) / 2000;
  const tangentialToothLoadPerPlanetN = (kGamma * sunTorqueAbsNm) / (np * sunPitchRadiusM);

  return {
    sunTeeth: zs,
    planetTeeth: zp,
    ringTeeth: zr,
    planetCount: np,
    centerDistanceMM,
    sunPitchDiameterMM: m * zs,
    planetPitchDiameterMM: m * zp,
    ringPitchDiameterMM: m * zr,
    concentricityValid,
    assemblyConditionValid,
    adjacentTipClearanceMM,
    adjacentClearanceValid,
    geometricallyValid,
    transmissionRatio,
    sunSpeedRpm,
    carrierSpeedRpm,
    ringSpeedRpm,
    planetRelativeSpinRpm,
    meshFrequencyHz,
    epicyclicEfficiency,
    outputSpeedRpm,
    outputTorqueNm,
    reactionTorqueNm,
    loadSharingFactorKGamma: kGamma,
    tangentialToothLoadPerPlanetN,
  };
}
