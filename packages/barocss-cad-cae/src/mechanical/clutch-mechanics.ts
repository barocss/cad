// #2386 Wave 22 Item 2: Multi-Disc, Cone & Centrifugal Friction Clutch Mechanics

import { assertAllFiniteFields } from '../internal/validation.js';

const DEG_TO_RAD = Math.PI / 180;

export type ClutchPressureModel = 'uniform-wear' | 'uniform-pressure';

export interface FrictionPlateClutchInput {
  /** Outer friction lining radius R_o in meters. */
  readonly outerRadiusM: number;
  /** Inner friction lining radius R_i in meters (< outerRadiusM). */
  readonly innerRadiusM: number;
  /** Lining coefficient of friction mu. */
  readonly frictionCoeff: number;
  /** Number of active friction surfaces N_f (e.g. 2 for single-plate automotive; default 2). */
  readonly frictionSurfaceCount?: number;
  /** Semi-cone angle alpha in degrees (90 deg for flat disc clutch; < 90 deg for cone clutch). */
  readonly semiConeAngleDeg?: number;
  /** Wear/pressure assumption model (default 'uniform-wear'). */
  readonly model?: ClutchPressureModel;
  /** Provide either axialClampForceN OR maxAllowablePressureMpa. */
  readonly axialClampForceN?: number;
  readonly maxAllowablePressureMpa?: number;
  /** Optional relative engagement speed delta-RPM for thermal slip energy calculation. */
  readonly engagementDeltaRpm?: number;
  /** Optional equivalent load inertia reflected to clutch shaft in kg*m^2. */
  readonly reflectedInertiaKgM2?: number;
  /** Optional absorbing friction-disc/flywheel thermal mass in kg (default 3.0 kg). */
  readonly absorbingMassKg?: number;
  /** Optional absorbing metal specific heat in J/(kg*K) (default 480 J/(kg*K) steel/cast iron). */
  readonly specificHeatJKgK?: number;
}

export interface FrictionPlateClutchResult {
  readonly model: ClutchPressureModel;
  readonly isConeClutch: boolean;
  readonly coneWedgingSelfLocking: boolean;
  readonly effectiveRadiusWearM: number;
  readonly effectiveRadiusPressureM: number;
  readonly normalForceN: number;
  readonly axialHoldingForceN: number;
  readonly axialEngagementForceN: number;
  readonly maxLiningPressureMpa: number;
  readonly torqueCapacityNm: number;
  readonly torqueUniformWearNm: number;
  readonly torqueUniformPressureNm: number;
  readonly slipEnergyJ: number | null;
  readonly engagementTimeS: number | null;
  readonly bulkTempRiseC: number | null;
}

export interface CentrifugalClutchInput {
  /** Number of centrifugal friction shoes. */
  readonly shoeCount: number;
  /** Mass of each friction shoe in kg. */
  readonly shoeMassKg: number;
  /** Radial distance from shaft center to shoe center of gravity r_g in meters. */
  readonly shoeCgRadiusM: number;
  /** Drum inner friction radius R_d in meters. */
  readonly drumRadiusM: number;
  /** Shoe-to-drum coefficient of friction mu. */
  readonly frictionCoeff: number;
  /** Operating input shaft speed in RPM. */
  readonly operatingRpm: number;
  /** Provide either springPreloadPerShoeN OR targetEngagementRpm. */
  readonly springPreloadPerShoeN?: number;
  readonly targetEngagementRpm?: number;
}

export interface CentrifugalClutchResult {
  readonly springPreloadPerShoeN: number;
  readonly engagementRpm: number;
  readonly engaged: boolean;
  readonly centrifugalForcePerShoeN: number;
  readonly netNormalForcePerShoeN: number;
  readonly torqueCapacityNm: number;
  readonly transmittedPowerKw: number;
}

/**
 * Analyzes flat single/multi-disc and conical friction clutches under uniform-wear or
 * uniform-pressure contact assumptions (Shigley Ch. 16), including cone self-wedging
 * and engagement thermal energy / bulk temperature rise.
 */
export function analyzeFrictionPlateClutch(
  input: FrictionPlateClutchInput,
): FrictionPlateClutchResult {
  assertAllFiniteFields(input, 'analyzeFrictionPlateClutch');
  const ro = input.outerRadiusM;
  const ri = input.innerRadiusM;
  const mu = input.frictionCoeff;
  if (ro <= ri || ri <= 0 || mu <= 0) {
    throw new Error('Require outerRadiusM > innerRadiusM > 0 and frictionCoeff > 0.');
  }
  if (
    input.frictionSurfaceCount !== undefined
    && (!Number.isInteger(input.frictionSurfaceCount) || input.frictionSurfaceCount < 1)
  ) {
    throw new RangeError('frictionSurfaceCount must be a positive integer >= 1.');
  }
  const nSurf = input.frictionSurfaceCount ?? 2;
  const alphaDeg = input.semiConeAngleDeg ?? 90;
  if (alphaDeg <= 0 || alphaDeg > 90) {
    throw new RangeError('semiConeAngleDeg must be in (0, 90].');
  }
  const model: ClutchPressureModel = input.model ?? 'uniform-wear';
  if (model !== 'uniform-wear' && model !== 'uniform-pressure') {
    throw new RangeError(`model must be 'uniform-wear' or 'uniform-pressure' (got ${String(model)}).`);
  }
  const alphaRad = alphaDeg * DEG_TO_RAD;
  const sinA = Math.sin(alphaRad);
  const cosA = Math.cos(alphaRad);
  const isConeClutch = alphaDeg < 89.999;
  const coneWedgingSelfLocking = isConeClutch && Math.tan(alphaRad) <= mu;

  const effectiveRadiusWearM = 0.5 * (ro + ri);
  const effectiveRadiusPressureM = (2 / 3) * ((ro * ro * ro - ri * ri * ri) / (ro * ro - ri * ri));

  let normalForceN: number;
  let maxLiningPressurePa: number;

  if (input.axialClampForceN !== undefined) {
    if (input.axialClampForceN <= 0) throw new Error('axialClampForceN must be positive.');
    // Axial holding clamp force F_a = F_n * sin(alpha)
    normalForceN = input.axialClampForceN / sinA;
    if (model === 'uniform-wear') {
      // F_n = 2*pi*p_max*ri*(ro - ri)/sin(alpha) when projected? Wait:
      // On conical surface, dA = 2*pi*r*dr / sin(alpha), so integral p dA = F_n!
      // Uniform wear: p(r) = p_max * ri / r => F_n = (2*pi*p_max*ri*(ro - ri)) / sin(alpha)
      // Wait: for flat disc sin(alpha) = 1, F_n = F_a = 2*pi*p_max*ri*(ro-ri).
      // And F_a = F_n * sin(alpha) = 2*pi*p_max*ri*(ro - ri) ALWAYS! (Shigley Eq. 16-43)
      maxLiningPressurePa = input.axialClampForceN / (2 * Math.PI * ri * (ro - ri));
    } else {
      // Uniform pressure: F_a = pi * p_max * (ro^2 - ri^2) ALWAYS!
      maxLiningPressurePa = input.axialClampForceN / (Math.PI * (ro * ro - ri * ri));
    }
  } else if (input.maxAllowablePressureMpa !== undefined) {
    if (input.maxAllowablePressureMpa <= 0) throw new Error('maxAllowablePressureMpa must be positive.');
    maxLiningPressurePa = input.maxAllowablePressureMpa * 1e6;
    const axialHold =
      model === 'uniform-wear'
        ? 2 * Math.PI * maxLiningPressurePa * ri * (ro - ri)
        : Math.PI * maxLiningPressurePa * (ro * ro - ri * ri);
    normalForceN = axialHold / sinA;
  } else {
    throw new Error('Provide either axialClampForceN or maxAllowablePressureMpa.');
  }

  const axialHoldingForceN = normalForceN * sinA;
  const axialEngagementForceN = normalForceN * (sinA + mu * cosA);

  const torqueUniformWearNm = nSurf * mu * normalForceN * effectiveRadiusWearM;
  const torqueUniformPressureNm = nSurf * mu * normalForceN * effectiveRadiusPressureM;
  const torqueCapacityNm =
    model === 'uniform-wear' ? torqueUniformWearNm : torqueUniformPressureNm;

  let slipEnergyJ: number | null = null;
  let engagementTimeS: number | null = null;
  let bulkTempRiseC: number | null = null;
  if (input.engagementDeltaRpm !== undefined && input.reflectedInertiaKgM2 !== undefined) {
    if (input.reflectedInertiaKgM2 <= 0) {
      throw new RangeError('reflectedInertiaKgM2 must be positive.');
    }
    const mass = input.absorbingMassKg ?? 3.0;
    const cp = input.specificHeatJKgK ?? 480;
    if (mass <= 0 || cp <= 0) {
      throw new RangeError('absorbingMassKg and specificHeatJKgK must be positive.');
    }
    const dOmega = (2 * Math.PI * Math.abs(input.engagementDeltaRpm)) / 60;
    slipEnergyJ = 0.5 * input.reflectedInertiaKgM2 * dOmega * dOmega;
    engagementTimeS = torqueCapacityNm > 0 ? (input.reflectedInertiaKgM2 * dOmega) / torqueCapacityNm : Infinity;
    bulkTempRiseC = slipEnergyJ / (mass * cp);
  }

  return {
    model,
    isConeClutch,
    coneWedgingSelfLocking,
    effectiveRadiusWearM,
    effectiveRadiusPressureM,
    normalForceN,
    axialHoldingForceN,
    axialEngagementForceN,
    maxLiningPressureMpa: maxLiningPressurePa / 1e6,
    torqueCapacityNm,
    torqueUniformWearNm,
    torqueUniformPressureNm,
    slipEnergyJ,
    engagementTimeS,
    bulkTempRiseC,
  };
}

/**
 * Analyzes a centrifugal drum clutch: spring-controlled engagement RPM, centrifugal shoe force,
 * transmitted torque, and shaft power at operating speed.
 */
export function analyzeCentrifugalClutch(
  input: CentrifugalClutchInput,
): CentrifugalClutchResult {
  assertAllFiniteFields(input, 'analyzeCentrifugalClutch');
  if (
    input.shoeCount < 1 ||
    input.shoeMassKg <= 0 ||
    input.shoeCgRadiusM <= 0 ||
    input.drumRadiusM <= 0 ||
    input.frictionCoeff <= 0 ||
    input.operatingRpm < 0
  ) {
    throw new Error('Invalid centrifugal clutch parameters.');
  }
  const nShoes = Math.round(input.shoeCount);
  let springPreloadPerShoeN: number;
  if (input.springPreloadPerShoeN !== undefined) {
    if (input.springPreloadPerShoeN < 0) throw new Error('springPreloadPerShoeN must be non-negative.');
    springPreloadPerShoeN = input.springPreloadPerShoeN;
  } else if (input.targetEngagementRpm !== undefined) {
    if (input.targetEngagementRpm < 0) throw new Error('targetEngagementRpm must be non-negative.');
    const wEng = (2 * Math.PI * input.targetEngagementRpm) / 60;
    springPreloadPerShoeN = input.shoeMassKg * input.shoeCgRadiusM * wEng * wEng;
  } else {
    throw new Error('Provide either springPreloadPerShoeN or targetEngagementRpm.');
  }

  const omegaEng = Math.sqrt(springPreloadPerShoeN / (input.shoeMassKg * input.shoeCgRadiusM));
  const engagementRpm = (omegaEng * 60) / (2 * Math.PI);
  const omegaOp = (2 * Math.PI * input.operatingRpm) / 60;
  const centrifugalForcePerShoeN = input.shoeMassKg * input.shoeCgRadiusM * omegaOp * omegaOp;
  const netNormalForcePerShoeN = Math.max(0, centrifugalForcePerShoeN - springPreloadPerShoeN);
  const engaged = netNormalForcePerShoeN > 0;
  const torqueCapacityNm = nShoes * input.frictionCoeff * netNormalForcePerShoeN * input.drumRadiusM;
  const transmittedPowerKw = (torqueCapacityNm * omegaOp) / 1000;

  return {
    springPreloadPerShoeN,
    engagementRpm,
    engaged,
    centrifugalForcePerShoeN,
    netNormalForcePerShoeN,
    torqueCapacityNm,
    transmittedPowerKw,
  };
}
