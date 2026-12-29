/**
 * Representative nut-factor (K) values for the torque-tension relation T = K * d * F.
 */
export const NUT_FACTORS = Object.freeze({
  lubricated: 0.15,
  drySteel: 0.2,
  zincPlated: 0.22,
});

const FORBIDDEN_OPTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertSafeOptionsObject(obj: unknown, fnName: string): void {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new RangeError(`${fnName}: options must be a plain object`);
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_OPTION_KEYS.has(key)) {
      throw new RangeError(`${fnName}: options contains forbidden property key "${key}"`);
    }
  }
}

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

export interface TighteningTorqueOptions {
  /** Nominal fastener diameter d in mm (finite, > 0). */
  readonly nominalDiameterMm: number;
  /** Target axial bolt preload F in Newtons (finite, > 0). */
  readonly preloadN: number;
  /** Nut factor K (default: `NUT_FACTORS.drySteel = 0.2`, finite, > 0). */
  readonly nutFactorK?: number;
}

export interface BoltPreloadOptions {
  /** Applied tightening torque T in N*m (finite, > 0). */
  readonly torqueNm: number;
  /** Nominal fastener diameter d in mm (finite, > 0). */
  readonly nominalDiameterMm: number;
  /** Nut factor K (default: `NUT_FACTORS.drySteel = 0.2`, finite, > 0). */
  readonly nutFactorK?: number;
}

/**
 * Computes required bolt tightening torque (N*m) using `T = K * (d / 1000) * F`.
 * Accepts either positional `(nominalDiameterMm, preloadN, nutFactorK?)` or an options object
 * `({ nominalDiameterMm, preloadN, nutFactorK? })`.
 */
export function computeTighteningTorqueNm(
  nominalDiameterMm: number,
  preloadN: number,
  nutFactorK?: number,
): number;
export function computeTighteningTorqueNm(options: TighteningTorqueOptions): number;
export function computeTighteningTorqueNm(
  nominalDiameterMmOrOptions: number | TighteningTorqueOptions,
  preloadN?: number,
  nutFactorK?: number,
): number {
  let d: number;
  let f: number;
  let k: number;
  if (typeof nominalDiameterMmOrOptions === 'object') {
    assertSafeOptionsObject(nominalDiameterMmOrOptions, 'computeTighteningTorqueNm');
    if (preloadN !== undefined || nutFactorK !== undefined) {
      throw new RangeError(
        'computeTighteningTorqueNm: pass either positional (nominalDiameterMm, preloadN, nutFactorK?) or an options object, not both',
      );
    }
    d = nominalDiameterMmOrOptions.nominalDiameterMm;
    f = nominalDiameterMmOrOptions.preloadN;
    k = nominalDiameterMmOrOptions.nutFactorK ?? NUT_FACTORS.drySteel;
  } else {
    d = nominalDiameterMmOrOptions;
    f = preloadN as number;
    k = nutFactorK ?? NUT_FACTORS.drySteel;
  }
  assertFinitePositive('nominalDiameterMm', d);
  assertFinitePositive('preloadN', f);
  assertFinitePositive('nutFactorK', k);
  return k * (d / 1000) * f;
}

/**
 * Computes expected axial bolt preload (N) from tightening torque (N*m): `F = T / (K * d / 1000)`.
 * Accepts either positional `(torqueNm, nominalDiameterMm, nutFactorK?)` or an options object
 * `({ torqueNm, nominalDiameterMm, nutFactorK? })`.
 */
export function computeBoltPreloadN(
  torqueNm: number,
  nominalDiameterMm: number,
  nutFactorK?: number,
): number;
export function computeBoltPreloadN(options: BoltPreloadOptions): number;
export function computeBoltPreloadN(
  torqueNmOrOptions: number | BoltPreloadOptions,
  nominalDiameterMm?: number,
  nutFactorK?: number,
): number {
  let t: number;
  let d: number;
  let k: number;
  if (typeof torqueNmOrOptions === 'object') {
    assertSafeOptionsObject(torqueNmOrOptions, 'computeBoltPreloadN');
    if (nominalDiameterMm !== undefined || nutFactorK !== undefined) {
      throw new RangeError(
        'computeBoltPreloadN: pass either positional (torqueNm, nominalDiameterMm, nutFactorK?) or an options object, not both',
      );
    }
    t = torqueNmOrOptions.torqueNm;
    d = torqueNmOrOptions.nominalDiameterMm;
    k = torqueNmOrOptions.nutFactorK ?? NUT_FACTORS.drySteel;
  } else {
    t = torqueNmOrOptions;
    d = nominalDiameterMm as number;
    k = nutFactorK ?? NUT_FACTORS.drySteel;
  }
  assertFinitePositive('torqueNm', t);
  assertFinitePositive('nominalDiameterMm', d);
  assertFinitePositive('nutFactorK', k);
  return t / (k * (d / 1000));
}

/**
 * Computes ISO metric thread tensile stress area (mm^2):
 *   A_s = (pi / 4) * (d - 0.9382 * p)^2
 */
export function computeTensileStressAreaMm2(nominalDiameterMm: number, pitchMm: number): number {
  assertFinitePositive('nominalDiameterMm', nominalDiameterMm);
  assertFinitePositive('pitchMm', pitchMm);
  const effectiveDiameter = nominalDiameterMm - 0.9382 * pitchMm;
  if (effectiveDiameter <= 0) {
    throw new RangeError(
      `pitchMm (${pitchMm}) is too large for nominalDiameterMm (${nominalDiameterMm})`,
    );
  }
  return (Math.PI / 4) * effectiveDiameter ** 2;
}

/**
 * Computes nominal axial tensile stress (MPa = N/mm^2) across the bolt stress area.
 */
export function computeBoltAxialStressMPa(
  preloadN: number,
  tensileStressAreaMm2: number,
): number {
  assertFinitePositive('preloadN', preloadN);
  assertFinitePositive('tensileStressAreaMm2', tensileStressAreaMm2);
  return preloadN / tensileStressAreaMm2;
}
