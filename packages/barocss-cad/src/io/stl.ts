// Binary STL (little-endian): an 80-byte header, the triangle count, then per triangle its unit normal
// (from the winding; zero area gives a zero normal), three corners and a zero attribute word.

import { BarocssError } from '../core/barocss-error.js';
import { binary64Dyadic } from '../core/dyadic.js';

type StlRefusal = 'STL_FLOAT32_COLLAPSE' | 'STL_FLOAT32_RANGE';
const refusedStl = (code: StlRefusal, detail: string) => new BarocssError(code, detail, 'export');

function cross(p: ArrayLike<number>): [number, number, number] {
  const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2];
  const vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/** For finite binary32 coordinates the difference products neither overflow nor underflow binary64. */
function hasClearEncodedArea(p: Float32Array): boolean {
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3, k = (i + 2) % 3;
    const left = (p[3 + j] - p[j]) * (p[6 + k] - p[k]);
    const right = (p[3 + k] - p[k]) * (p[6 + j] - p[j]);
    // Conservative bound for two differences per product, the products and their subtraction.
    if (Math.abs(left - right) > 16 * Number.EPSILON * (Math.abs(left) + Math.abs(right))) return true;
  }
  return false;
}

function collinear(p: ArrayLike<number>): boolean {
  const terms = Array.from(p, binary64Dyadic);
  const exponent = Math.max(...terms.map(value => value.k));
  const q = terms.map(value => value.m << BigInt(exponent - value.k));
  const ux = q[3] - q[0], uy = q[4] - q[1], uz = q[5] - q[2];
  const vx = q[6] - q[0], vy = q[7] - q[1], vz = q[8] - q[2];
  return uy * vz === uz * vy && uz * vx === ux * vz && ux * vy === uy * vx;
}

/** Binary STL of triangles `indices` (three per triangle) into `positions` (x, y, z per vertex, mm). */
export function encodeBinaryStl(positions: ArrayLike<number>, indices: ArrayLike<number>, header = '', options: { readonly normalsFromEncodedVertices?: boolean } = {}): Uint8Array {
  if (!positions || typeof positions === 'string' || typeof positions.length !== 'number') {
    throw new BarocssError('STL_INVALID_OPTION', 'STL positions must be a numeric array-like buffer.', 'export');
  }
  if (!indices || typeof indices === 'string' || typeof indices.length !== 'number') {
    throw new BarocssError('STL_INVALID_OPTION', 'STL indices must be a numeric array-like buffer.', 'export');
  }
  const n = Math.floor(indices.length / 3), out = new Uint8Array(84 + 50 * n), view = new DataView(out.buffer), p = positions;
  const original = new Float64Array(9), encoded = new Float32Array(9);
  // (Header characters as 7-bit ASCII, at most 80.)
  for (let i = 0; i < Math.min(80, header.length); i++) out[i] = header.charCodeAt(i) & 0x7f;
  view.setUint32(80, n, true);
  for (let t = 0; t < n; t++) {
    let rounded = false;
    for (let v = 0; v < 3; v++) {
      const start = indices[t * 3 + v] * 3;
      for (let k = 0; k < 3; k++) {
        const i = v * 3 + k;
        const value = p[start + k];
        original[i] = value;
        encoded[i] = value;
        if (!Number.isFinite(encoded[i])) throw refusedStl('STL_FLOAT32_RANGE', `STL triangle ${t + 1} has a coordinate that cannot be written as a finite Float32.`);
        rounded ||= original[i] !== encoded[i];
      }
    }
    if (rounded && !hasClearEncodedArea(encoded) && collinear(encoded) && !collinear(original)) {
      throw refusedStl('STL_FLOAT32_COLLAPSE', `STL triangle ${t + 1} collapses when its vertices are written as Float32.`);
    }
    let [nx, ny, nz] = cross(options.normalsFromEncodedVertices ? encoded : original);
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    let o = 84 + 50 * t;
    for (const x of [nx, ny, nz]) { view.setFloat32(o, x === 0 ? 0 : x, true); o += 4; }
    for (const x of encoded) { view.setFloat32(o, x === 0 ? 0 : x, true); o += 4; }
  }
  return out;
}

export interface AsciiStlFaceGroup {
  readonly name: string;
  readonly indices: ArrayLike<number>;
}

export interface AsciiStlOptions {
  readonly unitScale?: number;
  /** Optional 12-number row-major affine matrix `[r00,r01,r02, r10,r11,r12, r20,r21,r22, tx,ty,tz]` applied in mm before unit scaling. */
  readonly transform?: readonly number[];
}

/** Sanitize a B-rep face or solid name for OpenFOAM / ASCII STL (`solid <name>`). */
export function sanitizeStlSolidName(name: string, fallback = 'patch'): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

function uniqueSolidNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((raw, idx) => {
    const base = sanitizeStlSolidName(raw, `face_${idx + 1}`);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });
}

function fmtAsciiNumber(value: number): string {
  if (!Number.isFinite(value)) throw refusedStl('STL_FLOAT32_RANGE', 'ASCII STL coordinate must be finite.');
  if (value === 0) return '0';
  const rounded = +value.toPrecision(12);
  return rounded === 0 ? '0' : String(rounded);
}

/** Transform vertices in mm by `[r00..r22, tx,ty,tz]` and scale by `unitScale`. */
export function transformStlPositions(positions: ArrayLike<number>, transform?: readonly number[], unitScale = 1): Float64Array {
  if (!Number.isFinite(unitScale) || unitScale <= 0) throw new BarocssError('STL_INVALID_OPTION', 'STL unitScale must be finite and positive.', 'export');
  if (transform && (transform.length !== 12 || !transform.every(Number.isFinite))) {
    throw new BarocssError('STL_INVALID_OPTION', 'STL transform must contain 12 finite numbers.', 'export');
  }
  const out = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (transform) {
      out[i] = (transform[0] * x + transform[1] * y + transform[2] * z + transform[9]) * unitScale;
      out[i + 1] = (transform[3] * x + transform[4] * y + transform[5] * z + transform[10]) * unitScale;
      out[i + 2] = (transform[6] * x + transform[7] * y + transform[8] * z + transform[11]) * unitScale;
    } else {
      out[i] = x * unitScale;
      out[i + 1] = y * unitScale;
      out[i + 2] = z * unitScale;
    }
  }
  return out;
}

/**
 * ASCII STL containing one `solid <faceName>` ... `endsolid <faceName>` block per face group
 * for CFD meshers (OpenFOAM / snappyHexMesh).
 */
export function encodeNamedFaceAsciiStl(
  positions: ArrayLike<number>,
  groups: readonly AsciiStlFaceGroup[],
  options: AsciiStlOptions = {},
): Uint8Array {
  if (!positions || typeof positions === 'string' || typeof positions.length !== 'number') {
    throw new BarocssError('STL_INVALID_OPTION', 'STL positions must be a numeric array-like buffer.', 'export');
  }
  for (const g of groups) {
    if (!g.indices || typeof g.indices === 'string' || typeof g.indices.length !== 'number') {
      throw new BarocssError('STL_INVALID_OPTION', 'STL group indices must be a numeric array-like buffer.', 'export');
    }
  }
  const unitScale = options.unitScale ?? 1;
  const pts = options.transform || unitScale !== 1
    ? transformStlPositions(positions, options.transform, unitScale)
    : positions;
  const names = uniqueSolidNames(groups.map(g => g.name));
  const chunks: string[] = [];
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const triCount = Math.floor(groups[gIdx].indices.length / 3);
    if (triCount === 0) continue;
    const solidName = names[gIdx];
    const indices = groups[gIdx].indices;
    chunks.push(`solid ${solidName}\n`);
    for (let t = 0; t < triCount; t++) {
      const i0 = indices[3 * t] * 3, i1 = indices[3 * t + 1] * 3, i2 = indices[3 * t + 2] * 3;
      const x0 = pts[i0], y0 = pts[i0 + 1], z0 = pts[i0 + 2];
      const x1 = pts[i1], y1 = pts[i1 + 1], z1 = pts[i1 + 2];
      const x2 = pts[i2], y2 = pts[i2 + 1], z2 = pts[i2 + 2];
      const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (l > 0) { nx /= l; ny /= l; nz /= l; } else { nx = 0; ny = 0; nz = 0; }
      chunks.push(
        `  facet normal ${fmtAsciiNumber(nx)} ${fmtAsciiNumber(ny)} ${fmtAsciiNumber(nz)}\n` +
        `    outer loop\n` +
        `      vertex ${fmtAsciiNumber(x0)} ${fmtAsciiNumber(y0)} ${fmtAsciiNumber(z0)}\n` +
        `      vertex ${fmtAsciiNumber(x1)} ${fmtAsciiNumber(y1)} ${fmtAsciiNumber(z1)}\n` +
        `      vertex ${fmtAsciiNumber(x2)} ${fmtAsciiNumber(y2)} ${fmtAsciiNumber(z2)}\n` +
        `    endloop\n` +
        `  endfacet\n`,
      );
    }
    chunks.push(`endsolid ${solidName}\n`);
  }
  if (chunks.length === 0) chunks.push('solid empty\nendsolid empty\n');
  return new TextEncoder().encode(chunks.join(''));
}

/** Single-solid ASCII STL encoder. */
export function encodeAsciiStl(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  solidName = 'solid',
  options: AsciiStlOptions = {},
): Uint8Array {
  return encodeNamedFaceAsciiStl(positions, [{ name: solidName, indices }], options);
}
