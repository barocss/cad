/**
 * Single-View Metrology & Unconstrained Pinhole Camera Solver Utilities
 * (Handbook Section 2-2 — Criminisi/Reid/Zisserman IJCV 2000 & 3-Sweep SIGGRAPH Asia 2013).
 *
 * Implements the 4 core deterministic mathematical primitives for single-image Reverse CAD:
 * 1. `fitQuadraticVignetteBackground`: 6-term 2D quadratic polynomial least-squares studio
 *    background model B_c(x_n, y_n) from border pixels + foreground mask ||I - B||_2 > tau.
 * 2. `solveUnconstrainedPinholeCamera`: Levenberg-Marquardt nonlinear least-squares solver
 *    for (azDeg, elDeg, dist, target, fovYDeg) with unconstrained fovY in [8, 35] deg
 *    (studio telephoto macro allowed) and optional fillet silhouette offset.
 * 3. `solveApertureAxisFromEllipse`: orthogonal decomposition from 2D ellipse tilt alpha
 *    and axis ratio b/a to 3D unit axis vector a_axis.
 * 4. `sampleCylinderSurfaceGenerator`: camera-facing outer surface generator
 *    P_surf(d) = E0 + d * a + R * n_rad projected to image pixels.
 */
import { encodePngBytes } from '@barocss/cad-agent/views';
import { sha256Hex } from '@barocss/cad-model/util/digest';
import { decodeReferenceImage } from './imageCodec.ts';
import { CliRefusalError, roundNum, writeAtomicBytes } from './refusal.ts';

export const METROLOGY_SCHEMA_VERSION = 1 as const;
export const DEFAULT_FOV_Y_MIN_DEG = 8;
export const DEFAULT_FOV_Y_MAX_DEG = 35;

export type Vec3 = readonly [number, number, number];

// =============================================================================
// Linear Algebra Helpers (Pure, Zero-Dependency, Finite-Guarded)
// =============================================================================

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function normalize3(v: Vec3, label: string): [number, number, number] {
  const n = norm3(v);
  if (!Number.isFinite(n) || n < 1e-12) {
    throw new CliRefusalError({
      code: 'DEGENERATE_VECTOR',
      message: `${label} must be a non-zero finite 3D vector.`,
    });
  }
  return [v[0] / n, v[1] / n, v[2] / n];
}

function assertFiniteNumber(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: `${label} must be a finite number (received ${String(v)}).`,
    });
  }
  return v;
}

function assertFiniteVec3(v: unknown, label: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: `${label} must be a 3-element numeric vector [x, y, z].`,
    });
  }
  return [
    assertFiniteNumber(v[0], `${label}[0]`),
    assertFiniteNumber(v[1], `${label}[1]`),
    assertFiniteNumber(v[2], `${label}[2]`),
  ];
}

/** Solves an n x n linear system A x = b via Gaussian elimination with partial pivoting. */
function solveLinearSystem(A: readonly number[][], b: readonly number[]): number[] | null {
  const n = b.length;
  const M: number[][] = Array.from({ length: n }, (_, i) => [...A[i], b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const av = Math.abs(M[r][col]);
      if (av > pivotVal) {
        pivotVal = av;
        pivotRow = r;
      }
    }
    if (!Number.isFinite(pivotVal) || pivotVal < 1e-14) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / diag;
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) sum -= M[i][j] * x[j];
    const v = sum / M[i][i];
    if (!Number.isFinite(v)) return null;
    x[i] = v;
  }
  return x;
}

// =============================================================================
// 1. 6-Term 2D Quadratic Vignette Background Subtraction
// =============================================================================

export interface QuadraticVignetteInput {
  /** Raw RGBA buffer (width * height * 4 bytes). Mutually exclusive with `imageBytes`. */
  readonly rgba?: Uint8ClampedArray | Uint8Array;
  readonly width?: number;
  readonly height?: number;
  /** Encoded PNG or JPEG bytes. */
  readonly imageBytes?: Uint8Array;
  /** Width of the outer border band in pixels used to fit B_c(x_n, y_n) (default: max(2, round(min(W,H)*borderFraction))). */
  readonly borderPx?: number;
  /** Fractional border band width when borderPx is omitted (default: 0.08). */
  readonly borderFraction?: number;
  /** Euclidean RGB foreground threshold tau: M_fg = ||I - B||_2 > tau (default: 24). */
  readonly threshold?: number;
  /** Optional workspace-scoped PNG path to write the binary foreground mask (white=fg, black=bg). */
  readonly maskOut?: string;
}

export interface QuadraticVignetteReport {
  readonly schema: 'barocss-cad-vignette-background';
  readonly version: typeof METROLOGY_SCHEMA_VERSION;
  readonly ok: true;
  readonly width: number;
  readonly height: number;
  readonly borderPx: number;
  readonly borderSampleCount: number;
  readonly threshold: number;
  /** Polynomial coefficients [a0*x^2, a1*y^2, a2*x*y, a3*x, a4*y, a5] for R, G, B channels. */
  readonly coefficients: {
    readonly r: readonly [number, number, number, number, number, number];
    readonly g: readonly [number, number, number, number, number, number];
    readonly b: readonly [number, number, number, number, number, number];
  };
  readonly borderRmsRgb: readonly [number, number, number];
  readonly foregroundPixels: number;
  readonly totalPixels: number;
  readonly foregroundRatio: number;
  readonly bbox: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly maskSha256: string;
  readonly mask: Uint8Array;
  readonly maskOut?: string;
  readonly maskPngSha256?: string;
}

/** Evaluates a fitted 6-term quadratic background polynomial B_c(x_n, y_n). */
export function evaluateQuadraticBackground(
  coeffs: readonly [number, number, number, number, number, number],
  xn: number,
  yn: number,
): number {
  return (
    coeffs[0] * xn * xn +
    coeffs[1] * yn * yn +
    coeffs[2] * xn * yn +
    coeffs[3] * xn +
    coeffs[4] * yn +
    coeffs[5]
  );
}

/**
 * Fits a 6-term 2D quadratic polynomial background model B_c(x_n, y_n) per RGB channel over border
 * pixels (x_n, y_n in [-1, 1]^2) and segments foreground pixels with ||I - B||_2 > threshold.
 */
export async function fitQuadraticVignetteBackground(
  input: QuadraticVignetteInput,
): Promise<QuadraticVignetteReport> {
  if (!input || typeof input !== 'object') {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'fitQuadraticVignetteBackground requires an input object.' });
  }
  let rgba: Uint8ClampedArray | Uint8Array;
  let width: number;
  let height: number;
  if (input.imageBytes instanceof Uint8Array) {
    const decoded = decodeReferenceImage(input.imageBytes);
    rgba = decoded.data;
    width = decoded.width;
    height = decoded.height;
  } else if (input.rgba && typeof input.width === 'number' && typeof input.height === 'number') {
    width = input.width;
    height = input.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 3 || height < 3) {
      throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'Image dimensions must be integers >= 3.' });
    }
    if (input.rgba.length < width * height * 4) {
      throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'RGBA buffer is shorter than width * height * 4.' });
    }
    rgba = input.rgba;
  } else {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'Provide either `imageBytes` or `{ rgba, width, height }`.' });
  }

  const threshold = input.threshold !== undefined ? assertFiniteNumber(input.threshold, 'threshold') : 24;
  if (threshold < 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'threshold must be >= 0.' });
  }
  const borderFraction = input.borderFraction !== undefined ? assertFiniteNumber(input.borderFraction, 'borderFraction') : 0.08;
  if (borderFraction <= 0 || borderFraction >= 0.5) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'borderFraction must be in (0, 0.5).' });
  }
  const minDim = Math.min(width, height);
  const borderPx =
    input.borderPx !== undefined
      ? Math.floor(assertFiniteNumber(input.borderPx, 'borderPx'))
      : Math.max(2, Math.min(Math.floor(minDim / 4), Math.round(minDim * borderFraction)));
  if (borderPx < 1 || borderPx * 2 >= minDim) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: `borderPx (${borderPx}) must satisfy 1 <= borderPx < min(width, height)/2.`,
    });
  }

  // Accumulate 6x6 normal equations A^T A and 3 RHS vectors A^T y_c over border pixels.
  const ata: number[][] = Array.from({ length: 6 }, () => new Array<number>(6).fill(0));
  const atyR = new Array<number>(6).fill(0);
  const atyG = new Array<number>(6).fill(0);
  const atyB = new Array<number>(6).fill(0);
  const invWm1 = width > 1 ? 2 / (width - 1) : 0;
  const invHm1 = height > 1 ? 2 / (height - 1) : 0;
  let borderSampleCount = 0;

  const isBorder = (x: number, y: number): boolean =>
    x < borderPx || y < borderPx || x >= width - borderPx || y >= height - borderPx;

  for (let y = 0; y < height; y++) {
    const yn = y * invHm1 - 1;
    const yn2 = yn * yn;
    for (let x = 0; x < width; x++) {
      if (!isBorder(x, y)) continue;
      const off = (y * width + x) * 4;
      if (rgba[off + 3] < 128) continue;
      const xn = x * invWm1 - 1;
      const phi0 = xn * xn;
      const phi1 = yn2;
      const phi2 = xn * yn;
      const phi3 = xn;
      const phi4 = yn;
      const phi5 = 1;
      const phi = [phi0, phi1, phi2, phi3, phi4, phi5];
      const r = rgba[off];
      const g = rgba[off + 1];
      const b = rgba[off + 2];
      for (let i = 0; i < 6; i++) {
        const pi = phi[i];
        const row = ata[i];
        for (let j = i; j < 6; j++) row[j] += pi * phi[j];
        atyR[i] += pi * r;
        atyG[i] += pi * g;
        atyB[i] += pi * b;
      }
      borderSampleCount++;
    }
  }

  if (borderSampleCount < 6) {
    throw new CliRefusalError({
      code: 'INSUFFICIENT_BORDER_SAMPLES',
      message: `Need at least 6 opaque border pixels to fit 6-term quadratic background (found ${borderSampleCount}).`,
    });
  }

  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < i; j++) ata[i][j] = ata[j][i];
  }

  const solveChannel = (rhs: readonly number[]): [number, number, number, number, number, number] => {
    let sol = solveLinearSystem(ata, rhs);
    if (!sol) {
      const reg = ata.map((row, i) => row.map((v, j) => (i === j ? v + 1e-8 : v)));
      sol = solveLinearSystem(reg, rhs);
    }
    if (!sol) {
      throw new CliRefusalError({
        code: 'SINGULAR_BACKGROUND_FIT',
        message: 'Border pixels are degenerate and cannot uniquely determine the 6-term quadratic surface.',
      });
    }
    return [sol[0], sol[1], sol[2], sol[3], sol[4], sol[5]];
  };

  const cR = solveChannel(atyR);
  const cG = solveChannel(atyG);
  const cB = solveChannel(atyB);

  const totalPixels = width * height;
  const mask = new Uint8Array(totalPixels);
  const thrSq = threshold * threshold;
  let fgCount = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let errSqR = 0;
  let errSqG = 0;
  let errSqB = 0;

  for (let y = 0; y < height; y++) {
    const yn = y * invHm1 - 1;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      const off = idx * 4;
      if (rgba[off + 3] < 128) continue;
      const xn = x * invWm1 - 1;
      const br = evaluateQuadraticBackground(cR, xn, yn);
      const bg = evaluateQuadraticBackground(cG, xn, yn);
      const bb = evaluateQuadraticBackground(cB, xn, yn);
      const dr = rgba[off] - br;
      const dg = rgba[off + 1] - bg;
      const db = rgba[off + 2] - bb;
      if (isBorder(x, y)) {
        errSqR += dr * dr;
        errSqG += dg * dg;
        errSqB += db * db;
      }
      if (dr * dr + dg * dg + db * db > thrSq) {
        mask[idx] = 1;
        fgCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const bbox =
    fgCount > 0 && maxX >= minX && maxY >= minY
      ? {
          minX,
          minY,
          maxX,
          maxY,
          width: maxX - minX + 1,
          height: maxY - minY + 1,
        }
      : null;

  const maskSha256 = sha256Hex(mask);
  let maskOut: string | undefined;
  let maskPngSha256: string | undefined;
  if (typeof input.maskOut === 'string' && input.maskOut.trim().length > 0) {
    const outRgba = new Uint8ClampedArray(totalPixels * 4);
    for (let i = 0; i < totalPixels; i++) {
      const v = mask[i] ? 255 : 0;
      const o = i * 4;
      outRgba[o] = v;
      outRgba[o + 1] = v;
      outRgba[o + 2] = v;
      outRgba[o + 3] = 255;
    }
    const png = await encodePngBytes(outRgba, width, height);
    maskPngSha256 = sha256Hex(png);
    maskOut = writeAtomicBytes(input.maskOut.trim(), png).path;
  }

  const r6 = (arr: readonly [number, number, number, number, number, number]): [number, number, number, number, number, number] => [
    roundNum(arr[0], 6),
    roundNum(arr[1], 6),
    roundNum(arr[2], 6),
    roundNum(arr[3], 6),
    roundNum(arr[4], 6),
    roundNum(arr[5], 6),
  ];

  return {
    schema: 'barocss-cad-vignette-background',
    version: METROLOGY_SCHEMA_VERSION,
    ok: true,
    width,
    height,
    borderPx,
    borderSampleCount,
    threshold,
    coefficients: {
      r: r6(cR),
      g: r6(cG),
      b: r6(cB),
    },
    borderRmsRgb: [
      roundNum(Math.sqrt(errSqR / borderSampleCount), 4),
      roundNum(Math.sqrt(errSqG / borderSampleCount), 4),
      roundNum(Math.sqrt(errSqB / borderSampleCount), 4),
    ],
    foregroundPixels: fgCount,
    totalPixels,
    foregroundRatio: roundNum(fgCount / totalPixels, 6),
    bbox,
    maskSha256,
    mask,
    ...(maskOut ? { maskOut, maskPngSha256 } : {}),
  };
}

// =============================================================================
// 2. Unconstrained Pinhole Camera Model & Levenberg-Marquardt Solver
// =============================================================================

export interface PinholeCameraParams {
  /** Azimuth angle in degrees around +Z (0 = +X, 90 = +Y). */
  readonly azDeg: number;
  /** Elevation angle in degrees above XY plane (-89..89). */
  readonly elDeg: number;
  /** Distance D from target T to camera C along d_cam (positive). */
  readonly dist: number;
  /** Look-at target T = [tx, ty, tz]. */
  readonly target: Vec3;
  /** Vertical field of view in degrees (unconstrained studio telephoto [8, 35] allowed). */
  readonly fovYDeg: number;
}

export interface PinholeCameraBasis {
  readonly dCam: readonly [number, number, number];
  readonly cameraPosition: readonly [number, number, number];
  readonly forward: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
  readonly fPx: number;
}

export interface FilletOffsetSpec {
  /** Fillet radius r_f > 0 on top horizontal rim. */
  readonly filletRadius: number;
  /** Optional unit horizontal outward direction [nx, ny] in XY plane; defaults to normalized (P - T)_xy. */
  readonly outwardXY?: readonly [number, number];
}

export interface CameraCorrespondence {
  readonly id?: string;
  /** 3D world point P = [x, y, z] in mm. */
  readonly worldPoint: Vec3;
  /** Observed image pixel [u, v] (origin top-left, +u right, +v down). */
  readonly pixel: readonly [number, number];
  /** Optional correspondence weight (default 1.0). */
  readonly weight?: number;
  /** Optional rim fillet radius r_f for tangent silhouette offset: dXY = r_f(1-sin el), dZ = r_f(1-cos el). */
  readonly filletRadius?: number;
  /** Optional horizontal outward direction [nx, ny] for fillet silhouette shift. */
  readonly filletOutwardXY?: readonly [number, number];
}

export interface SolvePinholeCameraInput {
  readonly width: number;
  readonly height: number;
  readonly correspondences: readonly CameraCorrespondence[];
  readonly initial?: Partial<PinholeCameraParams>;
  /** Lower bound for fovYDeg (default: 8 deg — telephoto macro allowed). */
  readonly minFovYDeg?: number;
  /** Upper bound for fovYDeg (default: 35 deg). */
  readonly maxFovYDeg?: number;
  /** If true, hold `target` fixed at `initial.target` (or centroid of worldPoints). */
  readonly fixTarget?: boolean;
  readonly maxIterations?: number;
}

export interface CameraResidualEntry {
  readonly id: string;
  readonly observedPx: readonly [number, number];
  readonly projectedPx: readonly [number, number];
  readonly errU: number;
  readonly errV: number;
  readonly errPx: number;
}

export interface SolvePinholeCameraReport {
  readonly schema: 'barocss-cad-pinhole-camera-solve';
  readonly version: typeof METROLOGY_SCHEMA_VERSION;
  readonly ok: true;
  readonly width: number;
  readonly height: number;
  readonly camera: PinholeCameraParams;
  readonly basis: PinholeCameraBasis;
  readonly fovBoundsDeg: readonly [number, number];
  readonly rmsPx: number;
  readonly maxErrPx: number;
  readonly iterations: number;
  readonly converged: boolean;
  readonly residuals: readonly CameraResidualEntry[];
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** Computes camera position C, orthonormal screen basis (right, up, forward), and focal length f_px. */
export function buildPinholeCameraBasis(
  camera: PinholeCameraParams,
  height: number,
): PinholeCameraBasis {
  const az = assertFiniteNumber(camera.azDeg, 'camera.azDeg') * DEG2RAD;
  const el = assertFiniteNumber(camera.elDeg, 'camera.elDeg') * DEG2RAD;
  const dist = assertFiniteNumber(camera.dist, 'camera.dist');
  const fovYDeg = assertFiniteNumber(camera.fovYDeg, 'camera.fovYDeg');
  const target = assertFiniteVec3(camera.target, 'camera.target');
  if (dist <= 1e-6) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'camera.dist must be > 0.' });
  }
  if (fovYDeg <= 0.1 || fovYDeg >= 179) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'camera.fovYDeg must be in (0.1, 179).' });
  }
  if (!Number.isFinite(height) || height <= 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'Image height must be > 0.' });
  }

  const cosEl = Math.cos(el);
  const sinEl = Math.sin(el);
  const dCam: [number, number, number] = [cosEl * Math.cos(az), cosEl * Math.sin(az), sinEl];
  const cameraPosition: [number, number, number] = [
    target[0] + dist * dCam[0],
    target[1] + dist * dCam[1],
    target[2] + dist * dCam[2],
  ];
  const forward: [number, number, number] = [-dCam[0], -dCam[1], -dCam[2]];

  // r = normalize(f x e_z), with clean pole fallback when |el| -> 90 deg
  let rx = forward[1];
  let ry = -forward[0];
  let rz = 0;
  let rNorm = Math.hypot(rx, ry, rz);
  if (rNorm < 1e-9) {
    rx = -Math.sin(az);
    ry = Math.cos(az);
    rz = 0;
    rNorm = Math.hypot(rx, ry, rz);
  }
  const right: [number, number, number] = [rx / rNorm, ry / rNorm, rz / rNorm];
  const up = cross3(right, forward);
  const fPx = (height * 0.5) / Math.tan((fovYDeg * DEG2RAD) * 0.5);

  return { dCam, cameraPosition, forward, right, up, fPx };
}

/**
 * Computes effective 3D point after applying the Handbook §2-2 fillet silhouette offset:
 *   Delta_xy = r_f * (1 - sin(el)),  Delta_z = r_f * (1 - cos(el))
 */
export function applyFilletSilhouetteOffset(
  worldPoint: Vec3,
  target: Vec3,
  elDeg: number,
  fillet?: FilletOffsetSpec,
): [number, number, number] {
  if (!fillet || !Number.isFinite(fillet.filletRadius) || fillet.filletRadius <= 0) {
    return [worldPoint[0], worldPoint[1], worldPoint[2]];
  }
  const el = Math.abs(elDeg) * DEG2RAD;
  const rF = fillet.filletRadius;
  const deltaXY = rF * (1 - Math.sin(el));
  const deltaZ = rF * (1 - Math.cos(el));
  let ox: number;
  let oy: number;
  if (fillet.outwardXY) {
    const n = Math.hypot(fillet.outwardXY[0], fillet.outwardXY[1]);
    ox = n > 1e-12 ? fillet.outwardXY[0] / n : 0;
    oy = n > 1e-12 ? fillet.outwardXY[1] / n : 0;
  } else {
    const dx = worldPoint[0] - target[0];
    const dy = worldPoint[1] - target[1];
    const n = Math.hypot(dx, dy);
    ox = n > 1e-12 ? dx / n : 0;
    oy = n > 1e-12 ? dy / n : 0;
  }
  return [
    worldPoint[0] - deltaXY * ox,
    worldPoint[1] - deltaXY * oy,
    worldPoint[2] - deltaZ,
  ];
}

/** Projects a 3D world point P through the pinhole camera model to image pixel [u, v] and depth. */
export function projectPinholePoint(
  camera: PinholeCameraParams,
  width: number,
  height: number,
  worldPoint: Vec3,
  fillet?: FilletOffsetSpec,
  cachedBasis?: PinholeCameraBasis,
): { readonly u: number; readonly v: number; readonly depth: number } {
  const basis = cachedBasis ?? buildPinholeCameraBasis(camera, height);
  const p = applyFilletSilhouetteOffset(worldPoint, camera.target, camera.elDeg, fillet);
  const dx = p[0] - basis.cameraPosition[0];
  const dy = p[1] - basis.cameraPosition[1];
  const dz = p[2] - basis.cameraPosition[2];
  const depth = dx * basis.forward[0] + dy * basis.forward[1] + dz * basis.forward[2];
  const safeDepth = Math.abs(depth) < 1e-9 ? (depth >= 0 ? 1e-9 : -1e-9) : depth;
  const rx = dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2];
  const uy = dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2];
  return {
    u: width * 0.5 + (rx / safeDepth) * basis.fPx,
    v: height * 0.5 - (uy / safeDepth) * basis.fPx,
    depth,
  };
}

/**
 * Nonlinear Levenberg-Marquardt solver for unconstrained pinhole camera parameters
 * `(azDeg, elDeg, dist, target, fovYDeg)` with `fovYDeg in [minFovYDeg, maxFovYDeg]`
 * (default `[8, 35]` deg so studio telephoto lenses are recovered accurately).
 */
export function solveUnconstrainedPinholeCamera(
  input: SolvePinholeCameraInput,
): SolvePinholeCameraReport {
  if (!input || typeof input !== 'object') {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'solveUnconstrainedPinholeCamera requires an input object.' });
  }
  const width = assertFiniteNumber(input.width, 'width');
  const height = assertFiniteNumber(input.height, 'height');
  if (width <= 0 || height <= 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'Image width and height must be > 0.' });
  }
  if (!Array.isArray(input.correspondences) || input.correspondences.length < 4) {
    throw new CliRefusalError({
      code: 'INSUFFICIENT_CORRESPONDENCES',
      message: 'solveUnconstrainedPinholeCamera requires at least 4 3D-2D correspondences.',
    });
  }

  const minFovYDeg = input.minFovYDeg !== undefined ? assertFiniteNumber(input.minFovYDeg, 'minFovYDeg') : DEFAULT_FOV_Y_MIN_DEG;
  const maxFovYDeg = input.maxFovYDeg !== undefined ? assertFiniteNumber(input.maxFovYDeg, 'maxFovYDeg') : DEFAULT_FOV_Y_MAX_DEG;
  if (minFovYDeg <= 0.5 || maxFovYDeg >= 175 || minFovYDeg >= maxFovYDeg) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: `fovY bounds [${minFovYDeg}, ${maxFovYDeg}] must satisfy 0.5 < minFovYDeg < maxFovYDeg < 175.`,
    });
  }

  const maxIterations =
    input.maxIterations !== undefined
      ? Math.max(10, Math.min(500, Math.floor(assertFiniteNumber(input.maxIterations, 'maxIterations'))))
      : 120;

  interface ValidCorr {
    readonly id: string;
    readonly worldPoint: [number, number, number];
    readonly u: number;
    readonly v: number;
    readonly sqrtWeight: number;
    readonly fillet?: FilletOffsetSpec;
  }

  const corrs: ValidCorr[] = input.correspondences.map((c, idx) => {
    if (!c || typeof c !== 'object') {
      throw new CliRefusalError({ code: 'INVALID_PARAMS', message: `correspondences[${idx}] must be an object.` });
    }
    const wp = assertFiniteVec3(c.worldPoint, `correspondences[${idx}].worldPoint`);
    if (!Array.isArray(c.pixel) || c.pixel.length !== 2) {
      throw new CliRefusalError({ code: 'INVALID_PARAMS', message: `correspondences[${idx}].pixel must be [u, v].` });
    }
    const u = assertFiniteNumber(c.pixel[0], `correspondences[${idx}].pixel[0]`);
    const v = assertFiniteNumber(c.pixel[1], `correspondences[${idx}].pixel[1]`);
    const w = c.weight !== undefined ? assertFiniteNumber(c.weight, `correspondences[${idx}].weight`) : 1.0;
    if (w <= 0) {
      throw new CliRefusalError({ code: 'INVALID_PARAMS', message: `correspondences[${idx}].weight must be > 0.` });
    }
    let fillet: FilletOffsetSpec | undefined;
    if (c.filletRadius !== undefined) {
      const rF = assertFiniteNumber(c.filletRadius, `correspondences[${idx}].filletRadius`);
      if (rF < 0) {
        throw new CliRefusalError({ code: 'INVALID_PARAMS', message: `correspondences[${idx}].filletRadius must be >= 0.` });
      }
      if (rF > 0) {
        let outwardXY: [number, number] | undefined;
        if (c.filletOutwardXY !== undefined) {
          if (!Array.isArray(c.filletOutwardXY) || c.filletOutwardXY.length !== 2) {
            throw new CliRefusalError({ code: 'INVALID_PARAMS', message: `correspondences[${idx}].filletOutwardXY must be [nx, ny].` });
          }
          outwardXY = [
            assertFiniteNumber(c.filletOutwardXY[0], `correspondences[${idx}].filletOutwardXY[0]`),
            assertFiniteNumber(c.filletOutwardXY[1], `correspondences[${idx}].filletOutwardXY[1]`),
          ];
        }
        fillet = { filletRadius: rF, ...(outwardXY ? { outwardXY } : {}) };
      }
    }
    return {
      id: typeof c.id === 'string' && c.id.trim() ? c.id.trim() : `pt_${idx}`,
      worldPoint: wp,
      u,
      v,
      sqrtWeight: Math.sqrt(w),
      ...(fillet ? { fillet } : {}),
    };
  });

  // Compute centroid & characteristic radius of the 3D points for sensible defaults & scaling.
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const c of corrs) {
    cx += c.worldPoint[0];
    cy += c.worldPoint[1];
    cz += c.worldPoint[2];
  }
  cx /= corrs.length;
  cy /= corrs.length;
  cz /= corrs.length;
  let maxRadius = 1;
  for (const c of corrs) {
    const d = Math.hypot(c.worldPoint[0] - cx, c.worldPoint[1] - cy, c.worldPoint[2] - cz);
    if (d > maxRadius) maxRadius = d;
  }

  const fixTarget = input.fixTarget === true;
  const initTarget: [number, number, number] =
    input.initial?.target ? assertFiniteVec3(input.initial.target, 'initial.target') : [cx, cy, cz];
  const initDist =
    input.initial?.dist !== undefined ? assertFiniteNumber(input.initial.dist, 'initial.dist') : maxRadius * 8;
  const initAz =
    input.initial?.azDeg !== undefined ? assertFiniteNumber(input.initial.azDeg, 'initial.azDeg') : 45;
  const initEl =
    input.initial?.elDeg !== undefined ? assertFiniteNumber(input.initial.elDeg, 'initial.elDeg') : 20;
  const initFov =
    input.initial?.fovYDeg !== undefined
      ? Math.max(minFovYDeg, Math.min(maxFovYDeg, assertFiniteNumber(input.initial.fovYDeg, 'initial.fovYDeg')))
      : Math.max(minFovYDeg, Math.min(maxFovYDeg, 18));

  const paramDim = fixTarget ? 4 : 7;
  // Parameter vector layout:
  //   fixTarget=true:  [azDeg, elDeg, logDist, fovYDeg]
  //   fixTarget=false: [azDeg, elDeg, logDist, tx, ty, tz, fovYDeg]
  const unpackParams = (p: readonly number[]): PinholeCameraParams => {
    const azDeg = p[0];
    const elDeg = Math.max(-88.5, Math.min(88.5, p[1]));
    const dist = Math.exp(Math.max(-6, Math.min(18, p[2])));
    if (fixTarget) {
      return {
        azDeg,
        elDeg,
        dist,
        target: initTarget,
        fovYDeg: Math.max(minFovYDeg, Math.min(maxFovYDeg, p[3])),
      };
    }
    return {
      azDeg,
      elDeg,
      dist,
      target: [p[3], p[4], p[5]],
      fovYDeg: Math.max(minFovYDeg, Math.min(maxFovYDeg, p[6])),
    };
  };

  const clampParams = (p: number[]): number[] => {
    const out = [...p];
    out[1] = Math.max(-88.5, Math.min(88.5, out[1]));
    out[2] = Math.max(-6, Math.min(18, out[2]));
    const fovIdx = fixTarget ? 3 : 6;
    out[fovIdx] = Math.max(minFovYDeg, Math.min(maxFovYDeg, out[fovIdx]));
    return out;
  };

  const evalResiduals = (p: readonly number[]): { readonly r: Float64Array; readonly cost: number; readonly validDepth: boolean } => {
    const cam = unpackParams(p);
    const basis = buildPinholeCameraBasis(cam, height);
    const r = new Float64Array(corrs.length * 2);
    let cost = 0;
    let validDepth = true;
    for (let i = 0; i < corrs.length; i++) {
      const c = corrs[i];
      const proj = projectPinholePoint(cam, width, height, c.worldPoint, c.fillet, basis);
      if (proj.depth <= 1e-3) {
        validDepth = false;
        const pen = 1e4 * (1 - proj.depth);
        r[i * 2] = pen;
        r[i * 2 + 1] = pen;
        cost += 2 * pen * pen;
      } else {
        const eu = (proj.u - c.u) * c.sqrtWeight;
        const ev = (proj.v - c.v) * c.sqrtWeight;
        r[i * 2] = eu;
        r[i * 2 + 1] = ev;
        cost += eu * eu + ev * ev;
      }
    }
    return { r, cost, validDepth };
  };

  const fdEps = fixTarget
    ? [1e-4, 1e-4, 1e-5, 1e-4]
    : [1e-4, 1e-4, 1e-5, Math.max(1e-4, maxRadius * 1e-5), Math.max(1e-4, maxRadius * 1e-5), Math.max(1e-4, maxRadius * 1e-5), 1e-4];

  const runLmFrom = (seed: number[]): { readonly p: number[]; readonly cost: number; readonly iters: number; readonly converged: boolean } => {
    let p = clampParams(seed);
    let cur = evalResiduals(p);
    let lambda = 1e-3;
    let converged = false;
    let iter = 0;

    const m = corrs.length * 2;
    const J: number[][] = Array.from({ length: m }, () => new Array<number>(paramDim).fill(0));
    const jtj: number[][] = Array.from({ length: paramDim }, () => new Array<number>(paramDim).fill(0));
    const jtr = new Array<number>(paramDim).fill(0);

    for (iter = 0; iter < maxIterations; iter++) {
      if (cur.cost < 1e-12 && cur.validDepth) {
        converged = true;
        break;
      }

      // Central finite-difference Jacobian
      for (let k = 0; k < paramDim; k++) {
        const h = fdEps[k];
        const pPlus = [...p];
        const pMinus = [...p];
        pPlus[k] += h;
        pMinus[k] -= h;
        const rPlus = evalResiduals(pPlus).r;
        const rMinus = evalResiduals(pMinus).r;
        const inv2h = 0.5 / h;
        for (let i = 0; i < m; i++) {
          J[i][k] = (rPlus[i] - rMinus[i]) * inv2h;
        }
      }

      // Normal equations J^T J and -J^T r
      for (let a = 0; a < paramDim; a++) {
        jtr[a] = 0;
        for (let b = a; b < paramDim; b++) jtj[a][b] = 0;
      }
      for (let i = 0; i < m; i++) {
        const ji = J[i];
        const ri = cur.r[i];
        for (let a = 0; a < paramDim; a++) {
          const jia = ji[a];
          jtr[a] -= jia * ri;
          for (let b = a; b < paramDim; b++) {
            jtj[a][b] += jia * ji[b];
          }
        }
      }
      for (let a = 0; a < paramDim; a++) {
        for (let b = 0; b < a; b++) jtj[a][b] = jtj[b][a];
      }

      // Stationary gradient check for noisy non-zero-residual minima
      let maxGrad = 0;
      for (let a = 0; a < paramDim; a++) {
        const gAbs = Math.abs(jtr[a]);
        if (gAbs > maxGrad) maxGrad = gAbs;
      }
      if (maxGrad < 1e-4 && cur.validDepth) {
        converged = true;
        break;
      }

      let accepted = false;
      for (let dampTry = 0; dampTry < 10; dampTry++) {
        const damped = jtj.map((row, a) =>
          row.map((val, b) => (a === b ? val + lambda * (Math.abs(val) + 1e-6) : val)),
        );
        const step = solveLinearSystem(damped, jtr);
        if (!step) {
          lambda *= 10;
          continue;
        }
        const cand = clampParams(p.map((v, k) => v + step[k]));
        const next = evalResiduals(cand);
        if (next.cost < cur.cost) {
          const relImprove = (cur.cost - next.cost) / Math.max(cur.cost, 1e-12);
          const stepNorm = Math.sqrt(step.reduce((acc, s) => acc + s * s, 0));
          p = cand;
          cur = next;
          lambda = Math.max(1e-9, lambda * 0.3);
          accepted = true;
          if (cur.validDepth && (relImprove < 1e-9 || stepNorm < 1e-7)) {
            converged = true;
          }
          break;
        }
        lambda = Math.min(1e9, lambda * 5);
      }

      if (!accepted) {
        // Unable to decrease cost further after damping -> reached stationary minimum
        if (iter > 0 && cur.validDepth) converged = true;
        break;
      }
      if (converged) break;
    }

    return { p, cost: cur.cost, iters: iter, converged: converged || (cur.cost < 1e-4 && cur.validDepth) };
  };

  // Multi-start over unconstrained FOV range (including telephoto macro) + azimuth seeds when no initial az given.
  const fovSeeds = Array.from(
    new Set([
      initFov,
      Math.max(minFovYDeg, Math.min(maxFovYDeg, 12)),
      Math.max(minFovYDeg, Math.min(maxFovYDeg, 22)),
      Math.max(minFovYDeg, Math.min(maxFovYDeg, 32)),
    ]),
  );
  const azSeeds =
    input.initial?.azDeg !== undefined
      ? [initAz]
      : [0, 45, 90, 135, 180, 225, 270, 315];
  const elSeeds =
    input.initial?.elDeg !== undefined
      ? [initEl]
      : [15, 35];

  const makeSeed = (az: number, el: number, distVal: number, fov: number): number[] =>
    fixTarget
      ? [az, el, Math.log(Math.max(1e-3, distVal)), fov]
      : [az, el, Math.log(Math.max(1e-3, distVal)), initTarget[0], initTarget[1], initTarget[2], fov];

  // Quick coarse ranking of seeds, then run LM on the top candidates + direct initial seed.
  const candidates: Array<{ readonly seed: number[]; readonly coarseCost: number }> = [];
  for (const az of azSeeds) {
    for (const el of elSeeds) {
      for (const fov of fovSeeds) {
        // Scale initial distance roughly inversely with tan(fov/2) to preserve apparent size
        const scaledDist = initDist * (Math.tan((initFov * DEG2RAD) / 2) / Math.tan((fov * DEG2RAD) / 2));
        const seed = makeSeed(az, el, scaledDist, fov);
        candidates.push({ seed, coarseCost: evalResiduals(seed).cost });
      }
    }
  }
  candidates.sort((a, b) => a.coarseCost - b.coarseCost);
  const topSeeds = candidates.slice(0, Math.min(6, candidates.length)).map((c) => c.seed);
  if (input.initial) {
    topSeeds.unshift(makeSeed(initAz, initEl, initDist, initFov));
  }

  let best = runLmFrom(topSeeds[0]);
  for (let i = 1; i < topSeeds.length; i++) {
    if (best.cost < 1e-8) break;
    const trial = runLmFrom(topSeeds[i]);
    if (trial.cost < best.cost) best = trial;
  }

  const solvedCamRaw = unpackParams(best.p);
  // Normalize azDeg into (-180, 180]
  let normAz = ((solvedCamRaw.azDeg % 360) + 360) % 360;
  if (normAz > 180) normAz -= 360;
  const solvedCam: PinholeCameraParams = {
    azDeg: roundNum(normAz, 6),
    elDeg: roundNum(solvedCamRaw.elDeg, 6),
    dist: roundNum(solvedCamRaw.dist, 6),
    target: [
      roundNum(solvedCamRaw.target[0], 6),
      roundNum(solvedCamRaw.target[1], 6),
      roundNum(solvedCamRaw.target[2], 6),
    ],
    fovYDeg: roundNum(solvedCamRaw.fovYDeg, 6),
  };

  const finalBasis = buildPinholeCameraBasis(solvedCam, height);
  let sumSqErr = 0;
  let maxErrPx = 0;
  const residuals: CameraResidualEntry[] = corrs.map((c) => {
    const proj = projectPinholePoint(solvedCam, width, height, c.worldPoint, c.fillet, finalBasis);
    const errU = proj.u - c.u;
    const errV = proj.v - c.v;
    const errPx = Math.hypot(errU, errV);
    sumSqErr += errPx * errPx;
    if (errPx > maxErrPx) maxErrPx = errPx;
    return {
      id: c.id,
      observedPx: [roundNum(c.u, 4), roundNum(c.v, 4)],
      projectedPx: [roundNum(proj.u, 4), roundNum(proj.v, 4)],
      errU: roundNum(errU, 4),
      errV: roundNum(errV, 4),
      errPx: roundNum(errPx, 4),
    };
  });
  const rmsPx = Math.sqrt(sumSqErr / corrs.length);

  return {
    schema: 'barocss-cad-pinhole-camera-solve',
    version: METROLOGY_SCHEMA_VERSION,
    ok: true,
    width,
    height,
    camera: solvedCam,
    basis: {
      dCam: [roundNum(finalBasis.dCam[0], 6), roundNum(finalBasis.dCam[1], 6), roundNum(finalBasis.dCam[2], 6)],
      cameraPosition: [
        roundNum(finalBasis.cameraPosition[0], 4),
        roundNum(finalBasis.cameraPosition[1], 4),
        roundNum(finalBasis.cameraPosition[2], 4),
      ],
      forward: [roundNum(finalBasis.forward[0], 6), roundNum(finalBasis.forward[1], 6), roundNum(finalBasis.forward[2], 6)],
      right: [roundNum(finalBasis.right[0], 6), roundNum(finalBasis.right[1], 6), roundNum(finalBasis.right[2], 6)],
      up: [roundNum(finalBasis.up[0], 6), roundNum(finalBasis.up[1], 6), roundNum(finalBasis.up[2], 6)],
      fPx: roundNum(finalBasis.fPx, 4),
    },
    fovBoundsDeg: [minFovYDeg, maxFovYDeg],
    rmsPx: roundNum(rmsPx, 6),
    maxErrPx: roundNum(maxErrPx, 6),
    iterations: best.iters,
    converged: best.converged && rmsPx < 10,
    residuals,
  };
}

// =============================================================================
// 3. Circular Aperture (Ellipse) Tilt & 3D Open-Angle Orthogonal Decomposition
// =============================================================================

export interface SolveApertureAxisInput {
  /** 2D screen tilt angle alpha in degrees (from screen-up s_up toward screen-right s_right). */
  readonly tiltDeg?: number;
  /** Alternative to tiltDeg: alpha in radians. */
  readonly tiltRad?: number;
  /** Projected ellipse minor/major ratio b_px / a_px in [0, 1]. */
  readonly axisRatio?: number;
  /** Alternative to axisRatio: explicit minorPx and majorPx. */
  readonly minorPx?: number;
  readonly majorPx?: number;
  /** Opening exposure sign s in {-1, +1} (+1 = opening faces camera, -1 = faces away). */
  readonly openSign: -1 | 1;
  /** Explicit orthonormal camera/view basis at the aperture center. */
  readonly basis?: {
    readonly sRight: Vec3;
    readonly sUp: Vec3;
    readonly vCam: Vec3;
  };
  /** Alternative to explicit basis: derive (sRight, sUp, vCam) from a pinhole camera and optional aperture center. */
  readonly camera?: PinholeCameraParams;
  readonly apertureCenter?: Vec3;
  readonly imageHeight?: number;
}

export interface SolveApertureAxisReport {
  readonly schema: 'barocss-cad-aperture-axis';
  readonly version: typeof METROLOGY_SCHEMA_VERSION;
  readonly ok: true;
  readonly axis: readonly [number, number, number];
  readonly openAngleRad: number;
  readonly openAngleDeg: number;
  readonly tiltRad: number;
  readonly tiltDeg: number;
  readonly axisRatio: number;
  readonly openSign: -1 | 1;
  readonly basis: {
    readonly sRight: readonly [number, number, number];
    readonly sUp: readonly [number, number, number];
    readonly vCam: readonly [number, number, number];
  };
}

/**
 * Recovers the exact 3D unit axis vector of a circular aperture from its 2D ellipse tilt alpha
 * and axis ratio b/a (Handbook §2-2 ③):
 *   theta_open = asin(b/a)
 *   a_axis = cos(theta_open) * (sin(alpha) * s_right + cos(alpha) * s_up) + s * sin(theta_open) * v_cam
 */
export function solveApertureAxisFromEllipse(
  input: SolveApertureAxisInput,
): SolveApertureAxisReport {
  if (!input || typeof input !== 'object') {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'solveApertureAxisFromEllipse requires an input object.' });
  }
  if (input.openSign !== 1 && input.openSign !== -1) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'openSign must be -1 or +1.' });
  }

  let tiltRad: number;
  if (input.tiltRad !== undefined) {
    tiltRad = assertFiniteNumber(input.tiltRad, 'tiltRad');
  } else if (input.tiltDeg !== undefined) {
    tiltRad = assertFiniteNumber(input.tiltDeg, 'tiltDeg') * DEG2RAD;
  } else {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'Provide either `tiltDeg` or `tiltRad`.' });
  }

  let axisRatio: number;
  if (input.axisRatio !== undefined) {
    axisRatio = assertFiniteNumber(input.axisRatio, 'axisRatio');
  } else if (input.minorPx !== undefined && input.majorPx !== undefined) {
    const minor = assertFiniteNumber(input.minorPx, 'minorPx');
    const major = assertFiniteNumber(input.majorPx, 'majorPx');
    if (minor < 0 || major <= 0 || minor > major) {
      throw new CliRefusalError({
        code: 'INVALID_PARAMS',
        message: `Ellipse axes must satisfy 0 <= minorPx <= majorPx and majorPx > 0 (got ${minor}, ${major}).`,
      });
    }
    axisRatio = minor / major;
  } else {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'Provide either `axisRatio` or `{ minorPx, majorPx }`.' });
  }
  if (axisRatio < 0 || axisRatio > 1) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: `axisRatio (b/a) must be in [0, 1] (received ${axisRatio}).`,
    });
  }

  let sRight: [number, number, number];
  let sUp: [number, number, number];
  let vCam: [number, number, number];

  if (input.basis) {
    vCam = normalize3(assertFiniteVec3(input.basis.vCam, 'basis.vCam'), 'basis.vCam');
    const rawR = assertFiniteVec3(input.basis.sRight, 'basis.sRight');
    const rawU = assertFiniteVec3(input.basis.sUp, 'basis.sUp');
    // Gram-Schmidt orthogonalize sRight & sUp against vCam while checking non-degeneracy
    const rDotV = dot3(rawR, vCam);
    sRight = normalize3([rawR[0] - rDotV * vCam[0], rawR[1] - rDotV * vCam[1], rawR[2] - rDotV * vCam[2]], 'basis.sRight');
    const uDotV = dot3(rawU, vCam);
    const uDotR = dot3(rawU, sRight);
    sUp = normalize3([
      rawU[0] - uDotV * vCam[0] - uDotR * sRight[0],
      rawU[1] - uDotV * vCam[1] - uDotR * sRight[1],
      rawU[2] - uDotV * vCam[2] - uDotR * sRight[2],
    ], 'basis.sUp');
  } else if (input.camera) {
    const camBasis = buildPinholeCameraBasis(input.camera, input.imageHeight ?? 1000);
    if (input.apertureCenter) {
      const p0 = assertFiniteVec3(input.apertureCenter, 'apertureCenter');
      vCam = normalize3([
        camBasis.cameraPosition[0] - p0[0],
        camBasis.cameraPosition[1] - p0[1],
        camBasis.cameraPosition[2] - p0[2],
      ], 'vCam');
      // Build screen-aligned orthogonal basis perpendicular to local vCam
      const rProj = dot3(camBasis.right, vCam);
      sRight = normalize3([
        camBasis.right[0] - rProj * vCam[0],
        camBasis.right[1] - rProj * vCam[1],
        camBasis.right[2] - rProj * vCam[2],
      ], 'sRight');
      // Local forward is -vCam, so sUp = sRight x (-vCam) = vCam x sRight
      sUp = normalize3(cross3(vCam, sRight), 'sUp');
    } else {
      vCam = [camBasis.dCam[0], camBasis.dCam[1], camBasis.dCam[2]];
      sRight = [camBasis.right[0], camBasis.right[1], camBasis.right[2]];
      sUp = [camBasis.up[0], camBasis.up[1], camBasis.up[2]];
    }
  } else {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'Provide either explicit `basis: { sRight, sUp, vCam }` or `camera`.',
    });
  }

  const openAngleRad = Math.asin(Math.max(0, Math.min(1, axisRatio)));
  const cosOpen = Math.cos(openAngleRad);
  const sinOpen = Math.sin(openAngleRad);
  const sinAlpha = Math.sin(tiltRad);
  const cosAlpha = Math.cos(tiltRad);
  const s = input.openSign;

  const axis = normalize3([
    cosOpen * (sinAlpha * sRight[0] + cosAlpha * sUp[0]) + s * sinOpen * vCam[0],
    cosOpen * (sinAlpha * sRight[1] + cosAlpha * sUp[1]) + s * sinOpen * vCam[1],
    cosOpen * (sinAlpha * sRight[2] + cosAlpha * sUp[2]) + s * sinOpen * vCam[2],
  ], 'axis');

  return {
    schema: 'barocss-cad-aperture-axis',
    version: METROLOGY_SCHEMA_VERSION,
    ok: true,
    axis,
    openAngleRad,
    openAngleDeg: openAngleRad * RAD2DEG,
    tiltRad,
    tiltDeg: tiltRad * RAD2DEG,
    axisRatio,
    openSign: s,
    basis: { sRight, sUp, vCam },
  };
}

// =============================================================================
// 4. Tilted Cylinder Camera-Facing Surface Generator Scan
// =============================================================================

export interface SampleCylinderGeneratorInput {
  /** Base point E_0 on the cylinder axis (mm). */
  readonly origin: Vec3;
  /** Cylinder axis direction vector a (will be normalized). */
  readonly axis: Vec3;
  /** Cylinder outer radius R >= 0 (mm). */
  readonly radius: number;
  /** Explicit axial distances d along axis a (mm). Mutually exclusive with dMin/dMax/count. */
  readonly distances?: readonly number[];
  readonly dMin?: number;
  readonly dMax?: number;
  readonly count?: number;
  readonly camera: PinholeCameraParams;
  readonly width: number;
  readonly height: number;
}

export interface CylinderGeneratorSample {
  readonly d: number;
  readonly worldPoint: readonly [number, number, number];
  readonly pixel: readonly [number, number];
  readonly depth: number;
  readonly inBounds: boolean;
}

export interface SampleCylinderGeneratorReport {
  readonly schema: 'barocss-cad-cylinder-generator';
  readonly version: typeof METROLOGY_SCHEMA_VERSION;
  readonly ok: true;
  readonly origin: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly radius: number;
  readonly radialNormal: readonly [number, number, number];
  readonly samples: readonly CylinderGeneratorSample[];
}

/**
 * Samples the camera-facing outer surface generator of a tilted cylinder and projects each sample
 * to image pixels (Handbook §2-2 ④):
 *   n_rad = normalize(d_cam - (d_cam . a) * a)
 *   P_surf(d) = E_0 + d * a + R * n_rad
 */
export function sampleCylinderSurfaceGenerator(
  input: SampleCylinderGeneratorInput,
): SampleCylinderGeneratorReport {
  if (!input || typeof input !== 'object') {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'sampleCylinderSurfaceGenerator requires an input object.' });
  }
  const origin = assertFiniteVec3(input.origin, 'origin');
  const axis = normalize3(assertFiniteVec3(input.axis, 'axis'), 'axis');
  const radius = assertFiniteNumber(input.radius, 'radius');
  if (radius < 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'radius must be >= 0.' });
  }
  const width = assertFiniteNumber(input.width, 'width');
  const height = assertFiniteNumber(input.height, 'height');
  if (width <= 0 || height <= 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'Image width and height must be > 0.' });
  }

  let distances: number[];
  if (Array.isArray(input.distances) && input.distances.length > 0) {
    distances = input.distances.map((d, idx) => assertFiniteNumber(d, `distances[${idx}]`));
  } else if (input.dMin !== undefined && input.dMax !== undefined) {
    const dMin = assertFiniteNumber(input.dMin, 'dMin');
    const dMax = assertFiniteNumber(input.dMax, 'dMax');
    const count = input.count !== undefined ? Math.floor(assertFiniteNumber(input.count, 'count')) : 11;
    if (count < 2 || count > 2000) {
      throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'count must be an integer in [2, 2000].' });
    }
    distances = Array.from({ length: count }, (_, i) => dMin + ((dMax - dMin) * i) / (count - 1));
  } else {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'Provide either non-empty `distances` or `{ dMin, dMax, count? }`.',
    });
  }

  const basis = buildPinholeCameraBasis(input.camera, height);
  const dCam = basis.dCam;
  const projAlongAxis = dot3(dCam, axis);
  const radRaw: [number, number, number] = [
    dCam[0] - projAlongAxis * axis[0],
    dCam[1] - projAlongAxis * axis[1],
    dCam[2] - projAlongAxis * axis[2],
  ];
  const radNorm = norm3(radRaw);
  if (!Number.isFinite(radNorm) || radNorm < 1e-9) {
    throw new CliRefusalError({
      code: 'DEGENERATE_VIEW_AXIS',
      message: 'Camera viewing vector d_cam is parallel to cylinder axis a; camera-facing surface generator is undefined.',
    });
  }
  const radialNormal: [number, number, number] = [
    radRaw[0] / radNorm,
    radRaw[1] / radNorm,
    radRaw[2] / radNorm,
  ];

  const samples: CylinderGeneratorSample[] = distances.map((d) => {
    const wp: [number, number, number] = [
      origin[0] + d * axis[0] + radius * radialNormal[0],
      origin[1] + d * axis[1] + radius * radialNormal[1],
      origin[2] + d * axis[2] + radius * radialNormal[2],
    ];
    const proj = projectPinholePoint(input.camera, width, height, wp, undefined, basis);
    const inBounds = proj.depth > 0 && proj.u >= 0 && proj.u <= width && proj.v >= 0 && proj.v <= height;
    return {
      d: roundNum(d, 6),
      worldPoint: [roundNum(wp[0], 6), roundNum(wp[1], 6), roundNum(wp[2], 6)],
      pixel: [roundNum(proj.u, 4), roundNum(proj.v, 4)],
      depth: roundNum(proj.depth, 4),
      inBounds,
    };
  });

  return {
    schema: 'barocss-cad-cylinder-generator',
    version: METROLOGY_SCHEMA_VERSION,
    ok: true,
    origin,
    axis,
    radius,
    radialNormal: [roundNum(radialNormal[0], 6), roundNum(radialNormal[1], 6), roundNum(radialNormal[2], 6)],
    samples,
  };
}
