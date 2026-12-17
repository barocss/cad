// Parametric Vise Soft-Jaw & CNC Setup Sheet generator.
// Bridges `workholding-fixture.ts` (`synthesizeSoftJawPocket`) into a standard 6-inch vise
// soft-jaw specification with corner cutter-relief dogbones, stock stop pin, and a
// self-contained printable HTML CNC setup sheet (ready for browser Print-to-PDF).

import {
  synthesizeSoftJawPocket,
  type FixVec2,
  type FixVec3,
  type SoftJawSynthesisResult,
} from '../analysis/workholding-fixture.js';
import type { CamPostDialect } from './post-processor.js';

export const SOFT_JAW_SETUP_SHEET_SCHEMA = 'barocss-cnc-setup-sheet-v1' as const;

export const STANDARD_6IN_VISE_BLANK = Object.freeze({
  widthMM: 152.4,
  thicknessMM: 50.8,
  heightMM: 50.8,
  material: '6061-T6 Aluminum',
});

export interface SetupSheetToolEntry {
  readonly number: number;
  readonly description: string;
  readonly diameterMM: number;
  readonly fluteLengthMM?: number;
  readonly spindleRpm?: number;
  readonly feedRateMMPerMin?: number;
}

export interface DogboneReliefCenter {
  readonly jawId: 'stationary-jaw' | 'movable-jaw';
  readonly centerMM: FixVec2;
  readonly radiusMM: number;
}

export interface StockStopPinSpec {
  readonly side: 'left' | 'right';
  readonly jawId: 'stationary-jaw';
  readonly centerMM: FixVec2;
  readonly diameterMM: number;
  readonly stickoutMM: number;
}

export interface SoftJawSetupInput {
  readonly partName: string;
  readonly workpieceContourMM: readonly FixVec2[];
  readonly wcsOriginMM?: FixVec3;
  readonly machineId?: string;
  readonly postDialect?: CamPostDialect;
  readonly viseGripForceN?: number;
  readonly pocketStepDepthMM?: number;
  readonly radialClearanceMM?: number;
  readonly cornerReliefRadiusMM?: number;
  readonly stopPinSide?: 'left' | 'right';
  readonly stopPinDiameterMM?: number;
  readonly stopPinStickoutMM?: number;
  readonly tools?: readonly SetupSheetToolEntry[];
}

export interface CncSetupSheet {
  readonly schema: typeof SOFT_JAW_SETUP_SHEET_SCHEMA;
  readonly partName: string;
  readonly machineId: string;
  readonly postDialect: CamPostDialect;
  readonly wcsOriginMM: FixVec3;
  readonly blankSpec: {
    readonly widthMM: number;
    readonly thicknessMM: number;
    readonly heightMM: number;
    readonly material: string;
  };
  readonly clampingForceN: number;
  readonly jawContactPressureMPa: number;
  readonly pocketStepDepthMM: number;
  readonly radialClearanceMM: number;
  readonly stopPin: StockStopPinSpec;
  readonly dogboneReliefs: readonly DogboneReliefCenter[];
  readonly tools: readonly SetupSheetToolEntry[];
  readonly safetyNotes: readonly string[];
}

export interface SoftJawSetupPackage {
  readonly softJaws: SoftJawSynthesisResult;
  readonly setupSheet: CncSetupSheet;
  readonly setupSheetHtml: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function computeDogboneReliefs(
  jawId: 'stationary-jaw' | 'movable-jaw',
  contour: readonly FixVec2[],
  radiusMM: number,
): DogboneReliefCenter[] {
  if (contour.length === 0) return [];
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of contour) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const d = radiusMM * Math.SQRT1_2;
  const corners: readonly FixVec2[] = [
    [round3(minX - d), round3(minY - d)],
    [round3(maxX + d), round3(minY - d)],
    [round3(maxX + d), round3(maxY + d)],
    [round3(minX - d), round3(maxY + d)],
  ];
  return corners.map(centerMM => ({ jawId, centerMM, radiusMM }));
}

/**
 * Render a self-contained printable HTML CNC Setup Sheet suitable for browser Print-to-PDF.
 */
export function renderCncSetupSheetHtml(sheet: CncSetupSheet): string {
  const [wx, wy, wz] = sheet.wcsOriginMM;
  const toolRows = sheet.tools.length > 0
    ? sheet.tools.map(t => `
      <tr>
        <td>T${escapeHtml(String(t.number))}</td>
        <td>${escapeHtml(t.description)}</td>
        <td>${t.diameterMM.toFixed(2)} mm</td>
        <td>${t.spindleRpm ?? '-'}</td>
        <td>${t.feedRateMMPerMin ?? '-'}</td>
      </tr>`).join('')
    : '<tr><td colspan="5">No tools specified</td></tr>';
  const noteItems = sheet.safetyNotes
    .map(n => `<li>${escapeHtml(n)}</li>`)
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>CNC Setup Sheet - ${escapeHtml(sheet.partName)}</title>
  <style>
    body { font-family: system-ui, sans-serif; color: #111; margin: 24px; line-height: 1.45; }
    h1 { margin: 0 0 4px; font-size: 20px; }
    .meta { color: #555; font-size: 13px; margin-bottom: 16px; }
    table { border-collapse: collapse; width: 100%; margin: 12px 0 20px; font-size: 13px; }
    th, td { border: 1px solid #ccc; padding: 6px 10px; text-align: left; }
    th { background: #f3f4f6; }
  </style>
</head>
<body>
  <h1>CNC Setup Sheet: ${escapeHtml(sheet.partName)}</h1>
  <div class="meta">Schema: ${escapeHtml(sheet.schema)} | Machine: ${escapeHtml(sheet.machineId)} | Post: ${escapeHtml(sheet.postDialect)}</div>
  <table>
    <tr><th>WCS Origin (G54)</th><td>(${wx.toFixed(3)}, ${wy.toFixed(3)}, ${wz.toFixed(3)}) mm</td></tr>
    <tr><th>Vise Jaw Blank</th><td>${sheet.blankSpec.widthMM} × ${sheet.blankSpec.thicknessMM} × ${sheet.blankSpec.heightMM} mm (${escapeHtml(sheet.blankSpec.material)})</td></tr>
    <tr><th>Clamping Force</th><td>${sheet.clampingForceN.toFixed(0)} N (${sheet.jawContactPressureMPa.toFixed(2)} MPa contact pressure)</td></tr>
    <tr><th>Pocket Step / Clearance</th><td>${sheet.pocketStepDepthMM.toFixed(2)} mm depth / ${sheet.radialClearanceMM.toFixed(3)} mm radial</td></tr>
    <tr><th>Stock Stop Pin</th><td>${escapeHtml(sheet.stopPin.side)} side, Ø${sheet.stopPin.diameterMM.toFixed(2)} mm at (${sheet.stopPin.centerMM[0].toFixed(2)}, ${sheet.stopPin.centerMM[1].toFixed(2)}) mm</td></tr>
    <tr><th>Dogbone Corner Reliefs</th><td>${sheet.dogboneReliefs.length} cutter reliefs</td></tr>
  </table>
  <h2>Tool List</h2>
  <table>
    <thead><tr><th>Tool</th><th>Description</th><th>Diameter</th><th>RPM</th><th>Feed (mm/min)</th></tr></thead>
    <tbody>${toolRows}</tbody>
  </table>
  <h2>Safety Notes</h2>
  <ul>${noteItems}</ul>
</body>
</html>`;
}

/**
 * Build a parametric 6-inch vise soft-jaw pocket specification, dogbone corner reliefs,
 * stock stop pin metadata, and a printable HTML CNC setup sheet from a 2D workpiece contour.
 */
export function buildSoftJawSetupPackage(input: SoftJawSetupInput): SoftJawSetupPackage {
  if (!input.partName || !input.partName.trim()) {
    throw new RangeError('SoftJawSetup: partName must be non-empty');
  }
  if (!Array.isArray(input.workpieceContourMM) || input.workpieceContourMM.length < 3) {
    throw new RangeError('SoftJawSetup: workpieceContourMM must contain at least 3 points');
  }
  for (const [x, y] of input.workpieceContourMM) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError('SoftJawSetup: workpieceContourMM contains non-finite coordinates');
    }
  }
  const viseGripForceN = input.viseGripForceN ?? 12_000;
  const pocketStepDepthMM = input.pocketStepDepthMM ?? 10;
  const radialClearanceMM = input.radialClearanceMM ?? 0.05;
  const cornerReliefRadiusMM = input.cornerReliefRadiusMM ?? 3.175;
  const stopPinDiameterMM = input.stopPinDiameterMM ?? 6;
  const stopPinStickoutMM = input.stopPinStickoutMM ?? 12;
  if (!(Number.isFinite(viseGripForceN) && viseGripForceN > 0)) {
    throw new RangeError('SoftJawSetup: viseGripForceN must be positive and finite');
  }
  if (!(Number.isFinite(pocketStepDepthMM) && pocketStepDepthMM > 0)) {
    throw new RangeError('SoftJawSetup: pocketStepDepthMM must be positive and finite');
  }
  if (!(Number.isFinite(radialClearanceMM) && radialClearanceMM >= 0)) {
    throw new RangeError('SoftJawSetup: radialClearanceMM must be non-negative and finite');
  }
  if (!(Number.isFinite(cornerReliefRadiusMM) && cornerReliefRadiusMM > 0)) {
    throw new RangeError('SoftJawSetup: cornerReliefRadiusMM must be positive and finite');
  }
  if (!(Number.isFinite(stopPinDiameterMM) && stopPinDiameterMM > 0)) {
    throw new RangeError('SoftJawSetup: stopPinDiameterMM must be positive and finite');
  }

  const softJaws = synthesizeSoftJawPocket(input.workpieceContourMM, {
    jawWidthMM: STANDARD_6IN_VISE_BLANK.widthMM,
    jawThicknessMM: STANDARD_6IN_VISE_BLANK.thicknessMM,
    jawHeightMM: STANDARD_6IN_VISE_BLANK.heightMM,
    pocketStepDepthMM,
    radialClearanceMM,
    cornerReliefRadiusMM,
    viseGripForceN,
  });

  const dogboneReliefs: DogboneReliefCenter[] = [
    ...computeDogboneReliefs('stationary-jaw', softJaws.stationaryJaw.pocketContourMM, cornerReliefRadiusMM),
    ...computeDogboneReliefs('movable-jaw', softJaws.movableJaw.pocketContourMM, cornerReliefRadiusMM),
  ];

  const stMin = softJaws.stationaryJaw.blankBoundsMM.minMM;
  const stMax = softJaws.stationaryJaw.blankBoundsMM.maxMM;
  const stopPinSide = input.stopPinSide ?? 'left';
  const stopPinX = stopPinSide === 'left'
    ? round3(stMin[0] + stopPinDiameterMM * 1.5)
    : round3(stMax[0] - stopPinDiameterMM * 1.5);
  const stopPinY = round3((stMin[1] + stMax[1]) * 0.5);
  const stopPin: StockStopPinSpec = {
    side: stopPinSide,
    jawId: 'stationary-jaw',
    centerMM: [stopPinX, stopPinY],
    diameterMM: stopPinDiameterMM,
    stickoutMM: stopPinStickoutMM,
  };

  const wcsOriginMM: FixVec3 = input.wcsOriginMM ?? [0, 0, 0];
  const setupSheet: CncSetupSheet = {
    schema: SOFT_JAW_SETUP_SHEET_SCHEMA,
    partName: input.partName.trim(),
    machineId: input.machineId ?? 'haas-vf2-fanuc',
    postDialect: input.postDialect ?? 'fanuc',
    wcsOriginMM,
    blankSpec: { ...STANDARD_6IN_VISE_BLANK },
    clampingForceN: viseGripForceN,
    jawContactPressureMPa: softJaws.jawContactPressureMPa,
    pocketStepDepthMM,
    radialClearanceMM,
    stopPin,
    dogboneReliefs,
    tools: input.tools ? [...input.tools] : [],
    safetyNotes: [
      'Confirm jaw bolt torque and parallel seating before probing G54 WCS.',
      'Verify corner dogbone relief clearance matches the actual finishing endmill radius.',
      'Keep G-code in gated preview mode until Z-map, clearance, and replay checks pass.',
    ],
  };

  return {
    softJaws,
    setupSheet,
    setupSheetHtml: renderCncSetupSheetHtml(setupSheet),
  };
}
