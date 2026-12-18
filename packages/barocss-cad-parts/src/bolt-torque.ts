/**
 * Representative nut-factor (K) values for the torque-tension relation T = K * d * F.
 */
export const NUT_FACTORS = Object.freeze({
  lubricated: 0.15,
  drySteel: 0.2,
  zincPlated: 0.22,
});

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

/**
 * Computes required bolt tightening torque (N*m) using T = K * (d / 1000) * F.
 */
export function computeTighteningTorqueNm(
  nominalDiameterMm: number,
  preloadN: number,
  nutFactorK: number = NUT_FACTORS.drySteel,
): number {
  assertFinitePositive('nominalDiameterMm', nominalDiameterMm);
  assertFinitePositive('preloadN', preloadN);
  assertFinitePositive('nutFactorK', nutFactorK);
  return nutFactorK * (nominalDiameterMm / 1000) * preloadN;
}

/**
 * Computes expected axial bolt preload (N) from tightening torque (N*m): F = T / (K * d / 1000).
 */
export function computeBoltPreloadN(
  torqueNm: number,
  nominalDiameterMm: number,
  nutFactorK: number = NUT_FACTORS.drySteel,
): number {
  assertFinitePositive('torqueNm', torqueNm);
  assertFinitePositive('nominalDiameterMm', nominalDiameterMm);
  assertFinitePositive('nutFactorK', nutFactorK);
  return torqueNm / (nutFactorK * (nominalDiameterMm / 1000));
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
