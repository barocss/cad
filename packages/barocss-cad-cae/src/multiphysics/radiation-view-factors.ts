// #2405 Wave 25 Item 3: Thermal Radiation View Factors (Hottel/Howell) & Gray Diffuse Enclosure Radiosity Solver

import { assertAllFiniteFields, assertPositive } from '../internal/validation.js';

const STEFAN_BOLTZMANN = 5.670374419e-8; // W/(m^2 * K^4)

export interface GrayEnclosureSurfaceInput {
  readonly id: string;
  /** Surface area A_i in m^2. */
  readonly areaM2: number;
  /** Surface total hemispherical emissivity in (0, 1]. */
  readonly emissivity: number;
  /** Specify EITHER fixed surface temperatureK OR fixed netHeatRateW (e.g. 0 for reradiating refractory wall). */
  readonly temperatureK?: number;
  readonly netHeatRateW?: number;
}

export interface GrayEnclosureSurfaceResult {
  readonly id: string;
  readonly areaM2: number;
  readonly emissivity: number;
  readonly temperatureK: number;
  readonly blackbodyEmissivePowerWm2: number;
  readonly radiosityWm2: number;
  readonly irradiationWm2: number;
  readonly netHeatFluxWm2: number;
  readonly netHeatRateW: number;
}

export interface GrayEnclosureRadiosityResult {
  readonly surfaces: readonly GrayEnclosureSurfaceResult[];
  readonly maxRowSumError: number;
  readonly maxReciprocityError: number;
  readonly energyBalanceResidualW: number;
}

/**
 * Exact view factor F_12 between two identical aligned parallel rectangles of size
 * widthX by widthY separated by normal distance L (Howell Catalog C-11).
 */
export function viewFactorParallelRectangles(
  widthX: number,
  widthY: number,
  distanceL: number,
): number {
  assertPositive(widthX, 'widthX');
  assertPositive(widthY, 'widthY');
  assertPositive(distanceL, 'distanceL');
  if (widthX <= 0 || widthY <= 0 || distanceL <= 0) {
    throw new Error('widthX, widthY, and distanceL must be positive.');
  }
  const x = widthX / distanceL;
  const y = widthY / distanceL;
  const x2 = x * x;
  const y2 = y * y;
  const sx = Math.sqrt(1 + x2);
  const sy = Math.sqrt(1 + y2);

  const term1 = Math.log(Math.sqrt(((1 + x2) * (1 + y2)) / (1 + x2 + y2)));
  const term2 = x * sy * Math.atan(x / sy);
  const term3 = y * sx * Math.atan(y / sx);
  const term4 = -x * Math.atan(x) - y * Math.atan(y);

  return (2 / (Math.PI * x * y)) * (term1 + term2 + term3 + term4);
}

/**
 * Exact view factor F_12 from rectangle 1 (commonEdgeW x side1LengthY) to perpendicular
 * adjacent rectangle 2 (commonEdgeW x side2LengthZ) sharing commonEdgeW (Howell C-14).
 */
export function viewFactorPerpendicularRectangles(
  commonEdgeW: number,
  side1LengthY: number,
  side2LengthZ: number,
): number {
  assertPositive(commonEdgeW, 'commonEdgeW');
  assertPositive(side1LengthY, 'side1LengthY');
  assertPositive(side2LengthZ, 'side2LengthZ');
  if (commonEdgeW <= 0 || side1LengthY <= 0 || side2LengthZ <= 0) {
    throw new Error('commonEdgeW, side1LengthY, and side2LengthZ must be positive.');
  }
  const W = side1LengthY / commonEdgeW;
  const H = side2LengthZ / commonEdgeW;
  const W2 = W * W;
  const H2 = H * H;
  const hw = Math.sqrt(H2 + W2);

  const t1 = W * Math.atan(1 / W) + H * Math.atan(1 / H) - hw * Math.atan(1 / hw);
  const logArg =
    (((1 + W2) * (1 + H2)) / (1 + W2 + H2)) *
    Math.pow((W2 * (1 + W2 + H2)) / ((1 + W2) * (W2 + H2)), W2) *
    Math.pow((H2 * (1 + H2 + W2)) / ((1 + H2) * (H2 + W2)), H2);

  return (1 / (Math.PI * W)) * (t1 + 0.25 * Math.log(logArg));
}

/**
 * Exact view factor F_12 between two coaxial parallel circular disks of radii r1 and r2
 * separated by axial distance L (Howell Catalog C-41).
 */
export function viewFactorCoaxialDisks(
  radius1: number,
  radius2: number,
  distanceL: number,
): number {
  assertPositive(radius1, 'radius1');
  assertPositive(radius2, 'radius2');
  assertPositive(distanceL, 'distanceL');
  if (radius1 <= 0 || radius2 <= 0 || distanceL <= 0) {
    throw new Error('radius1, radius2, and distanceL must be positive.');
  }
  const R1 = radius1 / distanceL;
  const R2 = radius2 / distanceL;
  const S = 1 + (1 + R2 * R2) / (R1 * R1);
  const disc = Math.max(0, S * S - 4 * (R2 / R1) * (R2 / R1));
  return 0.5 * (S - Math.sqrt(disc));
}

function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(m[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(m[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivot = r;
      }
    }
    if (maxVal < 1e-14) {
      throw new Error('Singular radiosity matrix — ensure at least one surface has a prescribed temperature.');
    }
    if (pivot !== col) {
      const tmp = m[col];
      m[col] = m[pivot];
      m[pivot] = tmp;
    }
    const diag = m[col][col];
    for (let j = col; j <= n; j++) m[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = m[r][col];
      for (let j = col; j <= n; j++) {
        m[r][j] -= factor * m[col][j];
      }
    }
  }
  return m.map((row) => row[n]);
}

/**
 * Solves steady-state radiative heat transfer in an N-surface diffuse gray enclosure
 * (supporting arbitrary combinations of isothermal and prescribed-flux / reradiating walls).
 */
export function solveGrayEnclosureRadiosity(
  surfaces: readonly GrayEnclosureSurfaceInput[],
  viewFactorMatrix: readonly (readonly number[])[],
): GrayEnclosureRadiosityResult {
  assertAllFiniteFields(surfaces, 'solveGrayEnclosureRadiosity.surfaces');
  assertAllFiniteFields(viewFactorMatrix, 'solveGrayEnclosureRadiosity.viewFactorMatrix');
  const n = surfaces.length;
  if (n < 2) throw new Error('Enclosure requires at least 2 surfaces.');
  if (viewFactorMatrix.length !== n || viewFactorMatrix.some((row) => row.length !== n)) {
    throw new Error('viewFactorMatrix must be N x N matching surfaces length.');
  }

  let maxRowSumError = 0;
  let maxReciprocityError = 0;
  for (let i = 0; i < n; i++) {
    const s = surfaces[i];
    if (s.areaM2 <= 0 || s.emissivity <= 0 || s.emissivity > 1) {
      throw new Error(`Invalid area or emissivity on surface ${s.id}.`);
    }
    let rowSum = 0;
    for (let j = 0; j < n; j++) {
      rowSum += viewFactorMatrix[i][j];
      const recip = Math.abs(
        s.areaM2 * viewFactorMatrix[i][j] - surfaces[j].areaM2 * viewFactorMatrix[j][i],
      );
      if (recip > maxReciprocityError) maxReciprocityError = recip;
    }
    const err = Math.abs(rowSum - 1);
    if (err > maxRowSumError) maxRowSumError = err;
  }

  const A: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const rhs: number[] = new Array(n).fill(0);

  for (let i = 0; i < n; i++) {
    const s = surfaces[i];
    if (s.temperatureK !== undefined) {
      if (s.temperatureK <= 0) throw new Error(`temperatureK must be positive on surface ${s.id}.`);
      const eb = STEFAN_BOLTZMANN * Math.pow(s.temperatureK, 4);
      const refl = 1 - s.emissivity;
      for (let j = 0; j < n; j++) {
        A[i][j] = (i === j ? 1 : 0) - refl * viewFactorMatrix[i][j];
      }
      rhs[i] = s.emissivity * eb;
    } else if (s.netHeatRateW !== undefined) {
      for (let j = 0; j < n; j++) {
        A[i][j] = (i === j ? 1 : 0) - viewFactorMatrix[i][j];
      }
      rhs[i] = s.netHeatRateW / s.areaM2;
    } else {
      throw new Error(`Surface ${s.id} must specify either temperatureK or netHeatRateW.`);
    }
  }

  const J = solveLinearSystem(A, rhs);
  const results: GrayEnclosureSurfaceResult[] = [];
  let energyBalanceResidualW = 0;

  for (let i = 0; i < n; i++) {
    const s = surfaces[i];
    let G = 0;
    for (let j = 0; j < n; j++) {
      G += viewFactorMatrix[i][j] * J[j];
    }
    const netFlux = J[i] - G;
    const netRate = netFlux * s.areaM2;
    energyBalanceResidualW += netRate;

    let eb: number;
    let tempK: number;
    if (s.temperatureK !== undefined) {
      tempK = s.temperatureK;
      eb = STEFAN_BOLTZMANN * Math.pow(tempK, 4);
    } else {
      // J_i = eps*Eb_i + (1-eps)*G_i => Eb_i = (J_i - (1-eps)*G_i) / eps
      eb = Math.max(0, (J[i] - (1 - s.emissivity) * G) / s.emissivity);
      tempK = Math.pow(eb / STEFAN_BOLTZMANN, 0.25);
    }

    results.push({
      id: s.id,
      areaM2: s.areaM2,
      emissivity: s.emissivity,
      temperatureK: tempK,
      blackbodyEmissivePowerWm2: eb,
      radiosityWm2: J[i],
      irradiationWm2: G,
      netHeatFluxWm2: netFlux,
      netHeatRateW: netRate,
    });
  }

  return {
    surfaces: results,
    maxRowSumError,
    maxReciprocityError,
    energyBalanceResidualW,
  };
}
