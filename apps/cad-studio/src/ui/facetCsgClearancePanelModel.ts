import {
  extrudeProfileWithHoles,
  facetBoolean,
  facetBrepFromTriangles,
  isFacetFace,
  meshClearance,
  meshDistance,
  tessellateBrep,
  transformBrep,
  type AnalyticBooleanOperation,
  type Brep,
  type MeshClearance,
} from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type FacetCsgPresetId =
  | 'mesh-block-cyl-bore'
  | 'mesh-housing-boss'
  | 'mesh-block-clearance-gap';

export interface FacetCsgPresetMeta {
  readonly id: FacetCsgPresetId;
  readonly label: string;
  readonly bodyName: string;
  readonly defaultOp: AnalyticBooleanOperation;
  readonly defaultToolOffsetXMM: number;
  readonly defaultToolRadiusMM: number;
}

export const FACET_CSG_PRESETS: readonly FacetCsgPresetMeta[] = [
  {
    id: 'mesh-block-cyl-bore',
    label: 'Mesh Block − Analytic Bore (Convergent)',
    bodyName: 'Facet_Block_Bore',
    defaultOp: 'difference',
    defaultToolOffsetXMM: 22,
    defaultToolRadiusMM: 9,
  },
  {
    id: 'mesh-housing-boss',
    label: 'Mesh Housing + Analytic Boss (Union)',
    bodyName: 'Facet_Housing_Boss',
    defaultOp: 'union',
    defaultToolOffsetXMM: 34,
    defaultToolRadiusMM: 10,
  },
  {
    id: 'mesh-block-clearance-gap',
    label: 'Mesh vs Tool Clearance Audit (Non-Contact)',
    bodyName: 'Facet_Clearance_Pair',
    defaultOp: 'union',
    defaultToolOffsetXMM: 56,
    defaultToolRadiusMM: 8,
  },
];

export const FACET_CSG_OP_OPTIONS: readonly {
  readonly value: AnalyticBooleanOperation;
  readonly label: string;
}[] = [
  { value: 'difference', label: 'Difference (Cut Analytic Tool)' },
  { value: 'union', label: 'Union (Merge Analytic Tool)' },
  { value: 'intersection', label: 'Intersection (Overlap Volume)' },
];

export interface FacetCsgInput {
  readonly presetId: FacetCsgPresetId;
  readonly op: AnalyticBooleanOperation;
  readonly toolOffsetXMM: number;
  readonly toolRadiusMM: number;
}

export const FACET_CSG_DEFAULTS: FacetCsgInput = {
  presetId: 'mesh-block-cyl-bore',
  op: 'difference',
  toolOffsetXMM: 22,
  toolRadiusMM: 9,
};

const IDENTITY_3X3: readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export interface FacetCsgEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly bodyName: string;
  readonly overlapping: boolean;
  readonly clearance: MeshClearance;
  readonly hausdorffMM: number;
  readonly rmsMM: number;
  readonly resultBrep: Brep | null;
  readonly totalFaces: number;
  readonly facetFaces: number;
  readonly exactAnalyticFaces: number;
  readonly meshBoundsX: readonly [number, number];
  readonly meshBoundsY: readonly [number, number];
  readonly toolCenterXY: readonly [number, number];
  readonly toolRadiusMM: number;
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

export function getFacetCsgPreset(id: FacetCsgPresetId): FacetCsgPresetMeta {
  return FACET_CSG_PRESETS.find((p) => p.id === id) ?? FACET_CSG_PRESETS[0];
}

export function evaluateFacetCsg(input: FacetCsgInput): FacetCsgEvalResult {
  const preset = getFacetCsgPreset(input.presetId);
  const blockW = 44;
  const blockD = 30;
  const blockH = 18;
  const toolR = Math.max(3, Math.min(14, input.toolRadiusMM));
  const toolX = Math.max(-10, Math.min(72, input.toolOffsetXMM));
  const toolY = blockD * 0.5;

  try {
    // 1. Build closed facet-mesh base body A (from tessellated box)
    const rawBox = makeBox(blockW, blockD, blockH, 'facet_base_src');
    const tessA = tessellateBrep(rawBox, { segmentsPerQuarter: 8 });
    const facetA = facetBrepFromTriangles(tessA.positions, tessA.indices, {
      id: 'facet_mesh_a',
    });

    // 2. Build exact analytic cylinder tool B positioned at (toolX, toolY)
    const rawCyl = makeCylinder(toolR, blockH + 10, 'analytic_tool_b');
    const toolB = transformBrep(rawCyl, {
      matrix: IDENTITY_3X3,
      offset: [toolX, toolY, -5],
    });
    const tessB = tessellateBrep(toolB, { segmentsPerQuarter: 12 });

    // 3. Exact BVH dual-descent clearance between Mesh A and Tool B
    const clearance = meshClearance(
      tessA.positions,
      tessA.indices,
      tessB.positions,
      tessB.indices,
    );
    const overlapping = clearance.distance < 1e-4;

    // 4. Symmetric Hausdorff & RMS distance (between A and Boolean result if overlapping, else A vs B)
    let resultBrep: Brep | null = null;
    let totalFaces = facetA.faces.length;
    let facetFaces = facetA.faces.filter(isFacetFace).length;
    let exactAnalyticFaces = totalFaces - facetFaces;

    if (overlapping) {
      resultBrep = facetBoolean(facetA, toolB, input.op, {
        id: preset.bodyName,
        segmentsPerQuarter: 16,
      });
      totalFaces = resultBrep.faces.length;
      facetFaces = resultBrep.faces.filter(isFacetFace).length;
      exactAnalyticFaces = totalFaces - facetFaces;
    }

    const compareMesh = resultBrep
      ? tessellateBrep(resultBrep, { segmentsPerQuarter: 12 })
      : tessB;
    const dAB = meshDistance(
      tessA.positions,
      tessA.indices,
      compareMesh.positions,
      compareMesh.indices,
    );
    const dBA = meshDistance(
      compareMesh.positions,
      compareMesh.indices,
      tessA.positions,
      tessA.indices,
    );
    const hausdorffMM = Math.max(dAB.max, dBA.max);
    const totalSamples = Math.max(1, dAB.samples + dBA.samples);
    const rmsMM = Math.sqrt((dAB.sumSq + dBA.sumSq) / totalSamples);

    return {
      valid: true,
      error: null,
      bodyName: preset.bodyName,
      overlapping,
      clearance,
      hausdorffMM,
      rmsMM,
      resultBrep,
      totalFaces,
      facetFaces,
      exactAnalyticFaces,
      meshBoundsX: [0, blockW],
      meshBoundsY: [0, blockD],
      toolCenterXY: [toolX, toolY],
      toolRadiusMM: toolR,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      bodyName: preset.bodyName,
      overlapping: false,
      clearance: {
        distance: Infinity,
        pointA: null,
        pointB: null,
        triangleA: -1,
        triangleB: -1,
      },
      hausdorffMM: 0,
      rmsMM: 0,
      resultBrep: null,
      totalFaces: 0,
      facetFaces: 0,
      exactAnalyticFaces: 0,
      meshBoundsX: [0, blockW],
      meshBoundsY: [0, blockD],
      toolCenterXY: [toolX, toolY],
      toolRadiusMM: toolR,
    };
  }
}

export function buildFacetCsgStudioDoc(res: FacetCsgEvalResult): StudioDoc {
  if (!res.valid || !res.resultBrep) {
    throw new Error(
      res.error ??
        'Tool B does not intersect Mesh A; move Tool X closer to run facetBoolean.',
    );
  }
  const tess = tessellateBrep(res.resultBrep, { segmentsPerQuarter: 20 });
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'mesh',
    name: res.bodyName,
    unit: 'mm',
    positions: Array.from(tess.positions),
    indices: Array.from(tess.indices),
    representation: 'facets',
  });
  return {
    ...doc,
    parameters: {
      facetFaces: res.facetFaces,
      exactAnalyticFaces: res.exactAnalyticFaces,
      hausdorffMM: Number(res.hausdorffMM.toFixed(3)),
    },
  };
}
