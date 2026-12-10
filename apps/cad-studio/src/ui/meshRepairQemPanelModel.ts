import {
  decimateMesh,
  diagnoseMesh,
  extrudeProfileWithHoles,
  repairMesh,
  stlToStep,
  tessellateBrep,
  type Brep,
  type DecimateReport,
  type MeshDiagnosis,
  type MeshRepairReport,
  type MeshToCadReport,
} from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type MeshRepairPresetId =
  | 'open-hole-box'
  | 'flipped-floater-cyl'
  | 'dense-cylinder-qem'
  | 'active-doc-solid';

export interface MeshRepairPresetMeta {
  readonly id: MeshRepairPresetId;
  readonly label: string;
  readonly bodyName: string;
  readonly defaultRatio: number;
  readonly defaultFeatureDeg: number;
}

export const MESH_REPAIR_PRESETS: readonly MeshRepairPresetMeta[] = [
  {
    id: 'open-hole-box',
    label: 'Open-Hole Housing (Missing Cap + Dupes)',
    bodyName: 'Repaired_Housing_Mesh',
    defaultRatio: 0.75,
    defaultFeatureDeg: 35,
  },
  {
    id: 'flipped-floater-cyl',
    label: 'Corrupted Sleeve (Flipped + Floater)',
    bodyName: 'Repaired_Sleeve_Mesh',
    defaultRatio: 0.55,
    defaultFeatureDeg: 40,
  },
  {
    id: 'dense-cylinder-qem',
    label: 'High-Res Cylinder (QEM Decimation)',
    bodyName: 'Decimated_Cylinder_Mesh',
    defaultRatio: 0.35,
    defaultFeatureDeg: 40,
  },
  {
    id: 'active-doc-solid',
    label: 'Active Viewport Solid (Live Mesh)',
    bodyName: 'Active_Solid_Repaired_Mesh',
    defaultRatio: 0.6,
    defaultFeatureDeg: 40,
  },
];

export interface MeshRepairQemInput {
  readonly presetId: MeshRepairPresetId;
  readonly decimateRatio: number;
  readonly featureAngleDeg: number;
  readonly fillHoles: boolean;
  readonly removeFloaters: boolean;
}

export const MESH_REPAIR_QEM_DEFAULTS: MeshRepairQemInput = {
  presetId: 'open-hole-box',
  decimateRatio: 0.75,
  featureAngleDeg: 35,
  fillHoles: true,
  removeFloaters: true,
};

export interface MeshRepairQemResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly presetLabel: string;
  readonly bodyName: string;
  readonly sourceTris: number;
  readonly repairedTris: number;
  readonly finalTris: number;
  readonly diagnosis: MeshDiagnosis | null;
  readonly repairReport: MeshRepairReport | null;
  readonly decimateReport: DecimateReport | null;
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly stepText: string | null;
  readonly stepReport: MeshToCadReport | null;
}

interface RawTriMesh {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
}

function makeBox(w: number, d: number, h: number, id: string): Brep {
  return extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [w, 0] },
      { kind: 'line', start: [w, d] },
      { kind: 'line', start: [0, d] },
    ],
    height: h,
  });
}

function makeCylinder(r: number, h: number, id: string): Brep {
  return extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
    ],
    height: h,
  });
}

function appendTri(
  pos: number[],
  idx: number[],
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
): void {
  const base = pos.length / 3;
  pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  idx.push(base, base + 1, base + 2);
}

function buildOpenHoleBoxMesh(): RawTriMesh {
  const box = makeBox(40, 28, 18, 'repair_box_src');
  const tess = tessellateBrep(box, { segmentsPerQuarter: 8 });
  const pos = Array.from(tess.positions);
  const srcIdx = Array.from(tess.indices);
  const outIdx: number[] = [];

  // Drop 2 triangles on top face (z ≈ 18) to create a clean square hole,
  // and inject 1 duplicate triangle + 1 zero-area degenerate triangle.
  let dropped = 0;
  for (let t = 0; t < srcIdx.length; t += 3) {
    const a = srcIdx[t];
    const b = srcIdx[t + 1];
    const c = srcIdx[t + 2];
    const za = pos[3 * a + 2];
    const zb = pos[3 * b + 2];
    const zc = pos[3 * c + 2];
    if (za > 17.9 && zb > 17.9 && zc > 17.9 && dropped < 2) {
      dropped += 1;
      continue;
    }
    outIdx.push(a, b, c);
  }
  // Duplicate first triangle + degenerate sliver
  if (outIdx.length >= 3) {
    outIdx.push(outIdx[0], outIdx[1], outIdx[2]);
    outIdx.push(outIdx[0], outIdx[0], outIdx[1]);
  }
  return {
    positions: Float64Array.from(pos),
    indices: Uint32Array.from(outIdx),
  };
}

function buildFlippedFloaterCylinderMesh(): RawTriMesh {
  const cyl = makeCylinder(14, 34, 'repair_cyl_src');
  const tess = tessellateBrep(cyl, { segmentsPerQuarter: 12 });
  const pos = Array.from(tess.positions);
  const idx = Array.from(tess.indices);

  // Flip winding on every 4th triangle to introduce inconsistent edge orientation
  for (let t = 0; t < idx.length; t += 12) {
    const tmp = idx[t + 1];
    idx[t + 1] = idx[t + 2];
    idx[t + 2] = tmp;
  }

  // Append tiny stray floater cube (< 0.1% volume) at x = 28..30
  const floater = makeBox(1.8, 1.8, 1.8, 'repair_floater');
  const ft = tessellateBrep(floater, { segmentsPerQuarter: 4 });
  const vOff = pos.length / 3;
  for (let i = 0; i < ft.positions.length; i += 3) {
    pos.push(ft.positions[i] + 26, ft.positions[i + 1], ft.positions[i + 2]);
  }
  for (let i = 0; i < ft.indices.length; i++) {
    idx.push(ft.indices[i] + vOff);
  }
  // Also add one degenerate triangle
  appendTri(pos, idx, [0, 0, 0], [0, 0, 0], [1, 0, 0]);
  return {
    positions: Float64Array.from(pos),
    indices: Uint32Array.from(idx),
  };
}

function buildDenseCylinderMesh(): RawTriMesh {
  const cyl = makeCylinder(16, 40, 'dense_cyl_src');
  const tess = tessellateBrep(cyl, { segmentsPerQuarter: 24 });
  return {
    positions: Float64Array.from(tess.positions),
    indices: Uint32Array.from(tess.indices),
  };
}

function extractActiveDocMesh(doc: StudioDoc): RawTriMesh | null {
  try {
    const snap = snapshotOf(doc);
    for (const out of Object.values(snap.outputs)) {
      if (out.brep && out.brep.faces.length > 0) {
        const tess = tessellateBrep(out.brep, { segmentsPerQuarter: 12 });
        if (tess.indices.length >= 12) {
          return {
            positions: Float64Array.from(tess.positions),
            indices: Uint32Array.from(tess.indices),
          };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function getMeshRepairPreset(id: MeshRepairPresetId): MeshRepairPresetMeta {
  return MESH_REPAIR_PRESETS.find((p) => p.id === id) ?? MESH_REPAIR_PRESETS[0];
}

export function runMeshRepairAndQem(
  doc: StudioDoc,
  input: MeshRepairQemInput,
): MeshRepairQemResult {
  const preset = getMeshRepairPreset(input.presetId);
  let raw: RawTriMesh | null = null;
  if (input.presetId === 'open-hole-box') {
    raw = buildOpenHoleBoxMesh();
  } else if (input.presetId === 'flipped-floater-cyl') {
    raw = buildFlippedFloaterCylinderMesh();
  } else if (input.presetId === 'dense-cylinder-qem') {
    raw = buildDenseCylinderMesh();
  } else {
    raw = extractActiveDocMesh(doc) ?? buildOpenHoleBoxMesh();
  }

  try {
    const sourceTris = Math.floor(raw.indices.length / 3);
    const diagnosis = diagnoseMesh(raw.positions, raw.indices);
    const repaired = repairMesh(raw.positions, raw.indices, {
      weld: true,
      degenerate: true,
      fins: true,
      orient: true,
      fill: input.fillHoles,
      floaters: input.removeFloaters ? { minFraction: 0.01 } : false,
    });
    const repairedTris = Math.floor(repaired.indices.length / 3);
    const clampedRatio = Math.max(0.15, Math.min(1, input.decimateRatio));
    const clampedCrease = Math.max(10, Math.min(80, input.featureAngleDeg));

    const decimated =
      clampedRatio < 0.99 && repairedTris > 12
        ? decimateMesh(repaired.positions, repaired.indices, {
            ratio: clampedRatio,
            feature: clampedCrease,
            measure: true,
          })
        : null;

    const finalPositions = decimated ? decimated.positions : repaired.positions;
    const finalIndices = decimated ? decimated.indices : repaired.indices;
    const finalTris = Math.floor(finalIndices.length / 3);

    let stepText: string | null = null;
    let stepReport: MeshToCadReport | null = null;
    if (repaired.report.closed && finalTris <= 2000) {
      try {
        stepText = stlToStep(
          { positions: finalPositions, indices: finalIndices },
          {
            name: preset.bodyName,
            onResult: (res) => {
              stepReport = res.report;
            },
          },
        );
      } catch {
        stepText = null;
        stepReport = null;
      }
    }

    return {
      valid: true,
      error: null,
      presetLabel: preset.label,
      bodyName: preset.bodyName,
      sourceTris,
      repairedTris,
      finalTris,
      diagnosis,
      repairReport: repaired.report,
      decimateReport: decimated ? decimated.report : null,
      positions: finalPositions,
      indices: finalIndices,
      stepText,
      stepReport,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      presetLabel: preset.label,
      bodyName: preset.bodyName,
      sourceTris: 0,
      repairedTris: 0,
      finalTris: 0,
      diagnosis: null,
      repairReport: null,
      decimateReport: null,
      positions: new Float64Array(0),
      indices: new Uint32Array(0),
      stepText: null,
      stepReport: null,
    };
  }
}

export function buildRepairedMeshStudioDoc(res: MeshRepairQemResult): StudioDoc {
  if (!res.valid || res.indices.length < 12) {
    throw new Error(res.error ?? 'No valid repaired triangle mesh available.');
  }
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'mesh',
    name: res.bodyName,
    unit: 'mm',
    positions: Array.from(res.positions),
    indices: Array.from(res.indices),
    representation: 'facets',
  });
  return {
    ...doc,
    parameters: {
      sourceTris: res.sourceTris,
      finalTris: res.finalTris,
      holesFilled: res.repairReport?.holesFilled ?? 0,
    },
  };
}
