import { assertAllFiniteFields, assertFinite } from '../internal/validation.js';

/**
 * Wave 29 Item 4 (#2431): ISO 281 Paired Tapered Roller Bearing System Analysis.
 *
 * Implements ISO 281 / SKF Rolling Bearings / Shigley Ch. 11 paired tapered roller bearing design:
 *   - Back-to-back (O-arrangement) and face-to-face (X-arrangement) effective load-center spread
 *   - Induced axial thrust forces F_i = 0.5 * F_r / Y and external axial load routing
 *   - Equivalent dynamic radial loads P_A, P_B and equivalent static loads P_0A, P_0B
 *   - Individual and combined Weibull system L_10 / L_10h / reliability-adjusted L_nah life (p = 10/3)
 *   - Static safety factor s_0 = C_0 / P_0
 */

export type TaperedBearingArrangement = 'back-to-back-O' | 'face-to-face-X';

export interface TaperedBearingSpec {
  /** Basic dynamic radial load rating C (N). */
  readonly dynamicRatingC_N: number;
  /** Basic static radial load rating C_0 (N). */
  readonly staticRatingC0_N: number;
  /** ISO 281 calculation factor e. */
  readonly factorE: number;
  /** ISO 281 dynamic axial load factor Y. */
  readonly factorY: number;
  /** ISO 281 static axial load factor Y_0 (default 0.55 * Y). */
  readonly factorY0?: number;
  /** Radial load applied to this bearing (N). */
  readonly radialLoadN: number;
  /** Optional distance from bearing geometric center to effective pressure center a (mm, default 0). */
  readonly pressureCenterOffsetMM?: number;
}

export interface PairedTaperedBearingInput {
  readonly arrangement: TaperedBearingArrangement;
  readonly bearingA: TaperedBearingSpec;
  readonly bearingB: TaperedBearingSpec;
  /**
   * External axial load K_a (N).
   * Positive K_a pushes the shaft toward bearing A (increasing axial load on A);
   * negative K_a pushes the shaft toward bearing B.
   */
  readonly externalAxialLoadN: number;
  /** Shaft rotational speed (rpm). */
  readonly speedRpm: number;
  /** Center-to-center axial spacing between bearings A and B (mm). */
  readonly centerSpacingMM: number;
  /** Target reliability (0.5 < R < 0.9999, default 0.90 for L_10). */
  readonly reliability?: number;
  /** Life modification factor a_ISO (default 1.0). */
  readonly lifeModificationFactor?: number;
}

export interface SingleTaperedBearingResult {
  readonly inducedAxialLoadN: number;
  readonly actualAxialLoadN: number;
  readonly axialToRadialRatio: number;
  readonly axiallyLoaded: boolean;
  readonly equivalentDynamicLoadN: number;
  readonly equivalentStaticLoadN: number;
  readonly l10MillionRev: number;
  readonly l10hHours: number;
  readonly lnahHours: number;
  readonly staticSafetyFactor: number;
}

export interface PairedTaperedBearingResult {
  readonly arrangement: TaperedBearingArrangement;
  readonly effectiveLoadCenterSpreadMM: number;
  readonly bearingA: SingleTaperedBearingResult;
  readonly bearingB: SingleTaperedBearingResult;
  readonly reliabilityFactorA1: number;
  readonly systemL10MillionRev: number;
  readonly systemL10hHours: number;
  readonly systemLnahHours: number;
  readonly governingBearing: 'A' | 'B';
  readonly minStaticSafetyFactor: number;
}

const ROLLER_LIFE_EXPONENT = 10 / 3;
const ROLLER_WEIBULL_SLOPE = 9 / 8;

function validateBearing(b: TaperedBearingSpec, label: string): void {
  if (b.dynamicRatingC_N <= 0 || b.staticRatingC0_N <= 0) {
    throw new Error(`bearing${label}: dynamicRatingC_N and staticRatingC0_N must be positive`);
  }
  if (b.factorE <= 0 || b.factorY <= 0) {
    throw new Error(`bearing${label}: factorE and factorY must be positive`);
  }
  if (b.radialLoadN < 0) {
    throw new Error(`bearing${label}: radialLoadN must be >= 0`);
  }
}

/**
 * ISO 281:2007 Table 1 / ISO/TR 1281-2 reliability factor a_1 using the 3-parameter Weibull
 * minimum-life shift (gamma = 0.05, slope e = 1.5):
 *   a_1 = 0.05 + 0.95 * (ln(1 / R) / ln(1 / 0.9))^(2/3)
 * Matches ISO 281:2007 Table 1: a_1(0.90) = 1.00, a_1(0.95) = 0.64, a_1(0.99) = 0.25, a_1(0.999) = 0.093.
 */
export function iso281ReliabilityFactor(reliability: number): number {
  assertFinite(reliability, 'reliability');
  if (reliability <= 0.5 || reliability >= 0.9999) {
    throw new Error('reliability must be in (0.5, 0.9999)');
  }
  if (Math.abs(reliability - 0.9) < 1e-12) return 1.0;
  return 0.05 + 0.95 * Math.pow(Math.log(1 / reliability) / Math.log(1 / 0.9), 1 / 1.5);
}

function evaluateSingleBearing(
  spec: TaperedBearingSpec,
  inducedAxialLoadN: number,
  actualAxialLoadN: number,
  speedRpm: number,
  a1: number,
  aIso: number,
): SingleTaperedBearingResult {
  const fr = spec.radialLoadN;
  const fa = actualAxialLoadN;
  const y0 = spec.factorY0 ?? 0.55 * spec.factorY;

  const axialToRadialRatio = fr > 0 ? fa / fr : fa > 0 ? Infinity : 0;
  const axiallyLoaded = axialToRadialRatio > spec.factorE;
  const equivalentDynamicLoadN = axiallyLoaded ? 0.4 * fr + spec.factorY * fa : fr;
  const equivalentStaticLoadN = Math.max(fr, 0.5 * fr + y0 * fa);

  const l10MillionRev =
    equivalentDynamicLoadN > 0
      ? Math.pow(spec.dynamicRatingC_N / equivalentDynamicLoadN, ROLLER_LIFE_EXPONENT)
      : Infinity;
  const l10hHours = Number.isFinite(l10MillionRev)
    ? (1e6 / (60 * speedRpm)) * l10MillionRev
    : Infinity;
  const lnahHours = Number.isFinite(l10hHours) ? a1 * aIso * l10hHours : Infinity;
  const staticSafetyFactor =
    equivalentStaticLoadN > 0 ? spec.staticRatingC0_N / equivalentStaticLoadN : Infinity;

  return {
    inducedAxialLoadN,
    actualAxialLoadN,
    axialToRadialRatio,
    axiallyLoaded,
    equivalentDynamicLoadN,
    equivalentStaticLoadN,
    l10MillionRev,
    l10hHours,
    lnahHours,
    staticSafetyFactor,
  };
}

export function evaluatePairedTaperedRollerBearings(
  input: PairedTaperedBearingInput,
): PairedTaperedBearingResult {
  assertAllFiniteFields(input, 'evaluatePairedTaperedRollerBearings');
  validateBearing(input.bearingA, 'A');
  validateBearing(input.bearingB, 'B');
  if (input.speedRpm <= 0) throw new Error('speedRpm must be positive');
  if (input.centerSpacingMM <= 0) throw new Error('centerSpacingMM must be positive');

  const reliability = input.reliability ?? 0.9;
  const aIso = input.lifeModificationFactor ?? 1.0;
  if (aIso <= 0) throw new Error('lifeModificationFactor must be positive');
  const a1 = iso281ReliabilityFactor(reliability);

  const aA = input.bearingA.pressureCenterOffsetMM ?? 0;
  const aB = input.bearingB.pressureCenterOffsetMM ?? 0;
  const effectiveLoadCenterSpreadMM =
    input.arrangement === 'back-to-back-O'
      ? input.centerSpacingMM + aA + aB
      : input.centerSpacingMM - aA - aB;

  if (effectiveLoadCenterSpreadMM <= 0) {
    throw new Error('Effective load-center spread must be positive; increase centerSpacingMM');
  }

  // ISO 281 / SKF induced axial thrust forces: F_i = 0.5 * F_r / Y
  const fiA = (0.5 * input.bearingA.radialLoadN) / input.bearingA.factorY;
  const fiB = (0.5 * input.bearingB.radialLoadN) / input.bearingB.factorY;
  const ka = input.externalAxialLoadN;

  // Axial equilibrium: F_aA - F_aB = K_a with F_aA >= F_iA and F_aB >= F_iB
  let faA: number;
  let faB: number;
  if (fiB + ka >= fiA) {
    faB = fiB;
    faA = fiB + ka;
  } else {
    faA = fiA;
    faB = fiA - ka;
  }

  const resA = evaluateSingleBearing(input.bearingA, fiA, faA, input.speedRpm, a1, aIso);
  const resB = evaluateSingleBearing(input.bearingB, fiB, faB, input.speedRpm, a1, aIso);

  // Combined system Weibull life: L_sys = (L_A^(-beta) + L_B^(-beta))^(-1/beta)
  const invA = Number.isFinite(resA.l10MillionRev)
    ? Math.pow(resA.l10MillionRev, -ROLLER_WEIBULL_SLOPE)
    : 0;
  const invB = Number.isFinite(resB.l10MillionRev)
    ? Math.pow(resB.l10MillionRev, -ROLLER_WEIBULL_SLOPE)
    : 0;
  const sumInv = invA + invB;
  const systemL10MillionRev =
    sumInv > 0 ? Math.pow(sumInv, -1 / ROLLER_WEIBULL_SLOPE) : Infinity;
  const systemL10hHours = Number.isFinite(systemL10MillionRev)
    ? (1e6 / (60 * input.speedRpm)) * systemL10MillionRev
    : Infinity;
  const systemLnahHours = Number.isFinite(systemL10hHours) ? a1 * aIso * systemL10hHours : Infinity;

  return {
    arrangement: input.arrangement,
    effectiveLoadCenterSpreadMM,
    bearingA: resA,
    bearingB: resB,
    reliabilityFactorA1: a1,
    systemL10MillionRev,
    systemL10hHours,
    systemLnahHours,
    governingBearing: resA.l10hHours <= resB.l10hHours ? 'A' : 'B',
    minStaticSafetyFactor: Math.min(resA.staticSafetyFactor, resB.staticSafetyFactor),
  };
}
