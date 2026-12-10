import { extrudeProfileWithHoles, tessellateBrep } from '@barocss/cad';
import {
  encodeCadPreviewGlb,
  prepareCadPreviewMesh,
  type CadPreviewPacket,
} from '@barocss/cad-interop';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type GlbSourcePresetId =
  | 'active-doc'
  | 'flange-housing'
  | 'stepped-plate';

export const GLB_SOURCE_PRESETS: readonly {
  readonly id: GlbSourcePresetId;
  readonly label: string;
}[] = [
  { id: 'active-doc', label: 'Active Viewport Solid (.glb)' },
  { id: 'flange-housing', label: 'Machined Flange Block (80×60×14)' },
  { id: 'stepped-plate', label: 'Mounting Plate w/ Bore (64×32×10)' },
];

export interface GlbExportInput {
  readonly sourceId: GlbSourcePresetId;
  readonly revision: number;
}

export const GLB_EXPORT_DEFAULTS: GlbExportInput = {
  sourceId: 'active-doc',
  revision: 1,
};

export interface GlbExportEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sourceUsed: 'active-doc' | 'preset';
  readonly surfaceId: string;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly byteLength: number;
  readonly magicOk: boolean;
  readonly gltfVersion: number;
  readonly boundsMM: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  readonly glbBytes: Uint8Array | null;
  readonly packetSummarySvg: string;
}

function buildPacketFromMesh(
  surfaceId: string,
  revision: number,
  rawPos: Float32Array | Float64Array,
  rawIdx: Uint32Array,
): CadPreviewPacket {
  // Clamp vertex/index budget to CadPreviewPacket v0 limit (max 4096 verts, 23814 indices)
  const vCount = Math.min(Math.floor(rawPos.length / 3), 4000);
  const positions: number[] = [];
  const normals: number[] = new Array(vCount * 3).fill(0);
  const parameters: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < vCount; i++) {
    const x = rawPos[i * 3];
    const y = rawPos[i * 3 + 1];
    const z = rawPos[i * 3 + 2];
    positions.push(x, y, z);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const indices: number[] = [];
  const maxTriIndices = Math.min(rawIdx.length, 23811);
  for (let i = 0; i + 2 < maxTriIndices; i += 3) {
    const a = rawIdx[i];
    const b = rawIdx[i + 1];
    const c = rawIdx[i + 2];
    if (a >= vCount || b >= vCount || c >= vCount || a === b || b === c || a === c) {
      continue;
    }
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const ux = positions[b * 3] - ax;
    const uy = positions[b * 3 + 1] - ay;
    const uz = positions[b * 3 + 2] - az;
    const vx = positions[c * 3] - ax;
    const vy = positions[c * 3 + 1] - ay;
    const vz = positions[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (Math.hypot(nx, ny, nz) < 1e-10) continue;
    indices.push(a, b, c);
    for (const vi of [a, b, c]) {
      normals[vi * 3] += nx;
      normals[vi * 3 + 1] += ny;
      normals[vi * 3 + 2] += nz;
    }
  }

  const spanX = Math.max(1e-3, maxX - minX);
  const spanY = Math.max(1e-3, maxY - minY);
  for (let i = 0; i < vCount; i++) {
    const len = Math.hypot(
      normals[i * 3],
      normals[i * 3 + 1],
      normals[i * 3 + 2],
    );
    if (len > 1e-8) {
      normals[i * 3] /= len;
      normals[i * 3 + 1] /= len;
      normals[i * 3 + 2] /= len;
    } else {
      normals[i * 3] = 0;
      normals[i * 3 + 1] = 0;
      normals[i * 3 + 2] = 1;
    }
    parameters.push(
      (positions[i * 3] - minX) / spanX,
      (positions[i * 3 + 1] - minY) / spanY,
    );
  }

  return {
    version: 0,
    surfaceId,
    revision,
    lengthUnit: 'mm',
    coordinateSystem: 'right-handed-z-up',
    winding: 'ccw',
    positions,
    normals,
    indices,
    parameters,
    bounds: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    },
  };
}

function buildPresetMesh(presetId: GlbSourcePresetId) {
  const w = presetId === 'flange-housing' ? 80 : 64;
  const d = presetId === 'flange-housing' ? 60 : 32;
  const h = presetId === 'flange-housing' ? 14 : 10;
  const brep = extrudeProfileWithHoles({
    id: `glb_${presetId}`,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [w, 0] },
      { kind: 'line', start: [w, d] },
      { kind: 'line', start: [0, d] },
    ],
    height: h,
  });
  return tessellateBrep(brep);
}

export function evaluateGlbExport(
  doc: StudioDoc,
  input: GlbExportInput,
): GlbExportEvalResult {
  const revision = Math.max(0, Math.min(9999, Math.round(input.revision)));
  try {
    let rawPos: Float32Array | Float64Array | null = null;
    let rawIdx: Uint32Array | null = null;
    let sourceUsed: 'active-doc' | 'preset' = 'preset';
    let surfaceId = 'studio_solid_mesh';

    if (input.sourceId === 'active-doc') {
      try {
        const snap = snapshotOf(doc);
        for (const [id, out] of Object.entries(snap.outputs)) {
          if (out.brep && out.brep.faces.length > 0) {
            const tess = tessellateBrep(out.brep);
            if (tess.indices.length >= 6 && tess.positions.length / 3 <= 4000) {
              rawPos = tess.positions;
              rawIdx = tess.indices;
              sourceUsed = 'active-doc';
              surfaceId = `doc_${id.replace(/[^A-Za-z0-9_]/g, '_')}`;
              break;
            }
          }
        }
      } catch {
        // fallback to preset
      }
    }

    if (!rawPos || !rawIdx) {
      const demo = buildPresetMesh(input.sourceId);
      rawPos = demo.positions;
      rawIdx = demo.indices;
      surfaceId = input.sourceId.replace(/-/g, '_');
    }

    const packet = buildPacketFromMesh(surfaceId, revision, rawPos, rawIdx);
    const prepared = prepareCadPreviewMesh(packet, 0.001);
    const buf = encodeCadPreviewGlb(packet);
    const bytes = new Uint8Array(buf);
    const dv = new DataView(buf);
    const magic = dv.getUint32(0, true);
    const gltfVersion = dv.getUint32(4, true);
    const magicOk = magic === 0x46546c67 && gltfVersion === 2;

    const vCount = prepared.positions.length / 3;
    const tCount = prepared.indices.length / 3;
    const dx = packet.bounds.max[0] - packet.bounds.min[0];
    const dy = packet.bounds.max[1] - packet.bounds.min[1];
    const dz = packet.bounds.max[2] - packet.bounds.min[2];

    const W = 320;
    const H = 128;
    const packetSummarySvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="18" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">GLTF 2.0 BINARY CONTAINER (.GLB) · REV ${revision}</text>`,
      `<rect x="12" y="28" width="296" height="22" rx="3" fill="#1e293b" stroke="#38bdf8" stroke-width="1"/>`,
      `<text x="20" y="42" fill="#38bdf8" font-family="monospace" font-size="8.5">HEADER: 12 B · magic="glTF" · v${gltfVersion} · ${(bytes.byteLength / 1024).toFixed(1)} KiB</text>`,
      `<rect x="12" y="56" width="144" height="26" rx="3" fill="#172554" stroke="#3b82f6" stroke-width="1"/>`,
      `<text x="20" y="72" fill="#e2e8f0" font-family="monospace" font-size="8.5">JSON CHUNK · mm→m</text>`,
      `<rect x="164" y="56" width="144" height="26" rx="3" fill="#064e3b" stroke="#22c55e" stroke-width="1"/>`,
      `<text x="172" y="72" fill="#86efac" font-family="monospace" font-size="8.5">BIN: ${vCount}v / ${tCount}t</text>`,
      `<text x="12" y="102" fill="#94a3b8" font-family="monospace" font-size="8.5">Bounds: ${dx.toFixed(1)}×${dy.toFixed(1)}×${dz.toFixed(1)} mm · Z-Up CCW · ${sourceUsed}</text>`,
      `<text x="12" y="118" fill="#cbd5e1" font-family="monospace" font-size="8">Surface ID: ${surfaceId}</text>`,
      `</svg>`,
    ].join('');

    return {
      valid: true,
      error: null,
      sourceUsed,
      surfaceId,
      vertexCount: vCount,
      triangleCount: tCount,
      byteLength: bytes.byteLength,
      magicOk,
      gltfVersion,
      boundsMM: [packet.bounds.min, packet.bounds.max],
      glbBytes: bytes,
      packetSummarySvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceUsed: 'preset',
      surfaceId: '',
      vertexCount: 0,
      triangleCount: 0,
      byteLength: 0,
      magicOk: false,
      gltfVersion: 0,
      boundsMM: [
        [0, 0, 0],
        [0, 0, 0],
      ],
      glbBytes: null,
      packetSummarySvg: '',
    };
  }
}
