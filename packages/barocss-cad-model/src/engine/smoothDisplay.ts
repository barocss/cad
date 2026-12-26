import type { Brep } from '@barocss/cad';
import { bodyMesh, type DisplayBuffers, type DisplayMesh } from './mesh';

const cache = new WeakMap<DisplayMesh, DisplayMesh>();
const MAX_SMOOTH_FACES = 160;
const MAX_SMOOTH_BYTES = 4 * 1024 * 1024;
const SMOOTH_QUALITIES = [24, 16, 12] as const;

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

function hasCurvedGeometry(base: DisplayMesh): boolean {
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

/**
 * General viewport display smoothing for curved or circular B-rep bodies that do not already
 * carry a specialized display detail packet. Preserves canonical face and edge owner indices.
 */
export function smoothDisplayMesh(base: DisplayMesh, brep: Brep, revision: number): DisplayMesh {
  if (
    base.smoothDetail
    || base.loftDetail
    || base.arcSweepDetail
    || base.arcSweepExteriorDetail
    || base.cylinderDetail
  ) return base;
  const cached = cache.get(base);
  if (cached) return cached;
  cache.set(base, base);
  if (brep.source.family === 'faceted' || brep.faces.length > MAX_SMOOTH_FACES || !hasCurvedGeometry(base)) return base;

  for (const quality of SMOOTH_QUALITIES) {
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
    if (packetBytes(detail) > MAX_SMOOTH_BYTES) continue;
    if (detail.edgeLines.length <= base.edgeLines.length && detail.indices.length <= base.indices.length) continue;
    const refined: DisplayMesh = { ...base, smoothDetail: detail };
    cache.set(base, refined);
    return refined;
  }
  return base;
}
