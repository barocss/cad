import { isFacetFace, type Brep, type BrepFace } from '../brep/brep-core.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { meshBrepError, readObj, readStl } from './mesh-brep.js';
import { clamp } from '../core/vec3.js';

export interface ExtractMeshTrianglesOptions {
  readonly tessellateAnalytic?: boolean;
  readonly arcToleranceMM?: number;
}

function analyticTessellationSegments(brep: Brep, arcToleranceMM?: number): number {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const expand = (p: readonly [number, number, number]) => {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
  };
  for (const v of brep.vertices) expand(v.point);
  for (const e of brep.edges) for (const cp of e.curve.controlPoints) expand(cp);
  if (!Number.isFinite(minX)) return 32;
  const diag = Math.max(1e-3, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  const tol = arcToleranceMM !== undefined && Number.isFinite(arcToleranceMM) && arcToleranceMM > 0
    ? arcToleranceMM
    : Math.max(5e-3, 1e-3 * diag);
  const needed = Math.ceil(Math.PI * Math.sqrt((0.5 * diag) / (8 * tol)));
  return clamp(Number.isFinite(needed) ? needed : 64, 16, 64);
}

function isArrayLikeNumbers(value: unknown): value is ArrayLike<number> {
  if (Array.isArray(value)) return value.length === 0 || typeof value[0] === 'number';
  return ArrayBuffer.isView(value)
    && !(value instanceof DataView)
    && !(value instanceof BigInt64Array)
    && !(value instanceof BigUint64Array);
}

function isBrepFaceLike(face: unknown): face is BrepFace {
  if (!face || typeof face !== 'object') return false;
  const surface = (face as { surface?: unknown }).surface;
  return typeof surface === 'object'
    && surface !== null
    && typeof (surface as { kind?: unknown }).kind === 'string';
}

function unwrapNativeBrep(input: object): Brep | null {
  if ('kind' in input && (input as { kind?: unknown }).kind === 'brep' && 'brep' in input) {
    const inner = (input as { brep?: unknown }).brep;
    if (inner && typeof inner === 'object' && Array.isArray((inner as { faces?: unknown }).faces)) {
      return inner as Brep;
    }
  }
  if ('faces' in input && Array.isArray((input as { faces?: unknown }).faces)) {
    const faces = (input as { faces: unknown[] }).faces;
    if ((input as { format?: unknown }).format === 'barocss-brep' && !('positions' in input)) {
      return input as Brep;
    }
    if (faces.length > 0 && faces.every(isBrepFaceLike)) {
      return input as Brep;
    }
  }
  return null;
}

function extractFacetBrepPositions(brep: Brep, caller: string): Float64Array {
  const pos: number[] = [];
  for (const f of brep.faces) {
    if (f.surface.kind === 'facets') {
      const P = f.surface.positions, I = f.surface.indices, flip = f.sense === 'reversed';
      for (let k = 0; k < I.length; k += 3) {
        const a = 3 * I[k], b = 3 * (flip ? I[k + 2] : I[k + 1]), c = 3 * (flip ? I[k + 1] : I[k + 2]);
        pos.push(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2]);
      }
    }
  }
  if (!pos.length) throw meshBrepError(`${caller}: input B-rep contains no facet triangles`);
  return Float64Array.from(pos);
}

function extractIndicesFromMeshFaces(faces: readonly unknown[]): Uint32Array {
  const idx: number[] = [];
  for (const f of faces) {
    if (isArrayLikeNumbers(f)) {
      if (f.length >= 3) {
        for (let k = 1; k + 1 < f.length; k++) idx.push(f[0], f[k], f[k + 1]);
      }
      continue;
    }
    if (f && typeof f === 'object') {
      if ('indices' in f && isArrayLikeNumbers((f as { indices?: unknown }).indices)) {
        const fi = (f as { indices: ArrayLike<number> }).indices;
        if (fi.length >= 3 && fi.length % 3 === 0) {
          for (let k = 0; k < fi.length; k++) idx.push(fi[k]);
        } else if (fi.length > 3) {
          for (let k = 1; k + 1 < fi.length; k++) idx.push(fi[0], fi[k], fi[k + 1]);
        }
        continue;
      }
      if ('a' in f && 'b' in f && 'c' in f) {
        const a = (f as { a?: unknown }).a;
        const b = (f as { b?: unknown }).b;
        const c = (f as { c?: unknown }).c;
        if (typeof a === 'number' && typeof b === 'number' && typeof c === 'number') {
          idx.push(a, b, c);
        }
      }
    }
  }
  return Uint32Array.from(idx);
}

/**
 * Discriminate raw STL/OBJ data, native B-reps (faceted or analytic), and display/triangle mesh
 * objects (which may carry `faces` as metadata objects or index tuples) and extract triangle buffers.
 */
export function extractMeshTriangles(
  input: unknown,
  caller: string,
  options: ExtractMeshTrianglesOptions = {},
): { positions: Float64Array; indices: Uint32Array | null } {
  if (input instanceof Uint8Array) return { positions: readStl(input), indices: null };
  if (typeof input === 'string') {
    const trimmed = input.trimStart();
    if (/^(#|v\s|vt\s|vn\s|f\s|o\s|g\s|mtllib\s|usemtl\s)/m.test(trimmed) && !/^solid\b/i.test(trimmed)) {
      const obj = readObj(input);
      return { positions: Float64Array.from(obj.positions), indices: Uint32Array.from(obj.indices) };
    }
    return { positions: readStl(new TextEncoder().encode(input)), indices: null };
  }
  if (!input || typeof input !== 'object') {
    throw meshBrepError(`${caller}: input must be STL/OBJ data, a B-rep, or { positions, indices }`);
  }

  const rawBrep = unwrapNativeBrep(input);
  if (rawBrep) {
    if (rawBrep.faces.every(isFacetFace)) {
      return { positions: extractFacetBrepPositions(rawBrep, caller), indices: null };
    }
    if (options.tessellateAnalytic) {
      const segmentsPerQuarter = analyticTessellationSegments(rawBrep, options.arcToleranceMM);
      const mesh = tessellateBrep(rawBrep, { segmentsPerQuarter });
      if (!mesh.positions.length || !mesh.indices.length) {
        throw meshBrepError(`${caller}: input B-rep contains no triangles`);
      }
      return { positions: mesh.positions, indices: mesh.indices };
    }
    return { positions: extractFacetBrepPositions(rawBrep, caller), indices: null };
  }

  if (!('positions' in input) || !isArrayLikeNumbers((input as { positions?: unknown }).positions)) {
    throw meshBrepError(`${caller}: input mesh requires positions`);
  }
  const tri = input as { readonly positions: ArrayLike<number>; readonly indices?: ArrayLike<number> | null; readonly faces?: unknown };
  if (tri.indices != null) {
    return {
      positions: Float64Array.from(tri.positions),
      indices: Uint32Array.from(tri.indices),
    };
  }
  if (Array.isArray(tri.faces)) {
    return {
      positions: Float64Array.from(tri.positions),
      indices: extractIndicesFromMeshFaces(tri.faces),
    };
  }
  return {
    positions: Float64Array.from(tri.positions),
    indices: null,
  };
}
