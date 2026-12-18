export interface SymmetricStressTensor {
  xx: number;
  yy: number;
  zz: number;
  xy: number;
  yz: number;
  zx: number;
}

export interface PlaneStressPrincipalResult {
  /** Algebraically larger in-plane principal stress (sigma_1). */
  sigma1: number;
  /** Algebraically smaller in-plane principal stress (sigma_2). */
  sigma2: number;
  /** Maximum in-plane shear stress = (sigma_1 - sigma_2) / 2. */
  maxShear: number;
}

function assertFinite(name: string, value: number): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${value}`);
  }
}

function assertTensorFinite(tensor: SymmetricStressTensor): void {
  assertFinite('tensor.xx', tensor.xx);
  assertFinite('tensor.yy', tensor.yy);
  assertFinite('tensor.zz', tensor.zz);
  assertFinite('tensor.xy', tensor.xy);
  assertFinite('tensor.yz', tensor.yz);
  assertFinite('tensor.zx', tensor.zx);
}

/**
 * Computes the von Mises equivalent stress for a 3D symmetric Cauchy stress tensor.
 */
export function computeVonMisesStress(tensor: SymmetricStressTensor): number {
  assertTensorFinite(tensor);
  const dxy = tensor.xx - tensor.yy;
  const dyz = tensor.yy - tensor.zz;
  const dzx = tensor.zz - tensor.xx;
  const shear = tensor.xy ** 2 + tensor.yz ** 2 + tensor.zx ** 2;
  return Math.sqrt(0.5 * (dxy ** 2 + dyz ** 2 + dzx ** 2 + 6 * shear));
}

/**
 * Computes the mean (hydrostatic) normal stress = (xx + yy + zz) / 3.
 */
export function computeHydrostaticStress(tensor: SymmetricStressTensor): number {
  assertTensorFinite(tensor);
  return (tensor.xx + tensor.yy + tensor.zz) / 3;
}

/**
 * Computes principal stresses and maximum in-plane shear stress for 2D plane stress.
 */
export function computePlaneStressPrincipal(
  sigmaX: number,
  sigmaY: number,
  tauXY: number,
): PlaneStressPrincipalResult {
  assertFinite('sigmaX', sigmaX);
  assertFinite('sigmaY', sigmaY);
  assertFinite('tauXY', tauXY);
  const avg = 0.5 * (sigmaX + sigmaY);
  const radius = Math.hypot(0.5 * (sigmaX - sigmaY), tauXY);
  return {
    sigma1: avg + radius,
    sigma2: avg - radius,
    maxShear: radius,
  };
}

/**
 * Computes the static factor of safety (yieldStrength / equivalentStress).
 * Returns `Infinity` when `equivalentStress === 0`.
 */
export function computeSafetyFactor(yieldStrength: number, equivalentStress: number): number {
  assertFinite('yieldStrength', yieldStrength);
  assertFinite('equivalentStress', equivalentStress);
  if (yieldStrength <= 0) {
    throw new RangeError(`yieldStrength must be > 0, received ${yieldStrength}`);
  }
  if (equivalentStress < 0) {
    throw new RangeError(`equivalentStress must be >= 0, received ${equivalentStress}`);
  }
  if (equivalentStress === 0) {
    return Number.POSITIVE_INFINITY;
  }
  return yieldStrength / equivalentStress;
}
