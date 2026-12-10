import {
  extrudeProfileWithHoles,
  marchingTetrahedra,
  tessellateBrep,
  voxelDepth,
  voxelInsideFlags,
  type Brep,
  type VoxelPoint,
} from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type VoxelPresetId =
  | 'hollow-cube'
  | 'gyroid-block'
  | 'voxel-cylinder'
  | 'active-doc-solid';

export type VoxelFieldMode = 'hollow-shell' | 'gyroid-infill' | 'solid-remesh';

export interface VoxelPresetMeta {
  readonly id: VoxelPresetId;
  readonly label: string;
  readonly bodyName: string;
  readonly defaultMode: VoxelFieldMode;
  readonly defaultPitchMM: number;
  readonly defaultWallMM: number;
}

export const VOXEL_PRESETS: readonly VoxelPresetMeta[] = [
  {
    id: 'hollow-cube',
    label: 'Hollowed Housing (36×36×28 mm)',
    bodyName: 'Voxel_Hollow_Housing',
    defaultMode: 'hollow-shell',
    defaultPitchMM: 3.0,
    defaultWallMM: 5.5,
  },
  {
    id: 'gyroid-block',
    label: 'Gyroid-Core Block (34×34×26 mm)',
    bodyName: 'Voxel_Gyroid_Core',
    defaultMode: 'gyroid-infill',
    defaultPitchMM: 2.8,
    defaultWallMM: 4.0,
  },
  {
    id: 'voxel-cylinder',
    label: 'Shell Sleeve (Ø32 × 28 mm)',
    bodyName: 'Voxel_Shell_Sleeve',
    defaultMode: 'hollow-shell',
    defaultPitchMM: 2.8,
    defaultWallMM: 4.5,
  },
  {
    id: 'active-doc-solid',
    label: 'Active Viewport Solid (Live SDF)',
    bodyName: 'Active_Voxel_Shell',
    defaultMode: 'hollow-shell',
    defaultPitchMM: 3.5,
    defaultWallMM: 4.0,
  },
];

export const VOXEL_MODE_OPTIONS: readonly {
  readonly value: VoxelFieldMode;
  readonly label: string;
}[] = [
  { value: 'hollow-shell', label: 'Hollow Shell (Cavity SDF)' },
  { value: 'gyroid-infill', label: 'Gyroid Lattice Core' },
  { value: 'solid-remesh', label: 'Watertight Voxel Remesh' },
];

export interface VoxelSdfInput {
  readonly presetId: VoxelPresetId;
  readonly mode: VoxelFieldMode;
  readonly pitchMM: number;
  readonly wallThickMM: number;
  readonly sliceRatio: number;
}

export const VOXEL_SDF_DEFAULTS: VoxelSdfInput = {
  presetId: 'hollow-cube',
  mode: 'hollow-shell',
  pitchMM: 3.0,
  wallThickMM: 5.5,
  sliceRatio: 0.5,
};

export interface VoxelSliceCell {
  readonly i: number;
  readonly j: number;
  readonly state: 'outside' | 'wall' | 'cavity';
  readonly depthNorm: number;
}

export interface VoxelSdfEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly bodyName: string;
  readonly gridDims: readonly [number, number, number];
  readonly effectivePitchMM: number;
  readonly insideVoxels: number;
  readonly solidVoxels: number;
  readonly cavityVoxels: number;
  readonly maxDepthMM: number;
  readonly outputTris: number;
  readonly outputVerts: number;
  readonly sliceIndexK: number;
  readonly sliceZMM: number;
  readonly sliceCells: readonly VoxelSliceCell[];
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
}

interface RawTriMesh {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
}

const MAX_GRID_AXIS = 24;
const IRRATIONAL_JITTER: readonly [number, number, number] = [0.1371, 0.2193, 0.1737];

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

function buildSourceMesh(doc: StudioDoc, presetId: VoxelPresetId): RawTriMesh {
  if (presetId === 'active-doc-solid') {
    try {
      const snap = snapshotOf(doc);
      for (const out of Object.values(snap.outputs)) {
        if (out.brep && out.brep.faces.length > 0) {
          const tess = tessellateBrep(out.brep, { segmentsPerQuarter: 10 });
          if (tess.indices.length >= 12) {
            return {
              positions: Float64Array.from(tess.positions),
              indices: Uint32Array.from(tess.indices),
            };
          }
        }
      }
    } catch {
      // fall through to default preset
    }
  }
  const brep =
    presetId === 'voxel-cylinder'
      ? makeCylinder(16, 28, 'voxel_cyl_src')
      : presetId === 'gyroid-block'
        ? makeBox(34, 34, 26, 'voxel_gyroid_src')
        : makeBox(36, 36, 28, 'voxel_cube_src');
  const tess = tessellateBrep(brep, { segmentsPerQuarter: 12 });
  return {
    positions: Float64Array.from(tess.positions),
    indices: Uint32Array.from(tess.indices),
  };
}

export function getVoxelPreset(id: VoxelPresetId): VoxelPresetMeta {
  return VOXEL_PRESETS.find((p) => p.id === id) ?? VOXEL_PRESETS[0];
}

export function evaluateVoxelSdf(
  doc: StudioDoc,
  input: VoxelSdfInput,
): VoxelSdfEvalResult {
  const preset = getVoxelPreset(input.presetId);
  try {
    const src = buildSourceMesh(doc, input.presetId);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < src.positions.length; i += 3) {
      const x = src.positions[i];
      const y = src.positions[i + 1];
      const z = src.positions[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }

    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const spanZ = Math.max(1, maxZ - minZ);
    const maxSpan = Math.max(spanX, spanY, spanZ);
    const minSafePitch = maxSpan / (MAX_GRID_AXIS - 4);
    const h = Math.max(minSafePitch, Math.max(1.2, input.pitchMM));

    // Pad by 2 voxels on each side with irrational offset to prevent ray-edge degeneracies
    const o: VoxelPoint = [
      minX - 2 * h + IRRATIONAL_JITTER[0] * h,
      minY - 2 * h + IRRATIONAL_JITTER[1] * h,
      minZ - 2 * h + IRRATIONAL_JITTER[2] * h,
    ];
    const nx = Math.min(MAX_GRID_AXIS, Math.max(6, Math.ceil((spanX + 4 * h) / h) + 1));
    const ny = Math.min(MAX_GRID_AXIS, Math.max(6, Math.ceil((spanY + 4 * h) / h) + 1));
    const nz = Math.min(MAX_GRID_AXIS, Math.max(6, Math.ceil((spanZ + 4 * h) / h) + 1));
    const n: readonly [number, number, number] = [nx, ny, nz];

    const wall = Math.max(h * 0.9, input.wallThickMM);
    const inside = voxelInsideFlags(src.positions, src.indices, o, h, n);
    const depthCap = Math.max(wall + 2 * h, maxSpan * 0.5);
    const depth = voxelDepth(src.positions, src.indices, o, h, n, depthCap, inside);

    const totalNodes = nx * ny * nz;
    const phi = new Float64Array(totalNodes);
    const gyroidK = (2 * Math.PI) / Math.max(10, wall * 3.2);

    let insideVoxels = 0;
    let solidVoxels = 0;
    let cavityVoxels = 0;
    let maxDepthMM = 0;

    for (let k = 0; k < nz; k++) {
      const z = o[2] + k * h;
      for (let j = 0; j < ny; j++) {
        const y = o[1] + j * h;
        for (let i = 0; i < nx; i++) {
          const id = (k * ny + j) * nx + i;
          if (!inside[id]) {
            phi[id] = -0.45 * h;
            continue;
          }
          insideVoxels += 1;
          const d = depth[id];
          if (d > maxDepthMM) maxDepthMM = d;

          let val: number;
          if (input.mode === 'solid-remesh') {
            val = Math.max(0.15 * h, d);
          } else if (input.mode === 'hollow-shell') {
            val = d <= wall ? Math.min(d + 0.15 * h, wall - d) : wall - d;
          } else {
            // Gyroid core inside protective outer skin
            if (d <= wall * 0.75) {
              val = d + 0.15 * h;
            } else {
              const x = o[0] + i * h;
              const g =
                Math.sin(gyroidK * x) * Math.cos(gyroidK * y) +
                Math.sin(gyroidK * y) * Math.cos(gyroidK * z) +
                Math.sin(gyroidK * z) * Math.cos(gyroidK * x);
              val = (0.42 - Math.abs(g)) * h;
            }
          }
          phi[id] = val;
          if (val > 0) solidVoxels += 1;
          else cavityVoxels += 1;
        }
      }
    }

    const marched = marchingTetrahedra({ o, h, n, phi });
    const sliceK = Math.max(
      1,
      Math.min(nz - 2, Math.round(Math.max(0.1, Math.min(0.9, input.sliceRatio)) * (nz - 1))),
    );
    const sliceCells: VoxelSliceCell[] = [];
    const normDenom = Math.max(1e-6, maxDepthMM);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const id = (sliceK * ny + j) * nx + i;
        const state: VoxelSliceCell['state'] = !inside[id]
          ? 'outside'
          : phi[id] > 0
            ? 'wall'
            : 'cavity';
        sliceCells.push({
          i,
          j,
          state,
          depthNorm: inside[id] ? Math.min(1, depth[id] / normDenom) : 0,
        });
      }
    }

    return {
      valid: true,
      error: null,
      bodyName: preset.bodyName,
      gridDims: n,
      effectivePitchMM: h,
      insideVoxels,
      solidVoxels,
      cavityVoxels,
      maxDepthMM,
      outputTris: Math.floor(marched.indices.length / 3),
      outputVerts: Math.floor(marched.positions.length / 3),
      sliceIndexK: sliceK,
      sliceZMM: o[2] + sliceK * h,
      sliceCells,
      positions: Float64Array.from(marched.positions),
      indices: Uint32Array.from(marched.indices),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      bodyName: preset.bodyName,
      gridDims: [0, 0, 0],
      effectivePitchMM: input.pitchMM,
      insideVoxels: 0,
      solidVoxels: 0,
      cavityVoxels: 0,
      maxDepthMM: 0,
      outputTris: 0,
      outputVerts: 0,
      sliceIndexK: 0,
      sliceZMM: 0,
      sliceCells: [],
      positions: new Float64Array(0),
      indices: new Uint32Array(0),
    };
  }
}

export function buildVoxelSdfStudioDoc(res: VoxelSdfEvalResult): StudioDoc {
  if (!res.valid || res.indices.length < 12) {
    throw new Error(res.error ?? 'No valid Marching-Tetrahedra mesh generated.');
  }
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'mesh',
    name: res.bodyName,
    unit: 'mm',
    positions: Array.from(res.positions),
    indices: Array.from(res.indices),
    representation: 'facets',
    pieces: res.cavityVoxels > 0 ? 2 : 1,
  });
  return {
    ...doc,
    parameters: {
      voxelPitchMM: Number(res.effectivePitchMM.toFixed(2)),
      voxelTris: res.outputTris,
      cavityVoxels: res.cavityVoxels,
    },
  };
}
