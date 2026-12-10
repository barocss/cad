import {
  brepFromPrismatic,
  prismaticFromProfile,
  tessellateBrep,
  type Brep,
} from '@barocss/cad';
import {
  extractLoftSectionsFromMesh,
  reverseEngineerMeshToCad,
  runHybridReverseEngineeringSuite,
  type HybridReverseEngineeringResult,
  type HybridReverseEngineeringSuiteReport,
  type MultiSliceSectionExtraction,
} from '@barocss/cad-interop/hybrid-reverse-engineering';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';

export type HybridScanPresetId =
  | 'damaged-block'
  | 'cylindrical-roller'
  | 'hybrid-bore-mount'
  | 'active-doc';

export interface HybridScanPreset {
  readonly id: HybridScanPresetId;
  readonly label: string;
  readonly stepName: string;
  readonly summary: string;
}

export const HYBRID_SCAN_PRESETS: readonly HybridScanPreset[] = [
  {
    id: 'damaged-block',
    label: 'Damaged Scan Block (Hole + Flipped Tri)',
    stepName: 'RepairedScanBlock',
    summary: '80×50×30 mm scan with missing face & inverted winding → exact 6-plane B-rep',
  },
  {
    id: 'cylindrical-roller',
    label: 'Scanned Cylindrical Roller (Ø48 × 52 mm)',
    stepName: 'ScannedRoller',
    summary: 'Tessellated roller scan → analytic cylinder + 2 planar end caps + circular slices',
  },
  {
    id: 'hybrid-bore-mount',
    label: 'Hybrid Scan + Machined Ø20 Bore Boolean',
    stepName: 'HybridScannedMount',
    summary: 'Repaired 72×48×22 mm scan + precision cylindrical through-bore Boolean',
  },
  {
    id: 'active-doc',
    label: 'Active Studio 3D Model (Live Mesh→B-Rep)',
    stepName: 'ActiveStudioReconstructed',
    summary: 'Re-recognizes analytic primitives & Z-slices from the live active 3D model',
  },
];

export const HYBRID_REVERSE_DEFAULTS = {
  presetId: 'damaged-block' as HybridScanPresetId,
  autoRepair: true,
  maxTriangles: 600,
  sliceCount: 3,
} as const;

export interface HybridReverseEngOptions {
  readonly presetId: HybridScanPresetId;
  readonly autoRepair: boolean;
  readonly maxTriangles: number;
  readonly sliceCount: number;
}

export interface HybridReverseEngEvaluation {
  readonly preset: HybridScanPreset;
  readonly sourceKind: 'preset' | 'active-doc';
  readonly reconstruction: HybridReverseEngineeringResult;
  readonly slices: MultiSliceSectionExtraction;
  readonly sliceSummarySvg: string;
  readonly stepPreviewSnippet: string;
}

export function getHybridScanPreset(id: HybridScanPresetId): HybridScanPreset {
  return HYBRID_SCAN_PRESETS.find(p => p.id === id) ?? HYBRID_SCAN_PRESETS[0];
}

function buildBrokenScanBoxMesh(w: number, d: number, h: number): {
  positions: Float64Array;
  indices: Uint32Array;
} {
  const positions = Float64Array.from([
    0, 0, 0,
    w, 0, 0,
    w, d, 0,
    0, d, 0,
    0, 0, h,
    w, 0, h,
    w, d, h,
    0, d, h,
  ]);
  // Drop one top triangle (creates boundary hole) and flip one side triangle winding
  const indices = Uint32Array.from([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, // missing (4, 6, 7) -> hole!
    0, 5, 1, 0, 5, 4, // (0,5,1) flipped winding!
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    3, 0, 4, 3, 4, 7,
  ]);
  return { positions, indices };
}

function buildCylinderBrep(
  cx: number,
  cy: number,
  z0: number,
  radius: number,
  height: number,
  id: string,
): Brep {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [cx + radius, cy], center: [cx, cy], direction: 'ccw' },
        { kind: 'arc', start: [cx - radius, cy], center: [cx, cy], direction: 'ccw' },
      ],
      height,
      from: z0,
      tag: id,
    }),
    { id },
  );
}

function extractActiveDocMesh(doc: StudioDoc): {
  positions: Float64Array;
  indices: Uint32Array;
} | null {
  try {
    const ev = evaluateDoc(doc, 0);
    if (!ev.ok) return null;
    const body = ev.bodies.find(b => b.mesh.positions.length >= 9 && b.mesh.indices.length >= 3);
    if (!body) return null;
    return {
      positions: Float64Array.from(body.mesh.positions),
      indices: Uint32Array.from(body.mesh.indices),
    };
  } catch {
    return null;
  }
}

function computeZBounds(positions: ArrayLike<number>): readonly [number, number] {
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    const z = positions[i];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ) || maxZ <= minZ) {
    return [0, 30];
  }
  return [minZ, maxZ];
}

export function buildMultiSliceSvg(
  slices: MultiSliceSectionExtraction,
  maxDevMM: number,
): string {
  const n = Math.max(1, slices.slices.length);
  const rowH = Math.min(24, Math.floor(72 / n));
  const rows: string[] = [];

  slices.slices.forEach((s, idx) => {
    const y = 24 + idx * rowH;
    const statusColor = s.ok ? '#38bdf8' : '#ef4444';
    const primitiveText = s.ok
      ? `${s.loopCount} loop · ${s.lineCount}L ${s.arcCount}A ${s.circleCount}C`
      : 'no closed section';
    const barW = s.ok ? Math.min(120, 28 + (s.lineCount + s.arcCount + s.circleCount) * 14) : 16;
    rows.push(
      `<text x="12" y="${y + 11}" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="8.4">Z=${s.z.toFixed(1)}</text>` +
      `<rect x="64" y="${y + 2}" width="${barW}" height="10" rx="2" fill="${statusColor}" opacity="0.82" />` +
      `<text x="288" y="${y + 11}" text-anchor="end" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8.2">${primitiveText}</text>`,
    );
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 106" width="300" height="106">
  <rect x="0" y="0" width="300" height="106" rx="4" fill="#14171c" />
  <text x="12" y="14" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="9">Multi-Slice Section Fit · Max Dev ${maxDevMM.toFixed(3)} mm</text>
  ${rows.join('')}
</svg>`;
}

export function evaluateHybridReverseEng(
  doc: StudioDoc,
  options: HybridReverseEngOptions,
): HybridReverseEngEvaluation {
  const preset = getHybridScanPreset(options.presetId);
  let positions: Float64Array;
  let indices: Uint32Array;
  let sourceKind: 'preset' | 'active-doc' = 'preset';
  let precisionOps: { readonly kind: 'difference'; readonly tool: Brep; readonly id: string }[] | undefined;

  if (options.presetId === 'active-doc') {
    const active = extractActiveDocMesh(doc);
    if (active) {
      positions = active.positions;
      indices = active.indices;
      sourceKind = 'active-doc';
    } else {
      const fallback = buildBrokenScanBoxMesh(80, 50, 30);
      positions = fallback.positions;
      indices = fallback.indices;
    }
  } else if (options.presetId === 'cylindrical-roller') {
    const cyl = buildCylinderBrep(0, 0, 0, 24, 52, 'scan_cyl_src');
    const tess = tessellateBrep(cyl, { segmentsPerQuarter: 12 });
    positions = Float64Array.from(tess.positions);
    indices = Uint32Array.from(tess.indices);
  } else if (options.presetId === 'hybrid-bore-mount') {
    const block = buildBrokenScanBoxMesh(72, 48, 22);
    positions = block.positions;
    indices = block.indices;
    precisionOps = [
      {
        kind: 'difference',
        tool: buildCylinderBrep(36, 24, -4, 10, 30, 'precision_bore'),
        id: 'bore_cut',
      },
    ];
  } else {
    const block = buildBrokenScanBoxMesh(80, 50, 30);
    positions = block.positions;
    indices = block.indices;
  }

  const reconstruction = reverseEngineerMeshToCad(
    { kind: 'soup', positions, indices },
    {
      id: `rev_${preset.id.replace(/-/g, '_')}`,
      autoRepair: options.autoRepair,
      maxTriangles: Math.max(100, Math.round(options.maxTriangles)),
      precisionOps,
      exportStep: true,
      stepName: preset.stepName,
    },
  );

  const [minZ, maxZ] = computeZBounds(reconstruction.positions);
  const count = Math.max(2, Math.min(4, Math.round(options.sliceCount)));
  const zOffsets: number[] = [];
  for (let i = 1; i <= count; i++) {
    zOffsets.push(Number((minZ + ((maxZ - minZ) * i) / (count + 1)).toFixed(2)));
  }

  const slices = extractLoftSectionsFromMesh(
    reconstruction.positions,
    reconstruction.indices,
    zOffsets,
  );

  const stepLines = (reconstruction.stepText ?? '').split('\n');
  const stepPreviewSnippet = stepLines.slice(0, 4).join(' ').slice(0, 120);

  return {
    preset,
    sourceKind,
    reconstruction,
    slices,
    sliceSummarySvg: buildMultiSliceSvg(slices, reconstruction.report.maxDeviationMM),
    stepPreviewSnippet,
  };
}

export function buildHybridReconstructedDoc(
  evalRes: HybridReverseEngEvaluation,
): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'base-feature',
    name: evalRes.preset.stepName,
    brep: evalRes.reconstruction.brep,
    units: 'mm',
  });
  return {
    ...doc,
    parameters: {
      reconstructedFaces: evalRes.reconstruction.brep.faces.length,
      reconstructedAnalyticFaces: evalRes.reconstruction.report.recognition.analyticFaces,
      reconstructedMaxDevMM: Number(evalRes.reconstruction.report.maxDeviationMM.toFixed(4)),
    },
  };
}

export function runHybridReverseEngSuite(): HybridReverseEngineeringSuiteReport {
  return runHybridReverseEngineeringSuite();
}
