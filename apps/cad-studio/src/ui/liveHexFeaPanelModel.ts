import {
  generateHexBoxFeaMesh,
  renderFeaStressHeatmapSvg,
  selectFeaNodesOnPlane,
  solveStructuralFea3D,
  voxelizeBrepToHexFeaMesh,
  type FeaMaterialId,
  type FeaMesh3D,
  type FeaSolveResult,
} from '@barocss/cad-cae/fea';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type LiveFeaSourceId = 'active-doc-brep' | 'cantilever-beam' | 'mounting-lug-block';

export const LIVE_FEA_SOURCES: readonly {
  readonly id: LiveFeaSourceId;
  readonly label: string;
  readonly defaultLoadN: number;
}[] = [
  { id: 'active-doc-brep', label: 'Active Viewport Solid (Voxel H8)', defaultLoadN: 500 },
  { id: 'cantilever-beam', label: 'Cantilever Beam (80×20×12 mm)', defaultLoadN: 800 },
  { id: 'mounting-lug-block', label: 'Thick Gusset Block (60×30×20 mm)', defaultLoadN: 1500 },
];

export const LIVE_FEA_MATERIALS: readonly {
  readonly value: FeaMaterialId;
  readonly label: string;
}[] = [
  { value: 'aluminum-6061', label: 'Al 6061-T6 (68.9 GPa)' },
  { value: 'steel-a36', label: 'Steel A36 (200 GPa)' },
  { value: 'stainless-304', label: 'Stainless 304 (193 GPa)' },
  { value: 'titanium-ti6al4v', label: 'Ti-6Al-4V (114 GPa)' },
  { value: 'abs', label: 'ABS Polymer (2.3 GPa)' },
];

export interface LiveHexFeaInput {
  readonly sourceId: LiveFeaSourceId;
  readonly material: FeaMaterialId;
  readonly loadZNewtons: number;
  readonly voxelResolution: number;
  readonly view: 'iso' | 'xz';
}

export const LIVE_HEX_FEA_DEFAULTS: LiveHexFeaInput = {
  sourceId: 'active-doc-brep',
  material: 'aluminum-6061',
  loadZNewtons: 500,
  voxelResolution: 6,
  view: 'iso',
};

export interface LiveHexFeaEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sourceMode: 'voxelized-brep' | 'parametric-box';
  readonly nodeCount: number;
  readonly elementCount: number;
  readonly fixedNodes: number;
  readonly loadedNodes: number;
  readonly result: FeaSolveResult | null;
  readonly heatmapSvg: string;
}

const CANTILEVER_BOUNDS: readonly [readonly [number, number, number], readonly [number, number, number]] = [
  [0, 0, 0],
  [80, 20, 12],
];

const GUSSET_BOUNDS: readonly [readonly [number, number, number], readonly [number, number, number]] = [
  [0, 0, 0],
  [60, 30, 20],
];

function buildFeaMesh(
  doc: StudioDoc,
  sourceId: LiveFeaSourceId,
  res: number,
): {
  readonly mesh: FeaMesh3D;
  readonly minX: number;
  readonly maxX: number;
  readonly sourceMode: 'voxelized-brep' | 'parametric-box';
} {
  const clampedRes = Math.max(3, Math.min(8, Math.round(res)));
  if (sourceId === 'active-doc-brep') {
    try {
      const snap = snapshotOf(doc);
      for (const out of Object.values(snap.outputs)) {
        if (!out.brep || out.brep.faces.length === 0) continue;
        // Compute rough span to pick a crisp, fast target voxel size (~60..160 H8 elements)
        const boxEst = voxelizeBrepToHexFeaMesh(out.brep, 8);
        if (boxEst.mesh.elementCount >= 4 && boxEst.mesh.elementCount <= 300) {
          let minX = Infinity;
          let maxX = -Infinity;
          for (let i = 0; i < boxEst.mesh.nodeCount; i++) {
            const x = boxEst.mesh.nodes[i * 3];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
          if (maxX > minX + 1e-3) {
            return {
              mesh: boxEst.mesh,
              minX,
              maxX,
              sourceMode: 'voxelized-brep',
            };
          }
        }
      }
    } catch {
      // fall back to parametric box
    }
  }

  const bounds =
    sourceId === 'mounting-lug-block' ? GUSSET_BOUNDS : CANTILEVER_BOUNDS;
  const box = generateHexBoxFeaMesh(bounds, [
    clampedRes,
    Math.max(2, Math.round(clampedRes * 0.5)),
    Math.max(2, Math.round(clampedRes * 0.4)),
  ]);
  return {
    mesh: box.mesh,
    minX: bounds[0][0],
    maxX: bounds[1][0],
    sourceMode: 'parametric-box',
  };
}

export function evaluateLiveHexFea(
  doc: StudioDoc,
  input: LiveHexFeaInput,
): LiveHexFeaEvalResult {
  const forceN = Math.max(10, Math.min(50_000, input.loadZNewtons));
  try {
    const { mesh, minX, maxX, sourceMode } = buildFeaMesh(
      doc,
      input.sourceId,
      input.voxelResolution,
    );
    const tol = Math.max(0.5, (maxX - minX) * 0.04);
    const fixedIdx = selectFeaNodesOnPlane(mesh, [minX, 0, 0], [1, 0, 0], tol);
    const loadedIdx = selectFeaNodesOnPlane(mesh, [maxX, 0, 0], [1, 0, 0], tol);

    if (fixedIdx.length === 0 || loadedIdx.length === 0) {
      throw new Error('Could not bind clamped/loaded faces on FEA mesh.');
    }

    const perNodeFz = -forceN / loadedIdx.length;
    const result = solveStructuralFea3D({
      mesh,
      material: input.material,
      constraints: fixedIdx.map((nodeIndex) => ({
        nodeIndex,
        fixX: true,
        fixY: true,
        fixZ: true,
      })),
      loads: loadedIdx.map((nodeIndex) => ({
        nodeIndex,
        forceN: [0, 0, perNodeFz],
      })),
      formulation: 'sri',
      maxIterations: 4000,
    });

    const heatmapSvg = renderFeaStressHeatmapSvg(mesh, result, {
      title: `HEX8 FEA · SF ${result.minSafetyFactor.toFixed(2)}`,
      view: input.view,
    });

    return {
      valid: true,
      error: null,
      sourceMode,
      nodeCount: mesh.nodeCount,
      elementCount: mesh.elementCount,
      fixedNodes: fixedIdx.length,
      loadedNodes: loadedIdx.length,
      result,
      heatmapSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceMode: 'parametric-box',
      nodeCount: 0,
      elementCount: 0,
      fixedNodes: 0,
      loadedNodes: 0,
      result: null,
      heatmapSvg: '',
    };
  }
}
