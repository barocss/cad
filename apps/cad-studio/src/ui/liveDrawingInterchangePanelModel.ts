import {
  brepFromPrismatic,
  encodeBinaryStl,
  exportStep,
  prismaticFromProfile,
  tessellateBrep,
  type Brep,
} from '@barocss/cad';
import {
  buildDrawingSheet,
  exportDrawingSheetDxf,
  exportDrawingSheetSvg,
  type DrawingProjectionStandard,
  type DrawingSheetResult,
  type DrawingSheetSizeId,
  type DrawingViewKind,
} from '@barocss/cad-interop/associative-drawing';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export interface SheetSizeOption {
  readonly id: DrawingSheetSizeId;
  readonly label: string;
}

export const DRAWING_SHEET_SIZE_OPTIONS: readonly SheetSizeOption[] = [
  { id: 'A4', label: 'ISO A4 (297 × 210 mm)' },
  { id: 'A3', label: 'ISO A3 (420 × 297 mm)' },
  { id: 'A2', label: 'ISO A2 (594 × 420 mm)' },
  { id: 'ANSI-A', label: 'ANSI A (279 × 216 mm)' },
  { id: 'ANSI-B', label: 'ANSI B (432 × 279 mm)' },
];

export const PROJECTION_STANDARD_OPTIONS: readonly {
  readonly id: DrawingProjectionStandard;
  readonly label: string;
}[] = [
  { id: 'third-angle', label: 'Third Angle (ASME Y14.3)' },
  { id: 'first-angle', label: 'First Angle (ISO 128)' },
];

export const LIVE_DRAWING_VIEWS: readonly DrawingViewKind[] = ['front', 'top', 'right', 'iso'];

export const LIVE_DRAWING_DEFAULTS = {
  sheetSize: 'A3' as DrawingSheetSizeId,
  projectionStandard: 'third-angle' as DrawingProjectionStandard,
  showHiddenLines: true,
} as const;

export interface LiveDrawingInterchangeOptions {
  readonly sheetSize: DrawingSheetSizeId;
  readonly projectionStandard: DrawingProjectionStandard;
  readonly showHiddenLines: boolean;
}

export interface LiveInterchangeFormatRow {
  readonly format: 'STEP AP214' | 'AutoCAD DXF' | 'Binary STL';
  readonly fidelity: 'Exact B-Rep' | '2D Projected' | 'Mesh Facets';
  readonly bytes: number;
  readonly detail: string;
}

export interface LiveDrawingInterchangeResult {
  readonly sourceKind: 'active-doc' | 'fallback-bracket';
  readonly bodyCount: number;
  readonly faceCount: number;
  readonly triangleCount: number;
  readonly sheet: DrawingSheetResult;
  readonly sheetSvg: string;
  readonly dxfText: string;
  readonly dxfEntityCount: number;
  readonly stepText: string;
  readonly stlBytes: Uint8Array;
  readonly interchangeRows: readonly LiveInterchangeFormatRow[];
  readonly elapsedMs: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function buildFallbackBracketBrep(): Brep {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [70, 0] },
        { kind: 'line', start: [70, 14] },
        { kind: 'line', start: [16, 14] },
        { kind: 'line', start: [16, 48] },
        { kind: 'line', start: [0, 48] },
      ],
      height: 12,
      from: 0,
      tag: 'fallback_bracket',
    }),
    { id: 'fallback_bracket' },
  );
}

export function evaluateLiveDocDrawingAndInterchange(
  doc: StudioDoc,
  options: LiveDrawingInterchangeOptions,
): LiveDrawingInterchangeResult {
  const t0 = nowMs();
  const breps: Brep[] = [];
  let meshPositions: ArrayLike<number> | null = null;
  let meshIndices: ArrayLike<number> | null = null;
  let sourceKind: 'active-doc' | 'fallback-bracket' = 'fallback-bracket';

  try {
    if (doc.nodes.length > 0) {
      const snap = snapshotOf(doc);
      for (const out of Object.values(snap.outputs)) {
        if (out?.brep && out.brep.faces.length > 0) {
          breps.push(out.brep);
        }
      }
      if (breps.length > 0) {
        sourceKind = 'active-doc';
      }
    }
  } catch {
    // Fallback below
  }

  if (breps.length === 0) {
    const fallback = buildFallbackBracketBrep();
    breps.push(fallback);
  }
  const tess = tessellateBrep(breps[0], { segmentsPerQuarter: 8 });
  meshPositions = tess.positions;
  meshIndices = tess.indices;

  const faceCount = breps.reduce((sum, b) => sum + b.faces.length, 0);
  const triangleCount = Math.floor(meshIndices.length / 3);
  const partTitle = sourceKind === 'active-doc' ? 'Active Studio Part' : 'Fallback L-Bracket';

  const sheet = buildDrawingSheet({
    breps,
    sheetSize: options.sheetSize,
    projectionStandard: options.projectionStandard,
    views: LIVE_DRAWING_VIEWS,
    showHiddenLines: options.showHiddenLines,
    titleBlock: {
      title: partTitle,
      partNumber: `BC-${breps.length}B-${faceCount}F`,
      revision: 'A',
      material: 'AL 6061-T6',
      drawnBy: 'BaroCAD Studio',
      unitsLabel: 'MM',
    },
    dimensions: [
      { id: 'overall-w', view: 'front', kind: 'overall-width', offsetMM: 8 },
      { id: 'overall-h', view: 'front', kind: 'overall-height', offsetMM: 8 },
    ],
  });

  const sheetSvg = exportDrawingSheetSvg(sheet, options.showHiddenLines);
  const dxfRes = exportDrawingSheetDxf(sheet, { showHiddenLines: options.showHiddenLines });
  const stepText = exportStep(breps, { name: partTitle });
  const stlBytes = encodeBinaryStl(meshPositions, meshIndices, partTitle);

  const dxfEntityCount = Object.values(dxfRes.report.modelSpace).reduce((sum, n) => sum + n, 0);
  const dxfBytes = dxfRes.bytes.byteLength;
  const stepBytes = new TextEncoder().encode(stepText).length;

  const interchangeRows: readonly LiveInterchangeFormatRow[] = [
    {
      format: 'STEP AP214',
      fidelity: 'Exact B-Rep',
      bytes: stepBytes,
      detail: `${faceCount} analytic faces`,
    },
    {
      format: 'AutoCAD DXF',
      fidelity: '2D Projected',
      bytes: dxfBytes,
      detail: `${dxfEntityCount} entities · ${sheet.scaleLabel}`,
    },
    {
      format: 'Binary STL',
      fidelity: 'Mesh Facets',
      bytes: stlBytes.byteLength,
      detail: `${triangleCount} tris`,
    },
  ];

  return {
    sourceKind,
    bodyCount: breps.length,
    faceCount,
    triangleCount,
    sheet,
    sheetSvg,
    dxfText: dxfRes.text,
    dxfEntityCount,
    stepText,
    stlBytes,
    interchangeRows,
    elapsedMs: Number((nowMs() - t0).toFixed(1)),
  };
}
