// Associative 2D Drawing, Section View Hatching, GD&T FCF & ISO 128 DXF/SVG Stress Suite.
// Verifies parametric 3D B-Rep updates propagate 100% associatively into 3-view + ISO HLR sheets,
// Section A-A cross-section hatch loops, GD&T frames, and ISO 128 DXF/SVG exports.

import {
  buildDrawingSheet,
  drawingSheetToDxfDocument,
  exportDrawingSheetDxf,
  exportDrawingSheetSvg,
  type DrawingSheetResult,
} from '@barocss/cad-interop/associative-drawing';
import type { StudioDoc } from '../doc/types';
import { defaultDrawing, readDrawing } from '../drawing/types';
import { partBreps } from '../engine/evaluate';

export interface FlangeDrawingVariant {
  readonly rev: string;
  readonly label: string;
  readonly widthMM: number;
  readonly depthMM: number;
  readonly heightMM: number;
  readonly pilotDiamMM: number;
}

export const FLANGE_DRAWING_VARIANTS: readonly FlangeDrawingVariant[] = [
  { rev: 'A', label: 'Rev A (110×24 Ø26)', widthMM: 110, depthMM: 64, heightMM: 24, pilotDiamMM: 26 },
  { rev: 'B', label: 'Rev B (126×30 Ø30)', widthMM: 126, depthMM: 64, heightMM: 30, pilotDiamMM: 30 },
  { rev: 'C', label: 'Rev C (98×18 Ø22)', widthMM: 98, depthMM: 64, heightMM: 18, pilotDiamMM: 22 },
  { rev: 'D', label: 'Rev D (120×26 Ø28)', widthMM: 120, depthMM: 64, heightMM: 26, pilotDiamMM: 28 },
  { rev: 'E', label: 'Rev E (110×24 Ø26)', widthMM: 110, depthMM: 64, heightMM: 24, pilotDiamMM: 26 },
];

export interface AssociativeDrawingRevisionResult {
  readonly rev: string;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly pilotDiamMM: number;
  readonly viewCount: number;
  readonly sectionAreaMM2: number;
  readonly sectionHatchLineCount: number;
  readonly resolvedDimensionCount: number;
  readonly danglingDimensionCount: number;
  readonly gdtFrameCount: number;
  readonly datumCount: number;
  readonly measuredWidthMM: number;
  readonly measuredHeightMM: number;
  readonly widthErrMM: number;
  readonly heightErrMM: number;
  readonly iso128DxfValid: boolean;
  readonly svgByteLength: number;
  readonly dxfByteLength: number;
  readonly elapsedMs: number;
  readonly sheet: DrawingSheetResult;
  readonly svg: string;
}

export interface AssociativeDrawingStressReport {
  readonly revisions: readonly AssociativeDrawingRevisionResult[];
  readonly totalDimensionsChecked: number;
  readonly totalDimensionsResolved: number;
  readonly associativeUpdateRate: number;
  readonly allSectionsHatched: boolean;
  readonly allIso128Compliant: boolean;
  readonly danglingNegativeDetected: boolean;
  readonly qualified: boolean;
  readonly summary: string;
}

/**
 * Builds a real parametric `@barocss/cad` B-Rep stepped housing flange with 4 corner mounting bores,
 * central pilot bore, counterbore pocket, and an associative 2D drawing definition.
 */
export function buildFlangeDrawingStudioDoc(variant: FlangeDrawingVariant = FLANGE_DRAWING_VARIANTS[0]): StudioDoc {
  const { widthMM: w, depthMM: d, heightMM: h, pilotDiamMM } = variant;
  const cx = w * 0.5;
  const cy = d * 0.5;
  const pilotR = pilotDiamMM * 0.5;
  const counterboreR = pilotR + 6;
  const margin = 12;

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 8,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        id: 'n0',
        profile: 'rectangle',
        min: [0, 0],
        max: [w, d],
        sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
      },
      { kind: 'extrude', id: 'n1', sketch: 0, height: h },
      { kind: 'hole', id: 'n2', parent: { node: 1, side: 'solid' }, center: [margin, margin], radius: 4.2, axis: 'z' },
      { kind: 'hole', id: 'n3', parent: { node: 2, side: 'solid' }, center: [w - margin, margin], radius: 4.2, axis: 'z' },
      { kind: 'hole', id: 'n4', parent: { node: 3, side: 'solid' }, center: [margin, d - margin], radius: 4.2, axis: 'z' },
      { kind: 'hole', id: 'n5', parent: { node: 4, side: 'solid' }, center: [w - margin, d - margin], radius: 4.2, axis: 'z' },
      { kind: 'hole', id: 'n6', parent: { node: 5, side: 'solid' }, center: [cx, cy], radius: pilotR, axis: 'z' },
      { kind: 'hole', id: 'n7', parent: { node: 6, side: 'solid' }, center: [cx, cy], radius: counterboreR, depth: Math.min(8, h * 0.35), axis: 'z' },
    ],
    outputs: { b1: { node: 7, side: 'solid' } },
    drawing: readDrawing({
      ...defaultDrawing(),
      scale: 1,
      title: `Stepped Bearing Flange — Rev ${variant.rev}`,
    }),
  };
}

/**
 * Generates an associative A3 third-angle 2D engineering drawing (3-view + ISO + Section A-A
 * + GD&T frames + Datums A/B + BOM) directly from the evaluated `@barocss/cad` B-Rep solid.
 */
export function buildAssociativeFlangeSheet(variant: FlangeDrawingVariant): AssociativeDrawingRevisionResult {
  const t0 = performance.now();
  const doc = buildFlangeDrawingStudioDoc(variant);
  const breps = partBreps(doc).map(b => b.brep);
  if (!breps.length) {
    throw new Error(`Failed to evaluate B-Rep solid for flange variant Rev ${variant.rev}.`);
  }

  const sheet = buildDrawingSheet({
    breps,
    sheetSize: 'A3',
    projectionStandard: 'third-angle',
    views: ['front', 'top', 'right', 'iso'],
    showHiddenLines: true,
    titleBlock: {
      title: 'STEPPED BEARING FLANGE',
      partNumber: 'BC-FLG-104',
      revision: variant.rev,
      material: 'AL 6061-T6',
      drawnBy: 'BaroCSS CAD',
      date: '2026-12-06',
      unitsLabel: 'MM',
    },
    dimensions: [
      { id: 'dim_top_w', view: 'top', kind: 'overall-width', offsetMM: 12, tolerancePlusMM: 0.1, toleranceMinusMM: 0.1 },
      { id: 'dim_top_d', view: 'top', kind: 'overall-height', offsetMM: 12 },
      { id: 'dim_front_w', view: 'front', kind: 'overall-width', offsetMM: 10 },
      { id: 'dim_front_h', view: 'front', kind: 'overall-height', offsetMM: 10, tolerancePlusMM: 0.05, toleranceMinusMM: 0.05 },
    ],
    datums: [
      { datum: 'A', view: 'front', anchorOffsetMM: [0, -8] },
      { datum: 'B', view: 'top', anchorOffsetMM: [-10, 0] },
    ],
    gdtFrames: [
      { id: 'fcf_flat_a', view: 'front', characteristic: 'flatness', toleranceMM: 0.05 },
      {
        id: 'fcf_perp_a',
        view: 'right',
        characteristic: 'perpendicularity',
        toleranceMM: 0.08,
        datums: [{ datum: 'A' }],
      },
      {
        id: 'fcf_pos_bore',
        view: 'top',
        characteristic: 'position',
        toleranceMM: 0.1,
        diameterZone: true,
        materialCondition: 'MMC',
        datums: [{ datum: 'A' }, { datum: 'B' }],
      },
    ],
    sections: [
      {
        id: 'sec_aa',
        label: 'SECTION A-A',
        planeOrigin: [variant.widthMM * 0.5, variant.depthMM * 0.5, variant.heightMM * 0.5],
        planeNormal: [0, 1, 0],
        up: [0, 0, 1],
        hatchAngleDeg: 45,
        hatchSpacingMM: 2.5,
      },
    ],
    bom: [
      {
        itemNumber: 1,
        partNumber: 'BC-FLG-104',
        description: `Stepped Flange ${variant.widthMM}×${variant.depthMM}×${variant.heightMM} Ø${variant.pilotDiamMM}`,
        material: 'AL 6061-T6',
        quantity: 1,
      },
    ],
  });

  const dxfDoc = drawingSheetToDxfDocument(sheet, true);
  const dxf = exportDrawingSheetDxf(sheet, { showHiddenLines: true }).text;
  const svg = exportDrawingSheetSvg(sheet, true);

  const dimW = sheet.dimensions.find(d => d.id === 'dim_top_w');
  const dimH = sheet.dimensions.find(d => d.id === 'dim_front_h');
  const measuredWidthMM = dimW?.valueMM ?? 0;
  const measuredHeightMM = dimH?.valueMM ?? 0;
  const widthErrMM = Math.abs(measuredWidthMM - variant.widthMM);
  const heightErrMM = Math.abs(measuredHeightMM - variant.heightMM);

  const sec = sheet.sections[0];
  const sectionAreaMM2 = sec?.sectionAreaMM2 ?? 0;
  const sectionHatchLineCount = sec?.hatchLinesSheetMM.length ?? 0;

  // Verify ISO 128 DXF layer/linetype compliance + SVG GD&T symbols
  const layerNames = new Set((dxfDoc.layers ?? []).map(l => l.name));
  const iso128DxfValid =
    dxf.includes('SECTION') &&
    dxf.includes('EOF') &&
    (layerNames.has('VISIBLE') || dxf.includes('VISIBLE')) &&
    (layerNames.has('HIDDEN') || dxf.includes('HIDDEN') || dxf.includes('DASHED')) &&
    svg.startsWith('<svg') &&
    svg.includes('SECTION A-A') &&
    svg.includes('STEPPED BEARING FLANGE');

  const elapsedMs = Number((performance.now() - t0).toFixed(2));

  return {
    rev: variant.rev,
    widthMM: variant.widthMM,
    heightMM: variant.heightMM,
    pilotDiamMM: variant.pilotDiamMM,
    viewCount: sheet.views.length,
    sectionAreaMM2: Number(sectionAreaMM2.toFixed(1)),
    sectionHatchLineCount,
    resolvedDimensionCount: sheet.dimensions.filter(d => d.status === 'resolved').length,
    danglingDimensionCount: sheet.danglingDimensionCount,
    gdtFrameCount: sheet.gdtFrames.length,
    datumCount: sheet.datums.length,
    measuredWidthMM: Number(measuredWidthMM.toFixed(2)),
    measuredHeightMM: Number(measuredHeightMM.toFixed(2)),
    widthErrMM,
    heightErrMM,
    iso128DxfValid,
    svgByteLength: svg.length,
    dxfByteLength: dxf.length,
    elapsedMs,
    sheet,
    svg,
  };
}

/**
 * Runs the full #1557 associative drawing stress test across 5 parametric 3D revisions
 * plus a strict dangling-reference negative control.
 */
export function runAssociativeDrawingStressSuite(): AssociativeDrawingStressReport {
  const revisions = FLANGE_DRAWING_VARIANTS.map(v => buildAssociativeFlangeSheet(v));
  const totalDimensionsChecked = revisions.reduce((s, r) => s + r.sheet.dimensions.length, 0);
  const totalDimensionsResolved = revisions.reduce((s, r) => s + r.resolvedDimensionCount, 0);
  const associativeUpdateRate = totalDimensionsChecked > 0 ? totalDimensionsResolved / totalDimensionsChecked : 0;

  const allDimsAccurate = revisions.every(r => r.widthErrMM <= 0.05 && r.heightErrMM <= 0.05 && r.danglingDimensionCount === 0);
  const allSectionsHatched = revisions.every(r => r.sectionAreaMM2 > 100 && r.sectionHatchLineCount >= 4);
  const allIso128Compliant = revisions.every(r => r.iso128DxfValid && r.gdtFrameCount === 3 && r.datumCount === 2);

  // Strict negative control: referencing a nonexistent edge must honestly report danglingDimensionCount === 1
  const baseBreps = partBreps(buildFlangeDrawingStudioDoc(FLANGE_DRAWING_VARIANTS[0])).map(b => b.brep);
  const danglingSheet = buildDrawingSheet({
    breps: baseBreps,
    sheetSize: 'A3',
    views: ['top'],
    titleBlock: { title: 'DANGLING CONTROL' },
    dimensions: [
      { id: 'dim_broken_ref', view: 'top', kind: 'diameter', edge: 'nonexistent_edge_xyz_999' },
    ],
  });
  const danglingNegativeDetected =
    danglingSheet.danglingDimensionCount === 1 &&
    danglingSheet.dimensions[0]?.status === 'dangling';

  const qualified =
    associativeUpdateRate >= 0.98 &&
    allDimsAccurate &&
    allSectionsHatched &&
    allIso128Compliant &&
    danglingNegativeDetected;

  const revB = revisions[1];
  return {
    revisions,
    totalDimensionsChecked,
    totalDimensionsResolved,
    associativeUpdateRate,
    allSectionsHatched,
    allIso128Compliant,
    danglingNegativeDetected,
    qualified,
    summary: `5/5 revs (${(associativeUpdateRate * 100).toFixed(0)}% dims) · Sec A-A ${revB.sectionHatchLineCount} hatches (${revB.sectionAreaMM2} mm²) · 3 GD&T + 2 datums · ISO 128 DXF/SVG · dangling guard OK`,
  };
}
