// Wave 13 Item 3 (#2327): 3D Implicit CSG & Smooth-Blend SDF Field Engine.
//
// Benchmarks nTopology / OpenVDB / Inigo Quilez exact signed-distance field modeling:
// composable analytic primitives, C1-smooth polynomial CSG blends, hollow shelling,
// metric-preserving transforms, polar arrays, finite-difference normals, and watertight
// Marching-Tetrahedra mesh extraction via `./voxel-field.js`.

import { marchingTetrahedra } from '@barocss/cad/mesh';
import type { VoxelField } from '@barocss/cad';
import {
  assertAllFiniteFields,
  assertFinite,
  assertIntegerRange,
  assertPositive,
} from '../internal/validation.js';

const MAX_SDF_GRID_AXIS = 512;
const MAX_SDF_GRID_CELLS = 2_000_000;
const MAX_SDF_PAD_CELLS = 64;

export type SdfVec3 = readonly [number, number, number];

/**
 * 3D Signed Distance Function (standard convention):
 *   d < 0 strictly inside solid,
 *   d = 0 on boundary surface,
 *   d > 0 strictly outside solid.
 */
export type Sdf3D = (x: number, y: number, z: number) => number;

export interface SdfBounds3D {
  readonly min: SdfVec3;
  readonly max: SdfVec3;
}

export interface ImplicitSdfMeshOptions {
  readonly bounds: SdfBounds3D;
  /** Voxel edge length h in mm (must be > 0). */
  readonly cellSize: number;
  /** Extra padding in voxel cells around bounds (default: 2) so closed solids stay watertight. */
  readonly padCells?: number;
  /** Iso-level shift in mm (default: 0). Positive iso-level inflates the surface outward. */
  readonly isoLevel?: number;
  /** Finite-difference step for smooth SDF vertex normals (default: cellSize * 0.1). */
  readonly normalEpsilon?: number;
}

export interface ImplicitSdfMeshResult {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly normals: Float64Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly signedVolume: number;
  readonly surfaceArea: number;
  readonly isWatertight: boolean;
  readonly gridDimensions: readonly [number, number, number];
}

// ---------------------------------------------------------------------------
// Exact 3D SDF Primitives
// ---------------------------------------------------------------------------

/** Exact SDF of a sphere of given radius centered at `center` (default origin). */
export function sdfSphere(radius: number, center: SdfVec3 = [0, 0, 0]): Sdf3D {
  if (!(radius > 0)) throw new Error('sdfSphere requires positive radius.');
  const [cx, cy, cz] = center;
  return (x, y, z) => {
    const dx = x - cx;
    const dy = y - cy;
    const dz = z - cz;
    return Math.hypot(dx, dy, dz) - radius;
  };
}

/** Exact SDF of an axis-aligned box given half-extents `[hx, hy, hz]` and optional center. */
export function sdfBox(halfExtents: SdfVec3, center: SdfVec3 = [0, 0, 0]): Sdf3D {
  const [hx, hy, hz] = halfExtents;
  if (!(hx > 0) || !(hy > 0) || !(hz > 0)) {
    throw new Error('sdfBox requires strictly positive halfExtents.');
  }
  const [cx, cy, cz] = center;
  return (x, y, z) => {
    const qx = Math.abs(x - cx) - hx;
    const qy = Math.abs(y - cy) - hy;
    const qz = Math.abs(z - cz) - hz;
    const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
    const inside = Math.min(Math.max(qx, Math.max(qy, qz)), 0);
    return outside + inside;
  };
}

/** Exact SDF of a rounded box with outer half-extents `halfExtents` and edge/corner fillet `cornerRadius`. */
export function sdfRoundedBox(
  halfExtents: SdfVec3,
  cornerRadius: number,
  center: SdfVec3 = [0, 0, 0],
): Sdf3D {
  const [hx, hy, hz] = halfExtents;
  const r = Math.max(0, cornerRadius);
  if (r >= Math.min(hx, hy, hz)) {
    throw new Error('sdfRoundedBox cornerRadius must be smaller than every half-extent.');
  }
  const core = sdfBox([hx - r, hy - r, hz - r], center);
  return (x, y, z) => core(x, y, z) - r;
}

/** Exact SDF of a finite Z-aligned capped cylinder of given radius and total height, centered at `center`. */
export function sdfCylinder(radius: number, height: number, center: SdfVec3 = [0, 0, 0]): Sdf3D {
  if (!(radius > 0) || !(height > 0)) {
    throw new Error('sdfCylinder requires positive radius and height.');
  }
  const [cx, cy, cz] = center;
  const halfH = 0.5 * height;
  return (x, y, z) => {
    const dr = Math.hypot(x - cx, y - cy) - radius;
    const dz = Math.abs(z - cz) - halfH;
    const outside = Math.hypot(Math.max(dr, 0), Math.max(dz, 0));
    const inside = Math.min(Math.max(dr, dz), 0);
    return outside + inside;
  };
}

/** Exact SDF of a 3D capsule connecting `p0` and `p1` with radius `radius`. */
export function sdfCapsule(p0: SdfVec3, p1: SdfVec3, radius: number): Sdf3D {
  if (!(radius > 0)) throw new Error('sdfCapsule requires positive radius.');
  const [ax, ay, az] = p0;
  const bax = p1[0] - ax;
  const bay = p1[1] - ay;
  const baz = p1[2] - az;
  const baDot = bax * bax + bay * bay + baz * baz;
  return (x, y, z) => {
    const pax = x - ax;
    const pay = y - ay;
    const paz = z - az;
    const h = baDot > 1e-18
      ? Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / baDot))
      : 0;
    return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h) - radius;
  };
}

/** Exact SDF of a torus lying in the XY plane around the Z axis. */
export function sdfTorus(
  majorRadius: number,
  minorRadius: number,
  center: SdfVec3 = [0, 0, 0],
): Sdf3D {
  if (!(majorRadius > 0) || !(minorRadius > 0)) {
    throw new Error('sdfTorus requires positive majorRadius and minorRadius.');
  }
  const [cx, cy, cz] = center;
  return (x, y, z) => {
    const qx = Math.hypot(x - cx, y - cy) - majorRadius;
    const qy = z - cz;
    return Math.hypot(qx, qy) - minorRadius;
  };
}

/**
 * Exact SDF of a capped frustum / cone aligned along +Z, centered at `center` (base at `cz - h/2`,
 * apex/top at `cz + h/2`). Pass `topRadius = 0` for a sharp cone.
 */
export function sdfCone(
  baseRadius: number,
  height: number,
  topRadius = 0,
  center: SdfVec3 = [0, 0, 0],
): Sdf3D {
  if (!(baseRadius > 0) || !(height > 0) || topRadius < 0) {
    throw new Error('sdfCone requires positive baseRadius, positive height, and topRadius >= 0.');
  }
  const [cx, cy, cz] = center;
  const h = 0.5 * height;
  const r1 = baseRadius;
  const r2 = topRadius;
  const k2x = r2 - r1;
  const k2y = 2 * h;
  const k2Dot = k2x * k2x + k2y * k2y;

  return (x, y, z) => {
    const qx = Math.hypot(x - cx, y - cy);
    const qy = z - cz;
    const caX = qx - Math.min(qx, qy < 0 ? r1 : r2);
    const caY = Math.abs(qy) - h;
    const t = Math.max(0, Math.min(1, ((r2 - qx) * k2x + (h - qy) * k2y) / k2Dot));
    const cbX = qx - r2 + k2x * t;
    const cbY = qy - h + k2y * t;
    const sign = cbX < 0 && caY < 0 ? -1 : 1;
    return sign * Math.sqrt(Math.min(caX * caX + caY * caY, cbX * cbX + cbY * cbY));
  };
}

// ---------------------------------------------------------------------------
// Exact & C1 Smooth-Blend CSG Combinators
// ---------------------------------------------------------------------------

/** Exact boolean union: min(d1, d2, ...). */
export function sdfUnion(...sdfs: readonly Sdf3D[]): Sdf3D {
  if (sdfs.length === 0) throw new Error('sdfUnion requires at least one SDF.');
  return (x, y, z) => {
    let d = sdfs[0](x, y, z);
    for (let i = 1; i < sdfs.length; i++) {
      const v = sdfs[i](x, y, z);
      if (v < d) d = v;
    }
    return d;
  };
}

/** Exact boolean intersection: max(d1, d2, ...). */
export function sdfIntersect(...sdfs: readonly Sdf3D[]): Sdf3D {
  if (sdfs.length === 0) throw new Error('sdfIntersect requires at least one SDF.');
  return (x, y, z) => {
    let d = sdfs[0](x, y, z);
    for (let i = 1; i < sdfs.length; i++) {
      const v = sdfs[i](x, y, z);
      if (v > d) d = v;
    }
    return d;
  };
}

/** Exact boolean subtraction `base \ tool`: max(base, -tool). */
export function sdfSubtract(base: Sdf3D, tool: Sdf3D): Sdf3D {
  return (x, y, z) => Math.max(base(x, y, z), -tool(x, y, z));
}

function smoothMinQuad(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * C1-smooth polynomial union (fillet blend) between two SDFs with blend radius `blendRadius` (mm).
 * Reduces strictly to sharp union when `blendRadius === 0`.
 */
export function sdfSmoothUnion(a: Sdf3D, b: Sdf3D, blendRadius: number): Sdf3D {
  if (blendRadius < 0) throw new Error('sdfSmoothUnion requires blendRadius >= 0.');
  return (x, y, z) => smoothMinQuad(a(x, y, z), b(x, y, z), blendRadius);
}

/** C1-smooth boolean subtraction `base \ tool` with filleted cut edge radius `blendRadius`. */
export function sdfSmoothSubtract(base: Sdf3D, tool: Sdf3D, blendRadius: number): Sdf3D {
  if (blendRadius < 0) throw new Error('sdfSmoothSubtract requires blendRadius >= 0.');
  return (x, y, z) => -smoothMinQuad(-base(x, y, z), tool(x, y, z), blendRadius);
}

/** C1-smooth boolean intersection with chamfer/fillet blend radius `blendRadius`. */
export function sdfSmoothIntersect(a: Sdf3D, b: Sdf3D, blendRadius: number): Sdf3D {
  if (blendRadius < 0) throw new Error('sdfSmoothIntersect requires blendRadius >= 0.');
  return (x, y, z) => -smoothMinQuad(-a(x, y, z), -b(x, y, z), blendRadius);
}

/**
 * Offsets an SDF surface by `delta` mm (positive `delta` dilates/rounds outward; negative erodes).
 */
export function sdfOffset(sdf: Sdf3D, delta: number): Sdf3D {
  return (x, y, z) => sdf(x, y, z) - delta;
}

/**
 * Converts a solid SDF into a hollow thin-walled shell of uniform wall thickness `wallThickness`
 * centered on the original zero-isosurface (`|d| - wallThickness / 2`).
 */
export function sdfShell(sdf: Sdf3D, wallThickness: number): Sdf3D {
  if (!(wallThickness > 0)) throw new Error('sdfShell requires positive wallThickness.');
  const halfT = 0.5 * wallThickness;
  return (x, y, z) => Math.abs(sdf(x, y, z)) - halfT;
}

// ---------------------------------------------------------------------------
// Metric-Preserving Domain Transforms & Arrays
// ---------------------------------------------------------------------------

/** Translates an SDF by `offset = [dx, dy, dz]`. */
export function sdfTranslate(sdf: Sdf3D, offset: SdfVec3): Sdf3D {
  const [dx, dy, dz] = offset;
  return (x, y, z) => sdf(x - dx, y - dy, z - dz);
}

/** Rotates an SDF around the Z axis by `angleRad` (right-hand rule). */
export function sdfRotateZ(sdf: Sdf3D, angleRad: number): Sdf3D {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return (x, y, z) => sdf(c * x + s * y, -s * x + c * y, z);
}

/** Rotates an SDF around the Y axis by `angleRad` (right-hand rule). */
export function sdfRotateY(sdf: Sdf3D, angleRad: number): Sdf3D {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return (x, y, z) => sdf(c * x - s * z, y, s * x + c * z);
}

/** Rotates an SDF around the X axis by `angleRad` (right-hand rule). */
export function sdfRotateX(sdf: Sdf3D, angleRad: number): Sdf3D {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return (x, y, z) => sdf(x, c * y + s * z, -s * y + c * z);
}

/** Uniformly scales an SDF by positive factor `scale` while preserving exact Euclidean distances. */
export function sdfScale(sdf: Sdf3D, scale: number): Sdf3D {
  if (!(scale > 0)) throw new Error('sdfScale requires positive scale factor.');
  const inv = 1 / scale;
  return (x, y, z) => sdf(x * inv, y * inv, z * inv) * scale;
}

/** Mirrors an SDF across the plane `x = 0`, `y = 0`, or `z = 0`. */
export function sdfMirror(sdf: Sdf3D, axis: 'x' | 'y' | 'z'): Sdf3D {
  if (axis === 'x') return (x, y, z) => sdf(Math.abs(x), y, z);
  if (axis === 'y') return (x, y, z) => sdf(x, Math.abs(y), z);
  return (x, y, z) => sdf(x, y, Math.abs(z));
}

/**
 * Repeats an SDF radially `count` times around the Z axis via exact cyclic union:
 *   min_{k = 0 .. n-1} sdf(R_{-2*pi*k/n}(x, y), z)
 * Preserves exact signed distance for arbitrary asymmetric, off-+X, or sector-straddling features.
 */
export function sdfRadialArray(sdf: Sdf3D, count: number): Sdf3D {
  if (!Number.isFinite(count) || Math.floor(count) < 1) {
    throw new RangeError('sdfRadialArray requires finite count >= 1.');
  }
  const n = Math.floor(count);
  if (n === 1) return sdf;
  const cosTable = new Float64Array(n);
  const sinTable = new Float64Array(n);
  const step = (2 * Math.PI) / n;
  for (let k = 0; k < n; k++) {
    const theta = k * step;
    cosTable[k] = Math.cos(theta);
    sinTable[k] = Math.sin(theta);
  }
  return (x, y, z) => {
    let minDist = sdf(x, y, z);
    for (let k = 1; k < n; k++) {
      const c = cosTable[k];
      const s = sinTable[k];
      // Rotate query point by -theta_k around Z (inverse of rotating solid by +theta_k)
      const d = sdf(c * x + s * y, -s * x + c * y, z);
      if (d < minDist) minDist = d;
    }
    return minDist;
  };
}

// ---------------------------------------------------------------------------
// Analytical Gradient Normals & Watertight Mesh Extraction
// ---------------------------------------------------------------------------

/** Evaluates the outward unit surface normal via tetrahedral finite differences. */
export function evaluateSdfNormal(sdf: Sdf3D, point: SdfVec3, eps = 1e-4): [number, number, number] {
  const [x, y, z] = point;
  const d1 = sdf(x + eps, y - eps, z - eps);
  const d2 = sdf(x - eps, y - eps, z + eps);
  const d3 = sdf(x - eps, y + eps, z - eps);
  const d4 = sdf(x + eps, y + eps, z + eps);
  const nx = d1 - d2 - d3 + d4;
  const ny = -d1 - d2 + d3 + d4;
  const nz = -d1 + d2 - d3 + d4;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-18) return [0, 0, 1];
  return [nx / len, ny / len, nz / len];
}

/**
 * Samples an SDF onto a `VoxelField` compatible with `marchingTetrahedra`
 * (note: `marchingTetrahedra` treats `phi > 0` as inside, so `phi = -(sdf - isoLevel)`).
 */
export function sampleImplicitSdfGrid(
  sdf: Sdf3D,
  bounds: SdfBounds3D,
  cellSize: number,
  padCells = 2,
  isoLevel = 0,
): VoxelField {
  assertAllFiniteFields(bounds, 'sampleImplicitSdfGrid.bounds');
  assertPositive(cellSize, 'cellSize');
  assertIntegerRange(padCells, 'padCells', 1, MAX_SDF_PAD_CELLS);
  assertFinite(isoLevel, 'isoLevel');
  const pad = padCells;
  const ox = bounds.min[0] - pad * cellSize;
  const oy = bounds.min[1] - pad * cellSize;
  const oz = bounds.min[2] - pad * cellSize;
  const spanX = bounds.max[0] - bounds.min[0];
  const spanY = bounds.max[1] - bounds.min[1];
  const spanZ = bounds.max[2] - bounds.min[2];
  if (spanX < 0 || spanY < 0 || spanZ < 0) {
    throw new RangeError('sampleImplicitSdfGrid requires bounds.max >= bounds.min on every axis.');
  }
  const nx = Math.max(4, Math.ceil(spanX / cellSize) + 2 * pad + 1);
  const ny = Math.max(4, Math.ceil(spanY / cellSize) + 2 * pad + 1);
  const nz = Math.max(4, Math.ceil(spanZ / cellSize) + 2 * pad + 1);
  if (nx > MAX_SDF_GRID_AXIS || ny > MAX_SDF_GRID_AXIS || nz > MAX_SDF_GRID_AXIS || nx * ny * nz > MAX_SDF_GRID_CELLS) {
    throw new RangeError(
      `sampleImplicitSdfGrid resolution (${nx}x${ny}x${nz}) exceeds safe limit (max axis ${MAX_SDF_GRID_AXIS}, max cells ${MAX_SDF_GRID_CELLS})`,
    );
  }

  const minVal = 1e-5 * cellSize;
  const phi = new Float64Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    const z = oz + k * cellSize;
    for (let j = 0; j < ny; j++) {
      const y = oy + j * cellSize;
      const rowBase = (k * ny + j) * nx;
      for (let i = 0; i < nx; i++) {
        const x = ox + i * cellSize;
        // Negate SDF so marchingTetrahedra's phi > 0 matches SDF d < isoLevel (inside).
        // Symbolic perturbation keeps interpolated triangles safely above marchingTetrahedra's 1e-24 area² cutoff.
        const val = isoLevel - sdf(x, y, z);
        phi[rowBase + i] = Math.abs(val) < minVal ? -minVal : val;
      }
    }
  }
  return { o: [ox, oy, oz], h: cellSize, n: [nx, ny, nz], phi };
}

/**
 * Extracts a closed, watertight triangle mesh from any 3D implicit SDF using Marching Tetrahedra,
 * with smooth analytical SDF gradient vertex normals, signed volume, surface area, and manifold check.
 */
export function extractImplicitSdfMesh(
  sdf: Sdf3D,
  options: ImplicitSdfMeshOptions,
): ImplicitSdfMeshResult {
  const h = options.cellSize;
  const pad = options.padCells ?? 2;
  const iso = options.isoLevel ?? 0;
  const normalEps = options.normalEpsilon ?? Math.max(1e-5, h * 0.1);

  const grid = sampleImplicitSdfGrid(sdf, options.bounds, h, pad, iso);
  const raw = marchingTetrahedra(grid);

  const vertexCount = raw.positions.length / 3;
  const triangleCount = raw.indices.length / 3;
  const positions = Float64Array.from(raw.positions);
  const indices = Uint32Array.from(raw.indices);
  const normals = new Float64Array(positions.length);

  for (let v = 0; v < vertexCount; v++) {
    const b = v * 3;
    const [nx, ny, nz] = evaluateSdfNormal(sdf, [positions[b], positions[b + 1], positions[b + 2]], normalEps);
    normals[b] = nx;
    normals[b + 1] = ny;
    normals[b + 2] = nz;
  }

  let signedVol6 = 0;
  let surfaceArea = 0;
  const directedEdges = new Map<string, number>();

  for (let t = 0; t < triangleCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];

    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
    const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
    const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];

    // Signed tetrahedron volume 6*V = a . (b x c)
    const bxcX = by * cz - bz * cy;
    const bxcY = bz * cx - bx * cz;
    const bxcZ = bx * cy - by * cx;
    signedVol6 += ax * bxcX + ay * bxcY + az * bxcZ;

    // Triangle area = 0.5 * |(b - a) x (c - a)|
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    surfaceArea += 0.5 * Math.hypot(
      uy * vz - uz * vy,
      uz * vx - ux * vz,
      ux * vy - uy * vx,
    );

    const e0 = `${i0}:${i1}`;
    const e1 = `${i1}:${i2}`;
    const e2 = `${i2}:${i0}`;
    directedEdges.set(e0, (directedEdges.get(e0) ?? 0) + 1);
    directedEdges.set(e1, (directedEdges.get(e1) ?? 0) + 1);
    directedEdges.set(e2, (directedEdges.get(e2) ?? 0) + 1);
  }

  let isWatertight = triangleCount > 0;
  if (isWatertight) {
    for (const [key, count] of directedEdges) {
      if (count !== 1) {
        isWatertight = false;
        break;
      }
      const sep = key.indexOf(':');
      const twin = `${key.slice(sep + 1)}:${key.slice(0, sep)}`;
      if (directedEdges.get(twin) !== 1) {
        isWatertight = false;
        break;
      }
    }
  }

  return {
    positions,
    indices,
    normals,
    vertexCount,
    triangleCount,
    signedVolume: signedVol6 / 6,
    surfaceArea,
    isWatertight,
    gridDimensions: grid.n,
  };
}
