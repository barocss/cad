import {
  encodeOwnNativeFaceMeshGlb,
  prepareOwnNativeFaceMesh,
  type PreparedNativeFaceMesh,
} from '@barocss/cad-interop';
import { extrudeProfileWithHoles, tessellateBrep } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export interface NativeFaceGlbInput {
  readonly displayId: string;
  readonly packetRevision: number;
}

export const NATIVE_FACE_GLB_DEFAULTS: Readonly<NativeFaceGlbInput> = {
  displayId: 'studio_part_native',
  packetRevision: 1,
};

export interface NativeFaceGlbEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sourceUsed: 'active-doc' | 'demo-box';
  readonly prepared: PreparedNativeFaceMesh | null;
  readonly glbBytes: Uint8Array;
  readonly byteLength: number;
  readonly faceCount: number;
  readonly totalVertices: number;
  readonly totalTriangles: number;
  readonly chunkSvg: string;
}

const DEMO_RECT: readonly [number, number][] = [
  [0, 0],
  [50, 0],
  [50, 30],
  [0, 30],
];

function extractSourceMesh(doc: StudioDoc): {
  readonly positions: Float32Array | Float64Array;
  readonly indices: Uint32Array;
  readonly sourceUsed: 'active-doc' | 'demo-box';
} {
  try {
    const snap = snapshotOf(doc);
    for (const out of Object.values(snap.outputs)) {
      if (out.brep && out.brep.faces.length > 0) {
        const tess = tessellateBrep(out.brep);
        if (tess.positions.length >= 9 && tess.indices.length >= 3) {
          return {
            positions: tess.positions,
            indices: tess.indices,
            sourceUsed: 'active-doc',
          };
        }
      }
    }
  } catch {
    // fallback below
  }
  const brep = extrudeProfileWithHoles({
    outer: DEMO_RECT.map(([x, y]) => ({
      kind: 'line' as const,
      start: [x, y] as [number, number],
    })),
    holes: [],
    height: 16,
  });
  const tess = tessellateBrep(brep);
  return {
    positions: tess.positions,
    indices: tess.indices,
    sourceUsed: 'demo-box',
  };
}

function buildNativeFaceMeshPayload(
  positions: Float32Array | Float64Array,
  indices: Uint32Array,
  revision: number,
) {
  // Partition triangles into up to 6 face chunks by dominant face normal direction (+/-X, +/-Y, +/-Z)
  const buckets: {
    readonly key: string;
    readonly normal: readonly [number, number, number];
    readonly tris: number[];
  }[] = [
    { key: 'face_pos_z', normal: [0, 0, 1], tris: [] },
    { key: 'face_neg_z', normal: [0, 0, -1], tris: [] },
    { key: 'face_pos_x', normal: [1, 0, 0], tris: [] },
    { key: 'face_neg_x', normal: [-1, 0, 0], tris: [] },
    { key: 'face_pos_y', normal: [0, 1, 0], tris: [] },
    { key: 'face_neg_y', normal: [0, -1, 0], tris: [] },
  ];

  const triCount = Math.min(Math.floor(indices.length / 3), 2400);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const ux = positions[i1] - positions[i0];
    const uy = positions[i1 + 1] - positions[i0 + 1];
    const uz = positions[i1 + 2] - positions[i0 + 2];
    const vx = positions[i2] - positions[i0];
    const vy = positions[i2 + 1] - positions[i0 + 1];
    const vz = positions[i2 + 2] - positions[i0 + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    let bIdx = 0;
    if (az >= ax && az >= ay) bIdx = nz >= 0 ? 0 : 1;
    else if (ax >= ay) bIdx = nx >= 0 ? 2 : 3;
    else bIdx = ny >= 0 ? 4 : 5;
    buckets[bIdx].tris.push(t);
  }

  const chunks = buckets
    .filter((b) => b.tris.length > 0)
    .map((b, idx) => {
      const remap = new Map<number, number>();
      const positionsMM: number[] = [];
      const normals: number[] = [];
      const parametersUV: number[] = [];
      const localIndices: number[] = [];
      for (const t of b.tris) {
        for (let c = 0; c < 3; c++) {
          const origV = indices[t * 3 + c];
          let mapped = remap.get(origV);
          if (mapped === undefined) {
            mapped = remap.size;
            remap.set(origV, mapped);
            const px = positions[origV * 3];
            const py = positions[origV * 3 + 1];
            const pz = positions[origV * 3 + 2];
            positionsMM.push(px, py, pz);
            normals.push(b.normal[0], b.normal[1], b.normal[2]);
            parametersUV.push(
              Math.max(0, Math.min(1, (px + 100) / 200)),
              Math.max(0, Math.min(1, (py + 100) / 200)),
            );
          }
          localIndices.push(mapped);
        }
      }
      return {
        faceToken: b.key,
        nativeFaceId: `brep_face_${idx}`,
        faceOrientation: 'forward' as const,
        normalSource: 'own-tessellation' as const,
        positionsMM,
        normals,
        parametersUV,
        indices: localIndices,
      };
    });

  return {
    format: 'barocss-native-face-mesh',
    version: 0,
    lengthUnit: 'mm',
    nativeFrame: 'part-xyz',
    context: {
      documentId: 'studio_doc',
      bodyId: 'body_0',
      documentRevision: `rev_${revision}`,
      kernelResultRevision: `kr_${revision}`,
      topologyRevision: `topo_${revision}`,
      taskToken: 'native_glb_export',
    },
    chunks,
  };
}

function renderFaceBindingsSvg(
  prepared: PreparedNativeFaceMesh,
  byteLength: number,
): string {
  const W = 330;
  const H = 142;
  const totalIdx = Math.max(1, prepared.packet.indices.length);
  const colors = ['#38bdf8', '#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6'];
  const rows = prepared.faces.slice(0, 6).map((f, idx) => {
    const tris = (f.indexRange[1] - f.indexRange[0]) / 3;
    const frac = (f.indexRange[1] - f.indexRange[0]) / totalIdx;
    const y = 30 + idx * 16;
    const bw = Math.max(6, frac * 170);
    return [
      `<text x="12" y="${y + 8}" fill="#cbd5e1" font-family="monospace" font-size="8">${f.faceToken}</text>`,
      `<rect x="96" y="${y + 1}" width="170" height="8" rx="2" fill="#1e293b"/>`,
      `<rect x="96" y="${y + 1}" width="${bw.toFixed(1)}" height="8" rx="2" fill="${colors[idx % colors.length]}"/>`,
      `<text x="${W - 12}" y="${y + 8}" text-anchor="end" fill="#f8fafc" font-family="monospace" font-size="8">${tris}t</text>`,
    ].join('');
  });

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">NATIVE FACE-MESH GLB · ${prepared.faces.length} FACES · ${(byteLength / 1024).toFixed(1)} KiB</text>`,
    rows.join(''),
    `<text x="12" y="${H - 6}" fill="#94a3b8" font-family="monospace" font-size="8">Part-XYZ → Y-Up Frame · Tokenized Face Ranges Preserved</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateNativeFaceGlb(
  doc: StudioDoc,
  input: NativeFaceGlbInput,
): NativeFaceGlbEvaluation {
  const safeId =
    input.displayId.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^[^A-Za-z_]/, 'p_') ||
    'studio_part';
  const rev = Math.max(0, Math.min(9999, Math.round(input.packetRevision)));

  try {
    const { positions, indices, sourceUsed } = extractSourceMesh(doc);
    const payload = buildNativeFaceMeshPayload(positions, indices, rev);
    const prepared = prepareOwnNativeFaceMesh(payload, safeId, rev);
    const ab = encodeOwnNativeFaceMeshGlb(payload, safeId, rev);
    const glbBytes = new Uint8Array(ab);

    return {
      valid: true,
      error: null,
      sourceUsed,
      prepared,
      glbBytes,
      byteLength: glbBytes.byteLength,
      faceCount: prepared.faces.length,
      totalVertices: prepared.packet.positions.length / 3,
      totalTriangles: prepared.packet.indices.length / 3,
      chunkSvg: renderFaceBindingsSvg(prepared, glbBytes.byteLength),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceUsed: 'demo-box',
      prepared: null,
      glbBytes: new Uint8Array(0),
      byteLength: 0,
      faceCount: 0,
      totalVertices: 0,
      totalTriangles: 0,
      chunkSvg: '',
    };
  }
}
