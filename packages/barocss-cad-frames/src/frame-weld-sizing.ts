export type WeldStandard = 'AISC-360-22' | 'EC3' | 'AWS-D1.1';

export interface MemberSectionProps {
  readonly areaMM2: number;
  readonly wYMM3: number;
  readonly wZMM3: number;
  readonly wTMM3: number;
  readonly shearAreaMM2?: number;
}

export interface MemberInternalForces {
  readonly axialN: number;
  readonly shearYN: number;
  readonly shearZN: number;
  readonly torqueNMM: number;
  readonly momentYNMM: number;
  readonly momentZNMM: number;
}

export interface MemberUtilizationResult {
  readonly normalStressMPa: number;
  readonly shearStressMPa: number;
  readonly vonMisesMPa: number;
  readonly axialRatio: number;
  readonly bendingRatio: number;
  readonly shearTorsionRatio: number;
  readonly combinedUtilization: number;
  /** Clamped [0.0, 1.0] utilization factor for color-mapping. */
  readonly colorFactor: number;
  readonly pass: boolean;
}

export interface TimoshenkoDeflectionResult {
  readonly bendingDeflectionMM: number;
  readonly shearDeflectionMM: number;
  readonly totalDeflectionMM: number;
  readonly shearFraction: number;
}

export interface FilletWeldSizingOptions {
  readonly standard: WeldStandard;
  readonly weldForceN: number;
  readonly weldLengthMM: number;
  /** Electrode nominal tensile strength F_EXX in MPa (default: 480 MPa for E70XX). */
  readonly electrodeFexxMPa?: number;
  /** Base metal ultimate tensile strength f_u in MPa (default: 430 MPa for S275). */
  readonly baseFuMPa?: number;
  /** Eurocode 3 correlation factor beta_w (default: 0.85 for S275). */
  readonly betaW?: number;
  /** Eurocode 3 partial factor gamma_M2 (default: 1.25). */
  readonly gammaM2?: number;
}

export interface FilletWeldSizingResult {
  readonly standard: WeldStandard;
  readonly designStressMPa: number;
  readonly requiredThroatMM: number;
  readonly requiredLegMM: number;
  readonly forcePerMM: number;
}

const SQRT2 = Math.SQRT2;
const SQRT3 = Math.sqrt(3);

function assertPositiveFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || !(value > 0)) {
    throw new RangeError(`${label} must be finite and positive`);
  }
}

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be finite`);
  }
}

/**
 * Evaluates structural member axial, bending, shear, and torsion utilization against
 * material yield stress and returns a clamped [0, 1] factor for color-mapping.
 */
export function evaluateMemberUtilization(
  forces: MemberInternalForces,
  section: MemberSectionProps,
  yieldStressMPa: number,
): MemberUtilizationResult {
  assertPositiveFinite(yieldStressMPa, 'yieldStressMPa');
  assertPositiveFinite(section.areaMM2, 'section.areaMM2');
  assertPositiveFinite(section.wYMM3, 'section.wYMM3');
  assertPositiveFinite(section.wZMM3, 'section.wZMM3');
  assertPositiveFinite(section.wTMM3, 'section.wTMM3');
  assertFinite(forces.axialN, 'forces.axialN');
  assertFinite(forces.shearYN, 'forces.shearYN');
  assertFinite(forces.shearZN, 'forces.shearZN');
  assertFinite(forces.torqueNMM, 'forces.torqueNMM');
  assertFinite(forces.momentYNMM, 'forces.momentYNMM');
  assertFinite(forces.momentZNMM, 'forces.momentZNMM');

  const shearArea = section.shearAreaMM2 ?? section.areaMM2 * 0.5;
  assertPositiveFinite(shearArea, 'section.shearAreaMM2');

  const sigmaAxial = Math.abs(forces.axialN) / section.areaMM2;
  const sigmaBend =
    Math.abs(forces.momentYNMM) / section.wYMM3
    + Math.abs(forces.momentZNMM) / section.wZMM3;
  const normalStressMPa = sigmaAxial + sigmaBend;

  const shearMag = Math.hypot(forces.shearYN, forces.shearZN);
  const tauShear = shearMag / shearArea;
  const tauTorsion = Math.abs(forces.torqueNMM) / section.wTMM3;
  const shearStressMPa = tauShear + tauTorsion;

  const vonMisesMPa = Math.hypot(normalStressMPa, SQRT3 * shearStressMPa);
  const combinedUtilization = vonMisesMPa / yieldStressMPa;

  return {
    normalStressMPa,
    shearStressMPa,
    vonMisesMPa,
    axialRatio: sigmaAxial / yieldStressMPa,
    bendingRatio: sigmaBend / yieldStressMPa,
    shearTorsionRatio: (SQRT3 * shearStressMPa) / yieldStressMPa,
    combinedUtilization,
    colorFactor: Math.max(0, Math.min(1, combinedUtilization)),
    pass: combinedUtilization <= 1.0,
  };
}

/**
 * Computes analytical Timoshenko cantilever beam tip deflection combining Euler-Bernoulli
 * bending and first-order transverse shear deformation.
 */
export function computeTimoshenkoCantileverDeflection(
  loadN: number,
  lengthMM: number,
  elasticModulusMPa: number,
  secondMomentMM4: number,
  shearModulusMPa: number,
  shearAreaMM2: number,
): TimoshenkoDeflectionResult {
  assertFinite(loadN, 'loadN');
  assertPositiveFinite(lengthMM, 'lengthMM');
  assertPositiveFinite(elasticModulusMPa, 'elasticModulusMPa');
  assertPositiveFinite(secondMomentMM4, 'secondMomentMM4');
  assertPositiveFinite(shearModulusMPa, 'shearModulusMPa');
  assertPositiveFinite(shearAreaMM2, 'shearAreaMM2');

  const absLoad = Math.abs(loadN);
  const bendingDeflectionMM =
    (absLoad * Math.pow(lengthMM, 3)) / (3 * elasticModulusMPa * secondMomentMM4);
  const shearDeflectionMM = (absLoad * lengthMM) / (shearModulusMPa * shearAreaMM2);
  const totalDeflectionMM = bendingDeflectionMM + shearDeflectionMM;
  const shearFraction = totalDeflectionMM > 0 ? shearDeflectionMM / totalDeflectionMM : 0;

  return {
    bendingDeflectionMM,
    shearDeflectionMM,
    totalDeflectionMM,
    shearFraction,
  };
}

/**
 * Sizes required fillet-weld effective throat and leg thickness per AISC 360-22,
 * Eurocode 3 (EN 1993-1-8), or AWS D1.1.
 */
export function sizeFilletWeldThroat(
  options: FilletWeldSizingOptions,
): FilletWeldSizingResult {
  assertFinite(options.weldForceN, 'weldForceN');
  if (options.weldForceN < 0) {
    throw new RangeError('weldForceN must be non-negative');
  }
  assertPositiveFinite(options.weldLengthMM, 'weldLengthMM');

  const fexx = options.electrodeFexxMPa ?? 480;
  const baseFu = options.baseFuMPa ?? 430;
  const betaW = options.betaW ?? 0.85;
  const gammaM2 = options.gammaM2 ?? 1.25;
  assertPositiveFinite(fexx, 'electrodeFexxMPa');
  assertPositiveFinite(baseFu, 'baseFuMPa');
  assertPositiveFinite(betaW, 'betaW');
  assertPositiveFinite(gammaM2, 'gammaM2');

  let designStressMPa: number;
  switch (options.standard) {
    case 'AISC-360-22':
      designStressMPa = 0.75 * 0.6 * fexx;
      break;
    case 'EC3':
      designStressMPa = baseFu / (SQRT3 * betaW * gammaM2);
      break;
    case 'AWS-D1.1':
      designStressMPa = 0.3 * fexx;
      break;
    default:
      throw new RangeError(`unsupported weld standard "${String(options.standard)}"`);
  }

  const forcePerMM = options.weldForceN / options.weldLengthMM;
  const requiredThroatMM = forcePerMM / designStressMPa;
  const requiredLegMM = requiredThroatMM * SQRT2;

  return {
    standard: options.standard,
    designStressMPa,
    requiredThroatMM,
    requiredLegMM,
    forcePerMM,
  };
}
