/**
 * KiCad PCB preview packet & GLB interchange adapter (`@barocss/cad-interop`).
 * Converts parsed KiCad PCB substrates, copper layers, and 3D component bodies into
 * validated `CadPreviewPacket[]` and glTF 2.0 `.glb` binary buffers.
 */
import type { KicadPcbImportResult } from './kicad-pcb-import.js';
import { copyCadPreviewPacket, type CadPreviewPacket } from './packet.js';
import { encodeCadPreviewGlb } from './glb.js';

export interface KicadPcbPreviewOptions {
  /** Base revision counter stamped into emitted `CadPreviewPacket` records (default: `1`). */
  readonly revision?: number;
  /** Include active copper layers (`F.Cu`, `In*.Cu`, `B.Cu`, etc.) in emitted packets (default: `true`). */
  readonly includeCopperLayers?: boolean;
  /** Include resolved 3D component B-reps / fallback meshes in emitted packets (default: `true`). */
  readonly includeComponents?: boolean;
  /** Maximum packets emitted in one GLB (default: `32`, `encodeCadPreviewGlb` limit). */
  readonly maxPackets?: number;
}

const MAX_VERTICES_PER_PACKET = 4096;
const MAX_INDICES_PER_PACKET = 23814;

function sanitizeSurfaceId(raw: string): string {
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `pcb_${s}`;
}

function normalizeVec3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z);
  return len > 1e-12 ? [x / len, y / len, z / len] : [0, 0, 1];
}

function packetsFromIndexedMesh(
  baseSurfaceId: string,
  revision: number,
  positions: ArrayLike<number>,
  normals: ArrayLike<number> | undefined,
  indices: ArrayLike<number>,
  usedIds: Set<string>,
): CadPreviewPacket[] {
  const packets: CadPreviewPacket[] = [];
  let curPositions: number[] = [];
  let curNormals: number[] = [];
  let curParams: number[] = [];
  let curIndices: number[] = [];
  let remap = new Map<number, number>();
  let partIdx = 0;

  const flush = () => {
    if (curIndices.length < 6 || curPositions.length < 12) {
      curPositions = []; curNormals = []; curParams = []; curIndices = []; remap = new Map();
      return;
    }
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < curPositions.length; i += 3) {
      const x = curPositions[i], y = curPositions[i + 1], z = curPositions[i + 2];
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    }
    let sid = sanitizeSurfaceId(partIdx === 0 ? baseSurfaceId : `${baseSurfaceId}_${partIdx}`);
    while (usedIds.has(sid)) sid = `${sid}_${++partIdx}`;
    usedIds.add(sid);
    partIdx++;

    packets.push(copyCadPreviewPacket({
      version: 0,
      surfaceId: sid,
      revision,
      lengthUnit: 'mm',
      coordinateSystem: 'right-handed-z-up',
      winding: 'ccw',
      positions: curPositions,
      normals: curNormals,
      indices: curIndices,
      parameters: curParams,
      bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    }));
    curPositions = []; curNormals = []; curParams = []; curIndices = []; remap = new Map();
  };

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (a === b || b === c || c === a) continue;
    const ax = positions[3 * a], ay = positions[3 * a + 1], az = positions[3 * a + 2];
    const bx = positions[3 * b], by = positions[3 * b + 1], bz = positions[3 * b + 2];
    const cx = positions[3 * c], cy = positions[3 * c + 1], cz = positions[3 * c + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    if (!(Math.hypot(fx, fy, fz) > 1e-10)) continue;

    const neededVerts = (remap.has(a) ? 0 : 1) + (remap.has(b) ? 0 : 1) + (remap.has(c) ? 0 : 1);
    if (curPositions.length / 3 + neededVerts > MAX_VERTICES_PER_PACKET || curIndices.length + 3 > MAX_INDICES_PER_PACKET) {
      flush();
    }

    const pushVert = (vi: number): number => {
      const hit = remap.get(vi);
      if (hit !== undefined) return hit;
      const idx = curPositions.length / 3;
      remap.set(vi, idx);
      const px = positions[3 * vi], py = positions[3 * vi + 1], pz = positions[3 * vi + 2];
      curPositions.push(px, py, pz);
      const [nx, ny, nz] = normals && normals.length >= 3 * vi + 3
        ? normalizeVec3(normals[3 * vi], normals[3 * vi + 1], normals[3 * vi + 2])
        : normalizeVec3(fx, fy, fz);
      curNormals.push(nx, ny, nz);
      curParams.push(px, py);
      return idx;
    };

    curIndices.push(pushVert(a), pushVert(b), pushVert(c));
  }
  flush();
  return packets;
}

/** Convert an imported KiCad PCB (`importKicadPcb` result) into validated `CadPreviewPacket[]`. */
export function kicadPcbToPreviewPackets(
  pcb: KicadPcbImportResult,
  options: KicadPcbPreviewOptions = {},
): CadPreviewPacket[] {
  const revision = options.revision ?? 1;
  const maxPackets = options.maxPackets ?? 32;
  const usedIds = new Set<string>();
  const packets: CadPreviewPacket[] = [];

  const append = (list: CadPreviewPacket[]) => {
    for (const p of list) {
      if (packets.length >= maxPackets) break;
      packets.push(p);
    }
  };

  // Board substrate mesh
  append(packetsFromIndexedMesh(
    'pcb_board',
    revision,
    pcb.boardMesh.positions,
    pcb.boardMesh.normals,
    pcb.boardMesh.indices,
    usedIds,
  ));

  // Copper layers
  if (options.includeCopperLayers !== false) {
    for (const layer of pcb.layers) {
      if (packets.length >= maxPackets) break;
      if (layer.kind !== 'copper' || layer.indices.length < 6) continue;
      append(packetsFromIndexedMesh(
        `pcb_${layer.name}`,
        revision,
        layer.positions,
        layer.normals,
        layer.indices,
        usedIds,
      ));
    }
  }

  // 3D components
  if (options.includeComponents !== false) {
    for (const comp of pcb.components) {
      if (packets.length >= maxPackets) break;
      const mesh = comp.previewMesh ?? comp.fallbackMesh;
      if (mesh && mesh.indices.length >= 6) {
        append(packetsFromIndexedMesh(
          `pcb_${comp.id}`,
          revision,
          mesh.positions,
          mesh.normals,
          mesh.indices,
          usedIds,
        ));
      }
    }
  }

  return packets;
}

/** Encode a KiCad PCB board, active copper layers, and 3D components directly as a `.glb` buffer. */
export function encodeKicadPcbGlb(
  pcb: KicadPcbImportResult,
  options: KicadPcbPreviewOptions = {},
): ArrayBuffer {
  const packets = kicadPcbToPreviewPackets(pcb, options);
  return encodeCadPreviewGlb(packets);
}
