// Wave 16 Item 2 (#2349): 3D Cauchy Stress Tensor Principal Eigensolver,
// Stress Invariants & Failure Theories (von Mises, Tresca, Rankine, Brittle Mohr-Coulomb, Modified Mohr),
// and 45-deg Rectangular / 60-deg Delta Strain-Gauge Rosette Decoder.
//
// Benchmarks analytical continuum mechanics & Shigley Ch. 3 / Ch. 5 failure criteria.

import { assertAllFiniteFields } from '../internal/validation.js';

export interface StressTensor3D {
  /** Normal stress components in MPa. */
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  /** Symmetric shear stress components in MPa. */
  readonly txy: number;
  readonly tyz: number;
  readonly tzx: number;
}

export interface FailureMaterialLimits {
  /** Ductile yield strength Sy in MPa (for von Mises & Tresca). */
  readonly yieldStrengthMPa?: number;
  /** Brittle ultimate tensile strength Sut in MPa (for Rankine, Mohr-Coulomb, Modified Mohr). */
  readonly ultimateTensileMPa?: number;
  /** Brittle ultimate compressive strength Suc > 0 in MPa (magnitude; defaults to Sut). */
  readonly ultimateCompressiveMPa?: number;
}

export interface StressTensor3DResult {
  /** Principal stresses sorted descending: s1 >= s2 >= s3 (MPa). */
  readonly principalStresses: readonly [number, number, number];
  /** Orthonormal unit eigenvectors corresponding to [s1, s2, s3]. */
  readonly principalDirections: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  /** Stress tensor invariants I1, J2, J3 and hydrostatic mean stress. */
  readonly invariantI1: number;
  readonly deviatoricJ2: number;
  readonly deviatoricJ3: number;
  readonly hydrostaticMeanStressMPa: number;
  readonly vonMisesStressMPa: number;
  readonly trescaStressMPa: number;
  readonly maxShearStressMPa: number;
  readonly octahedralShearStressMPa: number;
  /** Stress triaxiality sigma_m / sigma_vm (0 for pure shear, +1/3 for uniaxial tension). */
  readonly triaxiality: number;
  /** Lode angle in degrees in [-30, +30] (+30 uniaxial tension, 0 pure shear, -30 uniaxial compression). */
  readonly lodeAngleDeg: number;
  /** Failure theory safety factors (computed when corresponding material limits are supplied). */
  readonly vonMisesSafetyFactor?: number;
  readonly trescaSafetyFactor?: number;
  readonly rankineSafetyFactor?: number;
  readonly brittleMohrCoulombSafetyFactor?: number;
  readonly modifiedMohrSafetyFactor?: number;
}

/** Cyclic Jacobi symmetric 3x3 eigensolver returning sorted descending eigenvalues & unit eigenvectors. */
function solveSymmetric3x3Eigen(
  m00: number, m11: number, m22: number,
  m01: number, m12: number, m02: number,
): { values: [number, number, number]; vectors: [[number, number, number], [number, number, number], [number, number, number]] } {
  const A = [
    [m00, m01, m02],
    [m01, m11, m12],
    [m02, m12, m22],
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  const pairs: readonly (readonly [number, number])[] = [[0, 1], [0, 2], [1, 2]];
  for (let sweep = 0; sweep < 25; sweep++) {
    let maxOff = 0;
    for (const [p, q] of pairs) {
      const apq = A[p][q];
      if (Math.abs(apq) > maxOff) maxOff = Math.abs(apq);
      if (Math.abs(apq) < 1e-15) continue;

      const tau = (A[q][q] - A[p][p]) / (2 * apq);
      const t = tau >= 0
        ? 1 / (tau + Math.sqrt(1 + tau * tau))
        : -1 / (-tau + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;

      const app = A[p][p];
      const aqq = A[q][q];
      A[p][p] = app - t * apq;
      A[q][q] = aqq + t * apq;
      A[p][q] = 0;
      A[q][p] = 0;

      for (let r = 0; r < 3; r++) {
        if (r === p || r === q) continue;
        const arp = A[r][p];
        const arq = A[r][q];
        A[r][p] = c * arp - s * arq;
        A[p][r] = A[r][p];
        A[r][q] = s * arp + c * arq;
        A[q][r] = A[r][q];
      }

      for (let r = 0; r < 3; r++) {
        const vrp = V[r][p];
        const vrq = V[r][q];
        V[r][p] = c * vrp - s * vrq;
        V[r][q] = s * vrp + c * vrq;
      }
    }
    if (maxOff < 1e-14) break;
  }

  const order = [0, 1, 2].sort((i, j) => A[j][j] - A[i][i]);
  const vals: [number, number, number] = [A[order[0]][order[0]], A[order[1]][order[1]], A[order[2]][order[2]]];
  const vecs: [[number, number, number], [number, number, number], [number, number, number]] = [
    [V[0][order[0]], V[1][order[0]], V[2][order[0]]],
    [V[0][order[1]], V[1][order[1]], V[2][order[1]]],
    [V[0][order[2]], V[1][order[2]], V[2][order[2]]],
  ];
  return { values: vals, vectors: vecs };
}

/**
 * Evaluates a general 3D Cauchy stress tensor: principal stresses & directions,
 * hydrostatic/deviatoric invariants, Lode angle, triaxiality, and ductile/brittle safety factors.
 */
export function analyzeStressTensor3D(
  tensor: StressTensor3D,
  material?: FailureMaterialLimits,
): StressTensor3DResult {
  assertAllFiniteFields(tensor, 'analyzeStressTensor3D.tensor');
  if (material) assertAllFiniteFields(material, 'analyzeStressTensor3D.material');
  const { sx, sy, sz, txy, tyz, tzx } = tensor;
  const { values, vectors } = solveSymmetric3x3Eigen(sx, sy, sz, txy, tyz, tzx);
  const [s1, s2, s3] = values;

  const I1 = s1 + s2 + s3;
  const sm = I1 / 3;
  const d1 = s1 - sm;
  const d2 = s2 - sm;
  const d3 = s3 - sm;

  const J2 = ((s1 - s2) * (s1 - s2) + (s2 - s3) * (s2 - s3) + (s3 - s1) * (s3 - s1)) / 6;
  const J3 = d1 * d2 * d3;
  const vm = Math.sqrt(Math.max(0, 3 * J2));
  const tresca = s1 - s3;
  const maxShear = 0.5 * tresca;
  const octShear = (Math.SQRT2 / 3) * vm;
  const triaxiality = vm > 1e-12 ? sm / vm : 0;

  let lodeAngleDeg = 0;
  if (J2 > 1e-18) {
    // Conventional Lode angle in [-30, +30] deg: +30 for uniaxial tension (J3 > 0), -30 for compression (J3 < 0)
    const arg = Math.max(-1, Math.min(1, ((3 * Math.sqrt(3)) / 2) * (J3 / Math.pow(J2, 1.5))));
    lodeAngleDeg = ((Math.asin(arg) / 3) * 180) / Math.PI;
  }

  let vonMisesSafetyFactor: number | undefined;
  let trescaSafetyFactor: number | undefined;
  let rankineSafetyFactor: number | undefined;
  let brittleMohrCoulombSafetyFactor: number | undefined;
  let modifiedMohrSafetyFactor: number | undefined;

  if (material?.yieldStrengthMPa !== undefined) {
    const Sy = material.yieldStrengthMPa;
    if (!(Sy > 0)) throw new Error('yieldStrengthMPa must be positive.');
    vonMisesSafetyFactor = vm > 1e-12 ? Sy / vm : Infinity;
    trescaSafetyFactor = tresca > 1e-12 ? Sy / tresca : Infinity;
  }

  if (material?.ultimateTensileMPa !== undefined) {
    const Sut = material.ultimateTensileMPa;
    const Suc = Math.abs(material.ultimateCompressiveMPa ?? Sut);
    if (!(Sut > 0) || !(Suc > 0)) {
      throw new Error('ultimateTensileMPa and ultimateCompressiveMPa must be positive.');
    }

    // Rankine maximum normal stress
    const rTens = s1 > 1e-12 ? Sut / s1 : Infinity;
    const rComp = s3 < -1e-12 ? Suc / Math.abs(s3) : Infinity;
    rankineSafetyFactor = Math.min(rTens, rComp);

    // Brittle Mohr-Coulomb (BCM)
    if (s1 >= 0 && s3 >= 0) {
      brittleMohrCoulombSafetyFactor = s1 > 1e-12 ? Sut / s1 : Infinity;
    } else if (s1 <= 0 && s3 <= 0) {
      brittleMohrCoulombSafetyFactor = s3 < -1e-12 ? Suc / Math.abs(s3) : Infinity;
    } else {
      const invSF = s1 / Sut - s3 / Suc;
      brittleMohrCoulombSafetyFactor = invSF > 1e-12 ? 1 / invSF : Infinity;
    }

    // Modified Mohr (Shigley Ch. 5)
    if (s1 >= 0 && s3 >= 0) {
      modifiedMohrSafetyFactor = s1 > 1e-12 ? Sut / s1 : Infinity;
    } else if (s1 <= 0 && s3 <= 0) {
      modifiedMohrSafetyFactor = s3 < -1e-12 ? Suc / Math.abs(s3) : Infinity;
    } else if (Math.abs(s3) <= Math.abs(s1)) {
      modifiedMohrSafetyFactor = s1 > 1e-12 ? Sut / s1 : Infinity;
    } else {
      const invSF = ((Suc - Sut) * s1) / (Suc * Sut) - s3 / Suc;
      modifiedMohrSafetyFactor = invSF > 1e-12 ? 1 / invSF : Infinity;
    }
  }

  return {
    principalStresses: values,
    principalDirections: vectors,
    invariantI1: I1,
    deviatoricJ2: J2,
    deviatoricJ3: J3,
    hydrostaticMeanStressMPa: sm,
    vonMisesStressMPa: vm,
    trescaStressMPa: tresca,
    maxShearStressMPa: maxShear,
    octahedralShearStressMPa: octShear,
    triaxiality,
    lodeAngleDeg,
    vonMisesSafetyFactor,
    trescaSafetyFactor,
    rankineSafetyFactor,
    brittleMohrCoulombSafetyFactor,
    modifiedMohrSafetyFactor,
  };
}

// ---------------------------------------------------------------------------
// Strain-Gauge Rosette Decoder (45-deg Rectangular & 60-deg Delta)
// ---------------------------------------------------------------------------

export type StrainRosetteKind = 'rectangular-45' | 'delta-60';

export interface StrainRosetteSpec {
  readonly rosetteType: StrainRosetteKind;
  /** Measured gauge readings along axes A (0 deg), B (45 or 60 deg), C (90 or 120 deg). */
  readonly epsA: number;
  readonly epsB: number;
  readonly epsC: number;
  /** Input unit: 'strain' (m/m, default) or 'microstrain' (1e-6 m/m). */
  readonly unit?: 'strain' | 'microstrain';
  /** Isotropic linear-elastic material constants for Hooke's law plane-stress recovery. */
  readonly elasticModulusMPa: number;
  readonly poissonsRatio: number;
}

export interface StrainRosetteResult {
  /** Cartesian plane strains (dimensionless m/m). */
  readonly epsX: number;
  readonly epsY: number;
  readonly gammaXY: number;
  /** Principal in-plane strains eps1 >= eps2 and out-of-plane plane-stress strain eps3. */
  readonly principalStrain1: number;
  readonly principalStrain2: number;
  readonly outOfPlaneStrain3: number;
  readonly maxInPlaneShearStrain: number;
  /** Orientation of principal axis 1 measured CCW from Gauge A in degrees in (-90, +90]. */
  readonly principalAngleDeg: number;
  /** Recovered Hooke's law plane-stress state in MPa. */
  readonly stressXMPa: number;
  readonly stressYMPa: number;
  readonly shearXYMPa: number;
  readonly principalStress1MPa: number;
  readonly principalStress2MPa: number;
  readonly vonMisesStressMPa: number;
}

/**
 * Decodes 45-degree rectangular or 60-degree delta strain-gauge rosette readings into
 * Cartesian/principal strains, principal angle, and isotropic plane-stress components.
 */
export function decodeStrainGaugeRosette(spec: StrainRosetteSpec): StrainRosetteResult {
  assertAllFiniteFields(spec, 'decodeStrainGaugeRosette');
  const E = spec.elasticModulusMPa;
  const nu = spec.poissonsRatio;
  if (!(E > 0) || !(nu > -1 && nu < 0.5)) {
    throw new Error('StrainRosetteSpec requires positive elasticModulusMPa and -1 < poissonsRatio < 0.5.');
  }
  const scale = spec.unit === 'microstrain' ? 1e-6 : 1.0;
  const ea = spec.epsA * scale;
  const eb = spec.epsB * scale;
  const ec = spec.epsC * scale;

  let epsX: number;
  let epsY: number;
  let gammaXY: number;

  if (spec.rosetteType === 'rectangular-45') {
    epsX = ea;
    epsY = ec;
    gammaXY = 2 * eb - ea - ec;
  } else {
    // 60-degree delta rosette (0, 60, 120 deg)
    epsX = ea;
    epsY = (2 * (eb + ec) - ea) / 3;
    gammaXY = (2 / Math.sqrt(3)) * (eb - ec);
  }

  const avg = 0.5 * (epsX + epsY);
  const diff = 0.5 * (epsX - epsY);
  const halfGamma = 0.5 * gammaXY;
  const radius = Math.hypot(diff, halfGamma);

  const eps1 = avg + radius;
  const eps2 = avg - radius;
  const eps3 = (-nu / (1 - nu)) * (eps1 + eps2);
  const principalAngleDeg = (0.5 * Math.atan2(halfGamma, diff) * 180) / Math.PI;

  // Isotropic Hooke's law (plane stress)
  const coeff = E / (1 - nu * nu);
  const stressXMPa = coeff * (epsX + nu * epsY);
  const stressYMPa = coeff * (epsY + nu * epsX);
  const G = E / (2 * (1 + nu));
  const shearXYMPa = G * gammaXY;

  const s1 = coeff * (eps1 + nu * eps2);
  const s2 = coeff * (eps2 + nu * eps1);
  const vm = Math.sqrt(s1 * s1 - s1 * s2 + s2 * s2);

  return {
    epsX,
    epsY,
    gammaXY,
    principalStrain1: eps1,
    principalStrain2: eps2,
    outOfPlaneStrain3: eps3,
    maxInPlaneShearStrain: eps1 - eps2,
    principalAngleDeg,
    stressXMPa,
    stressYMPa,
    shearXYMPa,
    principalStress1MPa: s1,
    principalStress2MPa: s2,
    vonMisesStressMPa: vm,
  };
}
