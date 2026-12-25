import { assertNonNegative, assertPositive } from '../internal/validation.js';

/**
 * Paraxial ABCD Ray-Transfer Multi-Element Optical Lens System Analyzer.
 *
 * Benchmarks Zemax OpticStudio / Code V / Hecht (Optics) / Pedrotti:
 *  - Sequential spherical refraction & free-space translation 2x2 ABCD ray matrices
 *  - Exact system matrix determinant invariant det(M) = n_object / n_image
 *  - Effective focal length (EFL), optical power (diopters), BFL/FFL & principal planes H/H'
 *  - Working f-number, image-space NA, Petzval field curvature sum & finite-conjugate imaging
 */

export interface OpticalSurfaceInput {
  /** Spherical surface radius of curvature R (mm; > 0 center to right; null or Infinity = flat). */
  radiusMm: number | null;
  /** Axial thickness to next surface (mm; 0 for the final surface). */
  thicknessToNextMm: number;
  /** Refractive index immediately following this surface (default 1.0 for air). */
  indexAfter: number;
}

export interface OpticalLensAbcdInput {
  /** Sequential optical surfaces from object side to image side (length >= 1). */
  surfaces: OpticalSurfaceInput[];
  /** Refractive index of object space before surface 1 (default 1.0 air). */
  objectIndex?: number;
  /** Entrance pupil diameter D_ep (mm, default 25). */
  entrancePupilDiameterMm?: number;
  /** Optional finite object distance s_o in front of first vertex (> 0, mm) for conjugate imaging. */
  objectDistanceMm?: number;
}

export interface AbcdMatrix2x2 {
  a: number;
  b: number;
  c: number;
  d: number;
  determinant: number;
}

export interface OpticalLensAbcdResult {
  /** Total system 2x2 ABCD ray-transfer matrix from first vertex V1 to last vertex Vk. */
  systemMatrix: AbcdMatrix2x2;
  /** Total vertex-to-vertex axial track length (mm). */
  trackLengthMm: number;
  /** Optical power Phi = -n_image * C (1/mm). */
  opticalPowerPerMm: number;
  /** Optical power in diopters (1000 * Phi, m^-1). */
  opticalPowerDiopters: number;
  /** Image-space Effective Focal Length EFL = -1 / C (mm; Infinity if afocal). */
  effectiveFocalLengthMm: number;
  /** Back Focal Length BFL from last vertex Vk to rear focal point F' (mm). */
  backFocalLengthMm: number;
  /** Front Focal Length FFL from first vertex V1 to front focal point F (mm; negative if in front of V1). */
  frontFocalLengthMm: number;
  /** Image-space principal plane H' offset measured from last vertex Vk (mm). */
  rearPrincipalPlaneOffsetMm: number;
  /** Object-space principal plane H offset measured from first vertex V1 (mm). */
  frontPrincipalPlaneOffsetMm: number;
  /** Infinite-conjugate f-number = |EFL| / D_ep. */
  fNumber: number;
  /** Image-space Numerical Aperture NA = n_img * sin(atan(D_ep / (2 * |EFL|))). */
  numericalAperture: number;
  /** Petzval curvature sum P = sum((n_i - n_{i-1}) / (n_i * n_{i-1} * R_i)) (1/mm). */
  petzvalSumPerMm: number;
  /** Petzval surface radius of curvature R_P = -1 / P (mm; Infinity if flat field). */
  petzvalRadiusMm: number;
  /** Finite-conjugate image distance measured from last vertex Vk (mm; null if objectDistanceMm omitted). */
  imageDistanceFromLastVertexMm: number | null;
  /** Finite-conjugate transverse lateral magnification m (null if objectDistanceMm omitted). */
  lateralMagnification: number | null;
}

function multiply2x2(
  m2: [number, number, number, number],
  m1: [number, number, number, number],
): [number, number, number, number] {
  return [
    m2[0] * m1[0] + m2[1] * m1[2],
    m2[0] * m1[1] + m2[1] * m1[3],
    m2[2] * m1[0] + m2[3] * m1[2],
    m2[2] * m1[1] + m2[3] * m1[3],
  ];
}

/**
 * Computes the sequential paraxial 2x2 ABCD system ray-transfer matrix from the
 * first surface vertex V1 to the last surface vertex Vk.
 */
export function computeSystemAbcdMatrix(
  surfaces: OpticalSurfaceInput[],
  objectIndex = 1.0,
): AbcdMatrix2x2 {
  if (surfaces.length === 0) {
    throw new RangeError('At least one optical surface is required.');
  }
  assertPositive(objectIndex, 'objectIndex');

  let mat: [number, number, number, number] = [1, 0, 0, 1];
  let nPrev = objectIndex;

  for (let i = 0; i < surfaces.length; i++) {
    const surf = surfaces[i];
    assertPositive(surf.indexAfter, `surfaces[${i}].indexAfter`);
    assertNonNegative(surf.thicknessToNextMm, `surfaces[${i}].thicknessToNextMm`);
    if (surf.radiusMm !== null && (typeof surf.radiusMm !== 'number' || Number.isNaN(surf.radiusMm))) {
      throw new RangeError(`surfaces[${i}].radiusMm must be a number, null, or +/-Infinity (got ${String(surf.radiusMm)})`);
    }
    const isFlat =
      surf.radiusMm === null ||
      surf.radiusMm === Infinity ||
      surf.radiusMm === -Infinity ||
      Math.abs(surf.radiusMm) > 1e12;
    if (!isFlat && Math.abs(surf.radiusMm!) < 1e-9) {
      throw new RangeError(`Surface ${i} radiusMm cannot be zero.`);
    }

    const cRef = isFlat
      ? 0
      : (nPrev - surf.indexAfter) / (surf.indexAfter * surf.radiusMm!);
    const mRef: [number, number, number, number] = [
      1,
      0,
      cRef,
      nPrev / surf.indexAfter,
    ];
    mat = multiply2x2(mRef, mat);

    if (i < surfaces.length - 1 && surf.thicknessToNextMm > 0) {
      const mTrans: [number, number, number, number] = [
        1,
        surf.thicknessToNextMm,
        0,
        1,
      ];
      mat = multiply2x2(mTrans, mat);
    }
    nPrev = surf.indexAfter;
  }

  return {
    a: mat[0],
    b: mat[1],
    c: mat[2],
    d: mat[3],
    determinant: mat[0] * mat[3] - mat[1] * mat[2],
  };
}

/**
 * Analyzes a multi-element paraxial optical lens system via sequential ABCD
 * ray-transfer matrices.
 */
export function analyzeOpticalLensAbcd(
  input: OpticalLensAbcdInput,
): OpticalLensAbcdResult {
  const objectIndex = input.objectIndex ?? 1.0;
  const entrancePupilDiameterMm = input.entrancePupilDiameterMm ?? 25;
  assertPositive(objectIndex, 'objectIndex');
  assertPositive(entrancePupilDiameterMm, 'entrancePupilDiameterMm');

  const systemMatrix = computeSystemAbcdMatrix(input.surfaces, objectIndex);
  const { a, b, c, d, determinant } = systemMatrix;
  const imageIndex = input.surfaces[input.surfaces.length - 1].indexAfter;

  let trackLengthMm = 0;
  for (let i = 0; i < input.surfaces.length - 1; i++) {
    trackLengthMm += input.surfaces[i].thicknessToNextMm;
  }

  const opticalPowerPerMm = -imageIndex * c;
  const opticalPowerDiopters = opticalPowerPerMm * 1000;
  const isAfocal = Math.abs(c) < 1e-12;

  const effectiveFocalLengthMm = isAfocal ? Infinity : -1 / c;
  const backFocalLengthMm = isAfocal ? Infinity : -a / c;
  const frontFocalLengthMm = isAfocal ? Infinity : d / c;
  const rearPrincipalPlaneOffsetMm = isAfocal ? 0 : (1 - a) / c;
  const frontPrincipalPlaneOffsetMm = isAfocal ? 0 : (d - determinant) / c;

  const absEfl = Math.abs(effectiveFocalLengthMm);
  const fNumber = Number.isFinite(absEfl)
    ? absEfl / entrancePupilDiameterMm
    : Infinity;
  const numericalAperture = Number.isFinite(absEfl)
    ? imageIndex * Math.sin(Math.atan(entrancePupilDiameterMm / (2 * absEfl)))
    : 0;

  // Petzval sum across all refracting surfaces
  let petzvalSumPerMm = 0;
  let nPrev = objectIndex;
  for (const surf of input.surfaces) {
    const isFlat =
      surf.radiusMm === null ||
      !Number.isFinite(surf.radiusMm) ||
      Math.abs(surf.radiusMm) > 1e12;
    if (!isFlat) {
      petzvalSumPerMm +=
        (surf.indexAfter - nPrev) / (surf.indexAfter * nPrev * surf.radiusMm!);
    }
    nPrev = surf.indexAfter;
  }
  const petzvalRadiusMm =
    Math.abs(petzvalSumPerMm) < 1e-12 ? Infinity : -1 / petzvalSumPerMm;

  // Optional finite-conjugate imaging: translate s_o -> M -> translate s_i, require B_total = 0
  // [1 s_i; 0 1] * [A B; C D] * [1 s_o; 0 1] => B_total = A*s_o + B + s_i*(C*s_o + D) = 0
  let imageDistanceFromLastVertexMm: number | null = null;
  let lateralMagnification: number | null = null;
  if (input.objectDistanceMm !== undefined) {
    assertPositive(input.objectDistanceMm, 'objectDistanceMm');
    const so = input.objectDistanceMm;
    const denom = c * so + d;
    if (Math.abs(denom) > 1e-12) {
      const si = -(a * so + b) / denom;
      imageDistanceFromLastVertexMm = si;
      lateralMagnification = a + si * c;
    } else {
      imageDistanceFromLastVertexMm = Infinity;
      lateralMagnification = Infinity;
    }
  }

  return {
    systemMatrix,
    trackLengthMm,
    opticalPowerPerMm,
    opticalPowerDiopters,
    effectiveFocalLengthMm,
    backFocalLengthMm,
    frontFocalLengthMm,
    rearPrincipalPlaneOffsetMm,
    frontPrincipalPlaneOffsetMm,
    fNumber,
    numericalAperture,
    petzvalSumPerMm,
    petzvalRadiusMm,
    imageDistanceFromLastVertexMm,
    lateralMagnification,
  };
}
