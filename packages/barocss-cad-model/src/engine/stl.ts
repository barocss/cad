// Binary and named-face ASCII STL from the display mesh (PKG-b, B3: the model's, so the CLI need not import ui/):
// used when the kernel's own STL writer refuses a body family or when named-face CFD STL is written from display meshes.
import { encodeBinaryStl, encodeNamedFaceAsciiStl, type AsciiStlFaceGroup, type AsciiStlOptions } from '@barocss/cad';
import type { DisplayMesh } from './mesh';
import { lumpMesh, lumpTriangles } from './lumps';

/** Binary STL from the display mesh, used when the kernel's own STL writer refuses a body family. */
export const meshToStl = (mesh: DisplayMesh, name: string): Uint8Array => encodeBinaryStl(mesh.positions, mesh.indices, `barocss studio mesh ${name}`);

/** Group display mesh triangles by `mesh.faces[faceOfVertex]` and encode as named-face ASCII STL (`solid <faceName>`). */
export function meshToNamedFaceAsciiStl(mesh: DisplayMesh, options: AsciiStlOptions = {}): Uint8Array {
  const buckets = new Map<number, number[]>();
  const triCount = Math.floor(mesh.indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const a = mesh.indices[3 * t], b = mesh.indices[3 * t + 1], c = mesh.indices[3 * t + 2];
    const faceIdx = mesh.faceOfVertex[a] ?? 0;
    let list = buckets.get(faceIdx);
    if (!list) {
      list = [];
      buckets.set(faceIdx, list);
    }
    list.push(a, b, c);
  }
  const groups: AsciiStlFaceGroup[] = [];
  for (const [faceIdx, indices] of buckets.entries()) {
    const face = mesh.faces[faceIdx];
    groups.push({ name: face?.name ?? `face_${faceIdx + 1}`, indices });
  }
  return encodeNamedFaceAsciiStl(mesh.positions, groups, options);
}

/**
 * O8: a body whose lumps touch only along a line or at a point, one binary STL a lump — STL is triangles alone, so a
 * reader welding by position takes one file of both as non-manifold. The files go as `<name>-lump1.stl`, …; null when
 * the mesh has one lump (the body's one STL, as before).
 */
export function lumpStls(mesh: DisplayMesh, name: string): { lump: number; bytes: Uint8Array }[] | null {
  const lumps = lumpTriangles(mesh); if (!lumps) return null;
  return lumps.map((t, k) => {
    const m = lumpMesh(mesh, t);
    return { lump: k, bytes: encodeBinaryStl(m.positions, m.indices, `barocss studio mesh ${name} lump ${k + 1}`, { normalsFromEncodedVertices: true }) };
  });
}
