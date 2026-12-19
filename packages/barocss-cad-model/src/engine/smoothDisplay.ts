import type { Brep } from '@barocss/cad';
import { bodyMesh, type DisplayBuffers, type DisplayMesh } from './mesh';

const cache = new WeakMap<DisplayMesh, DisplayMesh>();
const largeDocCache = new WeakMap<DisplayMesh, DisplayMesh>();
const MAX_SMOOTH_FACES = 160;
const MAX_SMOOTH_BYTES = 1024 * 1024;
const MAX_SMOOTH_TRIANGLES_PER_BODY = 6000;
const MAX_SMOOTH_TOTAL_TRIANGLES = 36000;
const LARGE_DOC_BODY_THRESHOLD = 16;
const LARGE_DOC_CURVED_BODY_THRESHOLD = 8;
const SMOOTH_QUALITIES = [24, 16] as const;
const LARGE_DOC_SMOOTH_QUALITIES = [16, 12] as const;

export const SMOOTH_DISPLAY_MAX_BODY_TRIANGLES = MAX_SMOOTH_TRIANGLES_PER_BODY;
export const SMOOTH_DISPLAY_MAX_TOTAL_TRIANGLES = MAX_SMOOTH_TOTAL_TRIANGLES;

export interface SmoothDisplayOptions {
  /** Total bodies in the evaluated document (enables adaptive quality on large assemblies/skids). */
  readonly bodyCount?: number;
  /** Number of bodies in the document with curved faces or non-straight edges. */
  readonly curvedBodyCount?: number;
  /** Remaining triangle budget for smoothDetail packets across the document. */
  readonly triangleBudget?: number;
}

function sameOwners(base: DisplayMesh, next: DisplayMesh): boolean {
  return next.faces.length === base.faces.length && next.edges.length === base.edges.length
    && base.faces.every((face, index) => {
      const other = next.faces[index];
      return other.index === face.index && other.id === face.id && other.name === face.name && other.kind === face.kind
        && JSON.stringify(other.nativeFaces?.map(member => member.name)) === JSON.stringify(face.nativeFaces?.map(member => member.name));
    })
    && base.edges.every((edge, index) => {
      const other = next.edges[index];
      return edge.index === other.index && edge.faces[0] === other.faces[0] && edge.faces[1] === other.faces[1]
        && edge.names.length === other.names.length && edge.names.every((name, k) => name === other.names[k]);
    });
}

export function hasCurvedGeometry(base: DisplayMesh): boolean {
  return base.faces.some(face => face.kind === 'curved') || base.edges.some(edge => !edge.straight);
}

function packetBytes(mesh: DisplayBuffers): number {
  return mesh.positions.byteLength
    + mesh.normals.byteLength
    + mesh.faceOfVertex.byteLength
    + mesh.indices.byteLength
    + mesh.edgeLines.byteLength
    + mesh.edgeOfSegment.byteLength;
}

function triangleCount(mesh: DisplayBuffers): number {
  return Math.floor(mesh.indices.length / 3);
}

/**
 * General viewport display smoothing for curved or circular B-rep bodies that do not already
 * carry a specialized display detail packet. Preserves canonical face and edge owner indices.
 */
export function smoothDisplayMesh(
  base: DisplayMesh,
  brep: Brep,
  revision: number,
  options?: SmoothDisplayOptions,
): DisplayMesh {
  if (
    base.smoothDetail
    || base.loftDetail
    || base.arcSweepDetail
    || base.arcSweepExteriorDetail
    || base.cylinderDetail
  ) return base;
  if (brep.source.family === 'faceted' || brep.faces.length > MAX_SMOOTH_FACES || !hasCurvedGeometry(base)) {
    cache.set(base, base);
    return base;
  }

  const triangleCap = Math.min(
    MAX_SMOOTH_TRIANGLES_PER_BODY,
    options?.triangleBudget ?? MAX_SMOOTH_TRIANGLES_PER_BODY,
  );
  if (triangleCap <= 0) return base;

  const isLargeDoc = (options?.bodyCount ?? 0) >= LARGE_DOC_BODY_THRESHOLD
    || (options?.curvedBodyCount ?? 0) >= LARGE_DOC_CURVED_BODY_THRESHOLD;
  const tierCache = isLargeDoc ? largeDocCache : cache;
  const qualities = isLargeDoc ? LARGE_DOC_SMOOTH_QUALITIES : SMOOTH_QUALITIES;
  const canCacheMiss = options?.triangleBudget === undefined || options.triangleBudget >= MAX_SMOOTH_TRIANGLES_PER_BODY;

  const cached = tierCache.get(base);
  if (cached) {
    if (cached === base) return base;
    if (cached.smoothDetail && triangleCount(cached.smoothDetail) <= triangleCap) return cached;
  }

  for (const quality of qualities) {
    let next: DisplayMesh;
    try {
      next = bodyMesh(brep, revision, quality);
    } catch {
      continue;
    }
    if (!sameOwners(base, next)) continue;
    const detail: DisplayBuffers = {
      positions: next.positions,
      normals: next.normals,
      faceOfVertex: next.faceOfVertex,
      indices: next.indices,
      edgeLines: next.edgeLines,
      edgeOfSegment: next.edgeOfSegment,
    };
    if (triangleCount(detail) > triangleCap) continue;
    if (packetBytes(detail) > MAX_SMOOTH_BYTES) continue;
    if (detail.edgeLines.length <= base.edgeLines.length && detail.indices.length <= base.indices.length) continue;
    const refined: DisplayMesh = { ...base, smoothDetail: detail };
    tierCache.set(base, refined);
    return refined;
  }
  if (canCacheMiss) tierCache.set(base, base);
  return base;
}
