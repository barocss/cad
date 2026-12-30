// Parametric Vise Soft-Jaw & CNC Setup Sheet generator.
// Bridges `workholding-fixture.ts` (`synthesizeSoftJawPocket`) into a standard 6-inch vise
// soft-jaw specification with corner cutter-relief dogbones, stock stop pin, and a
// self-contained printable HTML CNC setup sheet (ready for browser Print-to-PDF).

import {
  booleanPrismatic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  exportStep,
  prismaticFromProfile,
  type Brep,
  type ProfileSegmentInput,
} from '@barocss/cad';
import {
  synthesizeSoftJawPocket,
  type FixVec2,
  type FixVec3,
  type SoftJawProfile,
  type SoftJawSynthesisResult,
} from '../analysis/workholding-fixture.js';
import {
  createCamOffsetDeclaration,
  inspectCamOffsetUsage,
  normalizeWcsCode,
  resolveToolOffsetByToolNumber,
  resolveWorkOffset,
  type CamOffsetAssumption,
  type CamOffsetDeclaration,
  type CamRotaryOffsetsDeg,
  type CamWcsCode,
} from './cam-offset-tables.js';
import type { CamPostDialect } from './post-processor.js';

export const SOFT_JAW_SETUP_SHEET_SCHEMA = 'barocss-cnc-setup-sheet-v1' as const;
export const SOFT_JAW_BREP_SCHEMA = 'barocss-cam-soft-jaw-brep-v1' as const;

export const STANDARD_6IN_VISE_BLANK = Object.freeze({
  widthMM: 152.4,
  thicknessMM: 50.8,
  heightMM: 50.8,
  material: '6061-T6 Aluminum',
});

export interface SetupSheetToolEntry {
  readonly number: number;
  readonly description: string;
  readonly diameterMM?: number;
  readonly fluteLengthMM?: number;
  readonly spindleRpm?: number;
  readonly feedRateMMPerMin?: number;
  readonly lengthOffsetRegister?: number;
  readonly diameterOffsetRegister?: number;
  readonly lengthOffsetDeclared?: boolean;
  readonly diameterOffsetDeclared?: boolean;
  readonly lengthOffsetMM?: number;
  readonly lengthWearMM?: number;
  readonly diameterOffsetMM?: number;
  readonly diameterWearMM?: number;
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
  /** Active WCS code (defaults to `offsets.workOffsets.activeWcs` or `'G54'`). */
  readonly wcsCode?: CamWcsCode;
  /** Declarative WCS & tool offset table shared with post-processor and backplotter (#4945). */
  readonly offsets?: CamOffsetDeclaration;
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
  /** When true, also synthesize watertight 3D B-Rep soft-jaw solids (blank − cavity − dogbone cylinders) and export STEP AP242 text. */
  readonly includeBrepStep?: boolean;
}

export interface CncSetupSheet {
  readonly schema: typeof SOFT_JAW_SETUP_SHEET_SCHEMA;
  readonly partName: string;
  readonly machineId: string;
  readonly postDialect: CamPostDialect;
  /** Active work coordinate system code (`G54..G59` or `G54.1 P1..P48`). */
  readonly wcsCode: CamWcsCode;
  /** True only when the WCS origin was explicitly declared (never silently defaulted to [0,0,0]). */
  readonly wcsDeclared: boolean;
  /** Declared WCS origin [x, y, z] in mm; `undefined` when undeclared. */
  readonly wcsOriginMM?: FixVec3;
  /** Optional declared rotary axis offsets in degrees. */
  readonly wcsRotaryOffsetsDeg?: CamRotaryOffsetsDeg;
  /** Declarative offset table bound to this setup sheet, if supplied. */
  readonly offsetDeclaration?: CamOffsetDeclaration;
  /** Explicit undeclared offset assumptions for operator visibility. */
  readonly undeclaredAssumptions: readonly CamOffsetAssumption[];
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

export interface SoftJawSolidArtifact {
  readonly jawId: 'stationary-jaw' | 'movable-jaw';
  readonly brep: Brep;
  readonly valid: boolean;
  readonly blankVolumeMM3: number;
  readonly machinedVolumeMM3: number;
  readonly removedVolumeMM3: number;
  readonly faceCount: number;
  readonly cylinderFaceCount: number;
  readonly stepText: string;
}

export interface SoftJawBrepPackage {
  readonly schema: typeof SOFT_JAW_BREP_SCHEMA;
  readonly partName: string;
  readonly stationaryJaw: SoftJawSolidArtifact;
  readonly movableJaw: SoftJawSolidArtifact;
  readonly combinedStepText: string;
  readonly valid: boolean;
  readonly dogboneReliefCount: number;
}

export interface SoftJawSetupPackage {
  readonly softJaws: SoftJawSynthesisResult;
  readonly setupSheet: CncSetupSheet;
  readonly setupSheetHtml: string;
  readonly brepPackage?: SoftJawBrepPackage;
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

function formatSignedWearMM(wear: number | undefined): string {
  if (wear === undefined) return '';
  const sign = wear >= 0 ? '+' : '';
  return ` (wear ${sign}${wear.toFixed(3)} mm)`;
}

function formatToolOffsetCell(
  prefix: 'H' | 'D',
  register: number | undefined,
  declared: boolean | undefined,
  offsetMM: number | undefined,
  wearMM: number | undefined,
): string {
  const regLabel = register !== undefined ? `${prefix}${register}` : `${prefix}?`;
  if (declared && offsetMM !== undefined) {
    return `${escapeHtml(regLabel)}: ${offsetMM.toFixed(3)} mm${escapeHtml(formatSignedWearMM(wearMM))}`;
  }
  return `${escapeHtml(regLabel)}: UNDECLARED`;
}

/**
 * Render a self-contained printable HTML CNC Setup Sheet suitable for browser Print-to-PDF.
 */
export function renderCncSetupSheetHtml(sheet: CncSetupSheet): string {
  const wcsOriginCell = (() => {
    if (!sheet.wcsDeclared || !sheet.wcsOriginMM) {
      return 'UNDECLARED (must be probed/set on controller; not defaulted to 0, 0, 0)';
    }
    const [wx, wy, wz] = sheet.wcsOriginMM;
    const rot = sheet.wcsRotaryOffsetsDeg;
    const rotParts: string[] = [];
    if (rot?.a !== undefined) rotParts.push(`A${rot.a.toFixed(3)}°`);
    if (rot?.b !== undefined) rotParts.push(`B${rot.b.toFixed(3)}°`);
    if (rot?.c !== undefined) rotParts.push(`C${rot.c.toFixed(3)}°`);
    const rotText = rotParts.length > 0 ? ` | Rotary: ${rotParts.join(' ')}` : '';
    return `(${wx.toFixed(3)}, ${wy.toFixed(3)}, ${wz.toFixed(3)}) mm${escapeHtml(rotText)} [DECLARED]`;
  })();

  const toolRows = sheet.tools.length > 0
    ? sheet.tools.map(t => `
      <tr>
        <td>T${escapeHtml(String(t.number))}</td>
        <td>${escapeHtml(t.description)}</td>
        <td>${t.diameterMM !== undefined ? `${t.diameterMM.toFixed(2)} mm` : 'UNDECLARED'}</td>
        <td>${formatToolOffsetCell('H', t.lengthOffsetRegister ?? t.number, t.lengthOffsetDeclared, t.lengthOffsetMM, t.lengthWearMM)}</td>
        <td>${formatToolOffsetCell('D', t.diameterOffsetRegister ?? t.number, t.diameterOffsetDeclared, t.diameterOffsetMM, t.diameterWearMM)}</td>
        <td>${t.spindleRpm ?? '-'}</td>
        <td>${t.feedRateMMPerMin ?? '-'}</td>
      </tr>`).join('')
    : '<tr><td colspan="7">No tools specified</td></tr>';
  const assumptionSection = sheet.undeclaredAssumptions.length > 0
    ? `
  <h2>Undeclared Offset Assumptions</h2>
  <ul>${sheet.undeclaredAssumptions.map(a => `<li>[${escapeHtml(a.kind)}] ${escapeHtml(a.message)}</li>`).join('')}</ul>`
    : '';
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
  <div class="meta">Schema: ${escapeHtml(sheet.schema)} | Machine: ${escapeHtml(sheet.machineId)} | Post: ${escapeHtml(sheet.postDialect)} | WCS: ${escapeHtml(sheet.wcsCode)}</div>
  <table>
    <tr><th>WCS Origin (${escapeHtml(sheet.wcsCode)})</th><td>${wcsOriginCell}</td></tr>
    <tr><th>Vise Jaw Blank</th><td>${sheet.blankSpec.widthMM} × ${sheet.blankSpec.thicknessMM} × ${sheet.blankSpec.heightMM} mm (${escapeHtml(sheet.blankSpec.material)})</td></tr>
    <tr><th>Clamping Force</th><td>${sheet.clampingForceN.toFixed(0)} N (${sheet.jawContactPressureMPa.toFixed(2)} MPa contact pressure)</td></tr>
    <tr><th>Pocket Step / Clearance</th><td>${sheet.pocketStepDepthMM.toFixed(2)} mm depth / ${sheet.radialClearanceMM.toFixed(3)} mm radial</td></tr>
    <tr><th>Stock Stop Pin</th><td>${escapeHtml(sheet.stopPin.side)} side, Ø${sheet.stopPin.diameterMM.toFixed(2)} mm at (${sheet.stopPin.centerMM[0].toFixed(2)}, ${sheet.stopPin.centerMM[1].toFixed(2)}) mm</td></tr>
    <tr><th>Dogbone Corner Reliefs</th><td>${sheet.dogboneReliefs.length} cutter reliefs</td></tr>
  </table>
  <h2>Tool List</h2>
  <table>
    <thead><tr><th>Tool</th><th>Description</th><th>Diameter</th><th>Length Offset (H)</th><th>Diameter Offset (D)</th><th>RPM</th><th>Feed (mm/min)</th></tr></thead>
    <tbody>${toolRows}</tbody>
  </table>${assumptionSection}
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

  if (input.wcsOriginMM !== undefined) {
    if (
      !Array.isArray(input.wcsOriginMM)
      || input.wcsOriginMM.length !== 3
      || !input.wcsOriginMM.every(v => typeof v === 'number' && Number.isFinite(v))
    ) {
      throw new RangeError('SoftJawSetup: wcsOriginMM must be a 3-element finite [x, y, z] vector');
    }
  }

  const wcsCode: CamWcsCode = normalizeWcsCode(
    input.wcsCode ?? input.offsets?.workOffsets.activeWcs ?? 'G54',
  );
  const wcsEntry = resolveWorkOffset(input.offsets, wcsCode);
  if (input.wcsOriginMM && wcsEntry?.declared && wcsEntry.originMM) {
    const mismatch = Math.max(
      Math.abs(input.wcsOriginMM[0] - wcsEntry.originMM[0]),
      Math.abs(input.wcsOriginMM[1] - wcsEntry.originMM[1]),
      Math.abs(input.wcsOriginMM[2] - wcsEntry.originMM[2]),
    );
    if (mismatch > 1e-6) {
      throw new RangeError(
        `SoftJawSetup: wcsOriginMM [${input.wcsOriginMM.join(', ')}] conflicts with declared ${wcsCode} origin [${wcsEntry.originMM.join(', ')}]`,
      );
    }
  }
  const wcsOriginMM: FixVec3 | undefined = wcsEntry?.declared && wcsEntry.originMM
    ? wcsEntry.originMM
    : input.wcsOriginMM;
  const wcsDeclared = wcsOriginMM !== undefined;
  const wcsRotaryOffsetsDeg = wcsEntry?.declared ? wcsEntry.rotaryDeg : undefined;

  const baseTools: readonly SetupSheetToolEntry[] = input.tools && input.tools.length > 0
    ? input.tools
    : (input.offsets?.toolOffsets.entries ?? []).map(te => ({
        number: te.toolNumber,
        description: te.description ?? `Tool T${te.toolNumber}`,
        ...(te.diameterDeclared && te.diameterOffsetMM !== undefined ? { diameterMM: te.diameterOffsetMM } : {}),
      }));

  const resolvedTools: SetupSheetToolEntry[] = baseTools.map(t => {
    const off = resolveToolOffsetByToolNumber(input.offsets, t.number);
    const lengthDeclared = off ? off.lengthDeclared : Boolean(t.lengthOffsetDeclared && t.lengthOffsetMM !== undefined);
    const diameterDeclared = off ? off.diameterDeclared : Boolean(t.diameterOffsetDeclared && t.diameterOffsetMM !== undefined);
    return {
      ...t,
      lengthOffsetRegister: off?.lengthOffsetRegister ?? t.lengthOffsetRegister ?? t.number,
      diameterOffsetRegister: off?.diameterOffsetRegister ?? t.diameterOffsetRegister ?? t.number,
      lengthOffsetDeclared: lengthDeclared,
      diameterOffsetDeclared: diameterDeclared,
      ...(off?.lengthOffsetMM !== undefined
        ? { lengthOffsetMM: off.lengthOffsetMM }
        : t.lengthOffsetMM !== undefined && lengthDeclared
          ? { lengthOffsetMM: t.lengthOffsetMM }
          : {}),
      ...(off?.lengthWearMM !== undefined
        ? { lengthWearMM: off.lengthWearMM }
        : t.lengthWearMM !== undefined && lengthDeclared
          ? { lengthWearMM: t.lengthWearMM }
          : {}),
      ...(off?.diameterOffsetMM !== undefined
        ? { diameterOffsetMM: off.diameterOffsetMM }
        : t.diameterOffsetMM !== undefined && diameterDeclared
          ? { diameterOffsetMM: t.diameterOffsetMM }
          : {}),
      ...(off?.diameterWearMM !== undefined
        ? { diameterWearMM: off.diameterWearMM }
        : t.diameterWearMM !== undefined && diameterDeclared
          ? { diameterWearMM: t.diameterWearMM }
          : {}),
    };
  });

  // Compute undeclared assumptions consistently from resolved WCS and tool declarations
  // so `setupSheet.wcsDeclared`, `setupSheet.tools`, and `setupSheet.undeclaredAssumptions` never contradict.
  const dedupToolOffsets: Array<{
    readonly toolNumber: number;
    readonly lengthOffsetRegister: number;
    readonly diameterOffsetRegister: number;
    readonly lengthDeclared: boolean;
    readonly lengthOffsetMM?: number;
    readonly lengthWearMM?: number;
    readonly diameterDeclared: boolean;
    readonly diameterOffsetMM?: number;
    readonly diameterWearMM?: number;
  }> = [];
  const seenToolNums = new Set<number>();
  for (const t of resolvedTools) {
    const tNum = Math.round(t.number);
    if (!Number.isFinite(tNum) || tNum < 1 || seenToolNums.has(tNum)) continue;
    seenToolNums.add(tNum);
    dedupToolOffsets.push({
      toolNumber: tNum,
      lengthOffsetRegister: t.lengthOffsetRegister ?? tNum,
      diameterOffsetRegister: t.diameterOffsetRegister ?? tNum,
      lengthDeclared: Boolean(t.lengthOffsetDeclared),
      ...(t.lengthOffsetDeclared && t.lengthOffsetMM !== undefined ? { lengthOffsetMM: t.lengthOffsetMM } : {}),
      ...(t.lengthOffsetDeclared && t.lengthWearMM !== undefined ? { lengthWearMM: t.lengthWearMM } : {}),
      diameterDeclared: Boolean(t.diameterOffsetDeclared),
      ...(t.diameterOffsetDeclared && t.diameterOffsetMM !== undefined ? { diameterOffsetMM: t.diameterOffsetMM } : {}),
      ...(t.diameterOffsetDeclared && t.diameterWearMM !== undefined ? { diameterWearMM: t.diameterWearMM } : {}),
    });
  }
  const effectiveDeclForInspection = createCamOffsetDeclaration({
    activeWcs: wcsCode,
    workOffsets: [
      wcsDeclared && wcsOriginMM
        ? {
            wcs: wcsCode,
            originMM: wcsOriginMM,
            declared: true,
            ...(wcsRotaryOffsetsDeg ? { rotaryDeg: wcsRotaryOffsetsDeg } : {}),
          }
        : { wcs: wcsCode, declared: false },
    ],
    toolOffsets: dedupToolOffsets,
  });

  const inspection = inspectCamOffsetUsage(effectiveDeclForInspection, {
    activeWcs: wcsCode,
    tools: resolvedTools.map(t => ({
      toolNumber: t.number,
      usesLengthComp: true,
      usesDiameterComp: true,
    })),
  });

  const setupSheet: CncSetupSheet = {
    schema: SOFT_JAW_SETUP_SHEET_SCHEMA,
    partName: input.partName.trim(),
    machineId: input.machineId ?? 'haas-vf2-fanuc',
    postDialect: input.postDialect ?? 'fanuc',
    wcsCode,
    wcsDeclared,
    ...(wcsOriginMM ? { wcsOriginMM } : {}),
    ...(wcsRotaryOffsetsDeg ? { wcsRotaryOffsetsDeg } : {}),
    ...(input.offsets ? { offsetDeclaration: input.offsets } : {}),
    undeclaredAssumptions: inspection.undeclaredAssumptions,
    blankSpec: { ...STANDARD_6IN_VISE_BLANK },
    clampingForceN: viseGripForceN,
    jawContactPressureMPa: softJaws.jawContactPressureMPa,
    pocketStepDepthMM,
    radialClearanceMM,
    stopPin,
    dogboneReliefs,
    tools: resolvedTools,
    safetyNotes: [
      `Confirm jaw bolt torque and parallel seating before probing ${wcsCode} WCS.`,
      'Verify corner dogbone relief clearance matches the actual finishing endmill radius.',
      'Keep G-code in gated preview mode until Z-map, clearance, and replay checks pass.',
    ],
  };

  const basePkg: SoftJawSetupPackage = {
    softJaws,
    setupSheet,
    setupSheetHtml: renderCncSetupSheetHtml(setupSheet),
  };

  if (input.includeBrepStep === true) {
    return {
      ...basePkg,
      brepPackage: buildSoftJawBrepSolids(basePkg),
    };
  }

  return basePkg;
}

function sanitizeStepIdentifier(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'soft_jaw';
}

function cleanClosedPolygon2D(pts: readonly FixVec2[]): FixVec2[] {
  const deduped: FixVec2[] = [];
  for (const pt of pts) {
    if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      throw new RangeError('SoftJawBrep: contour contains non-finite coordinates');
    }
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 1e-6) {
      deduped.push([pt[0], pt[1]]);
    }
  }
  while (
    deduped.length > 1
    && Math.hypot(deduped[0][0] - deduped[deduped.length - 1][0], deduped[0][1] - deduped[deduped.length - 1][1]) <= 1e-6
  ) {
    deduped.pop();
  }
  if (deduped.length < 3) {
    throw new RangeError('SoftJawBrep: contour must have at least 3 distinct vertices');
  }
  // Remove strictly collinear intermediate vertices so miter normals are well-conditioned.
  const simplified: FixVec2[] = [];
  for (let i = 0; i < deduped.length; i++) {
    const prev = deduped[(i + deduped.length - 1) % deduped.length];
    const curr = deduped[i];
    const next = deduped[(i + 1) % deduped.length];
    const ux = curr[0] - prev[0];
    const uy = curr[1] - prev[1];
    const vx = next[0] - curr[0];
    const vy = next[1] - curr[1];
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu <= 1e-9 || lv <= 1e-9) continue;
    const cross = ux * vy - uy * vx;
    const dot = ux * vx + uy * vy;
    if (Math.abs(cross) <= 1e-9 * lu * lv && dot > 0) continue;
    simplified.push(curr);
  }
  if (simplified.length < 3) {
    throw new RangeError('SoftJawBrep: contour is degenerate (collinear vertices)');
  }
  return simplified;
}

function normalizeCcwPolygon2D(pts: readonly FixVec2[]): FixVec2[] {
  const cleaned = cleanClosedPolygon2D(pts);
  let signedArea2 = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const a = cleaned[i];
    const b = cleaned[(i + 1) % cleaned.length];
    signedArea2 += a[0] * b[1] - b[0] * a[1];
  }
  if (!Number.isFinite(signedArea2) || Math.abs(signedArea2) <= 1e-9) {
    throw new RangeError('SoftJawBrep: workpiece contour has zero area');
  }
  return signedArea2 > 0 ? cleaned : [...cleaned].reverse();
}

function miterOffsetOutwardCcw(ccw: readonly FixVec2[], clearanceMM: number): FixVec2[] {
  if (clearanceMM <= 1e-9) return [...ccw];
  const n = ccw.length;
  const normals: FixVec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = ccw[i];
    const b = ccw[(i + 1) % n];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len <= 1e-9) {
      throw new RangeError('SoftJawBrep: zero-length contour edge');
    }
    normals.push([ey / len, -ex / len]);
  }
  const offset = ccw.map((pt, i): FixVec2 => {
    const nPrev = normals[(i + n - 1) % n];
    const nCurr = normals[i];
    const denom = 1 + nPrev[0] * nCurr[0] + nPrev[1] * nCurr[1];
    const scale = denom > 0.25 ? clearanceMM / denom : clearanceMM / 0.25;
    return [
      pt[0] + (nPrev[0] + nCurr[0]) * scale,
      pt[1] + (nPrev[1] + nCurr[1]) * scale,
    ];
  });
  return normalizeCcwPolygon2D(offset);
}

function polygonToProfileLoop(poly: readonly FixVec2[]): readonly ProfileSegmentInput[] {
  return poly.map(([x, y]): ProfileSegmentInput => ({ kind: 'line', start: [x, y] }));
}

function circleToProfileLoop(cx: number, cy: number, radius: number): readonly ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [cx + radius, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - radius, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

function buildSingleSoftJawSolid(
  partId: string,
  jaw: SoftJawProfile,
  cavityContourCCW: readonly FixVec2[],
  reliefs: readonly DogboneReliefCenter[],
): SoftJawSolidArtifact {
  const [x0, y0] = jaw.blankBoundsMM.minMM;
  const [x1, y1] = jaw.blankBoundsMM.maxMM;
  const heightMM = jaw.blankBoundsMM.heightMM;
  const stepDepthMM = jaw.pocketStepDepthMM;

  if (
    !Number.isFinite(x0) || !Number.isFinite(y0)
    || !Number.isFinite(x1) || !Number.isFinite(y1)
    || !Number.isFinite(heightMM) || !Number.isFinite(stepDepthMM)
  ) {
    throw new RangeError(`SoftJawBrep(${jaw.jawId}): non-finite blank or pocket dimensions`);
  }
  if (!(x1 > x0) || !(y1 > y0) || !(heightMM > 0)) {
    throw new RangeError(`SoftJawBrep(${jaw.jawId}): blank dimensions must be strictly positive`);
  }
  if (!(stepDepthMM > 0) || !(stepDepthMM < heightMM - 1e-6)) {
    throw new RangeError(
      `SoftJawBrep(${jaw.jawId}): pocketStepDepthMM (${stepDepthMM}) must be strictly positive and less than blank heightMM (${heightMM})`,
    );
  }

  const zFloor = heightMM - stepDepthMM;
  const blankRect: readonly FixVec2[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const blankSolid = prismaticFromProfile({
    outer: polygonToProfileLoop(blankRect),
    from: 0,
    height: heightMM,
    tag: `${jaw.jawId}.blank`,
  });
  const cavitySolid = prismaticFromProfile({
    outer: polygonToProfileLoop(cavityContourCCW),
    from: zFloor,
    height: stepDepthMM,
    tag: `${jaw.jawId}.cavity`,
  });

  let machinedSolid = booleanPrismatic(blankSolid, cavitySolid, 'difference');

  for (let i = 0; i < reliefs.length; i++) {
    const r = reliefs[i];
    if (
      !Number.isFinite(r.centerMM[0])
      || !Number.isFinite(r.centerMM[1])
      || !Number.isFinite(r.radiusMM)
      || r.radiusMM <= 0
    ) {
      throw new RangeError(`SoftJawBrep(${jaw.jawId}): invalid dogbone relief #${i}`);
    }
    const reliefSolid = prismaticFromProfile({
      outer: circleToProfileLoop(r.centerMM[0], r.centerMM[1], r.radiusMM),
      from: zFloor,
      height: stepDepthMM,
      tag: `${jaw.jawId}.relief${i}`,
    });
    machinedSolid = booleanPrismatic(machinedSolid, reliefSolid, 'difference');
  }

  const solidId = `${partId}_${jaw.jawId.replace(/-/g, '_')}`;
  const brep = brepFromPrismatic(machinedSolid, { id: solidId });
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    throw new Error(
      `SoftJawBrep(${jaw.jawId}): generated B-Rep failed strict validation: ${check.issues.join('; ')}`,
    );
  }

  const blankVolumeMM3 = round3((x1 - x0) * (y1 - y0) * heightMM);
  const massProps = brepMassProperties(brep, 1);
  const machinedVolumeMM3 = round3(massProps.volume);
  if (!(Number.isFinite(machinedVolumeMM3) && machinedVolumeMM3 > 0 && machinedVolumeMM3 < blankVolumeMM3 + 1e-3)) {
    throw new Error(
      `SoftJawBrep(${jaw.jawId}): invalid machined volume ${machinedVolumeMM3} mm^3 (blank ${blankVolumeMM3} mm^3)`,
    );
  }
  const removedVolumeMM3 = round3(Math.max(0, blankVolumeMM3 - machinedVolumeMM3));
  let cylinderFaceCount = 0;
  for (const face of brep.faces) {
    if (face.analytic?.kind === 'cylinder') cylinderFaceCount++;
  }
  const stepText = exportStep(brep, { schema: 'AP242', name: solidId });

  return {
    jawId: jaw.jawId,
    brep,
    valid: true,
    blankVolumeMM3,
    machinedVolumeMM3,
    removedVolumeMM3,
    faceCount: brep.faces.length,
    cylinderFaceCount,
    stepText,
  };
}

function isSoftJawSetupPackage(value: SoftJawSetupPackage | SoftJawSetupInput): value is SoftJawSetupPackage {
  return 'softJaws' in value && 'setupSheet' in value;
}

/**
 * Synthesizes exact, watertight 3D B-Rep soft-jaw solids (prismatic jaw blank minus
 * radially offset workpiece cavity and analytic circular dogbone corner relief cylinders)
 * and exports valid ISO 10303-21 STEP AP242 text for both stationary and movable jaws.
 */
export function buildSoftJawBrepSolids(
  pkgOrInput: SoftJawSetupPackage | SoftJawSetupInput,
): SoftJawBrepPackage {
  const pkg: SoftJawSetupPackage = isSoftJawSetupPackage(pkgOrInput)
    ? pkgOrInput
    : buildSoftJawSetupPackage({ ...pkgOrInput, includeBrepStep: false });

  const partName = pkg.setupSheet.partName;
  const partId = sanitizeStepIdentifier(partName);
  const ccwContour = normalizeCcwPolygon2D(pkg.softJaws.workpieceContourMM);
  const cavityContour = miterOffsetOutwardCcw(ccwContour, pkg.softJaws.radialClearanceMM);

  const stationaryReliefs = pkg.setupSheet.dogboneReliefs.filter(r => r.jawId === 'stationary-jaw');
  const movableReliefs = pkg.setupSheet.dogboneReliefs.filter(r => r.jawId === 'movable-jaw');

  const stationaryJaw = buildSingleSoftJawSolid(
    partId,
    pkg.softJaws.stationaryJaw,
    cavityContour,
    stationaryReliefs,
  );
  const movableJaw = buildSingleSoftJawSolid(
    partId,
    pkg.softJaws.movableJaw,
    cavityContour,
    movableReliefs,
  );

  const combinedStepText = exportStep([stationaryJaw.brep, movableJaw.brep], {
    schema: 'AP242',
    name: `${partId}_soft_jaws`,
  });

  return {
    schema: SOFT_JAW_BREP_SCHEMA,
    partName,
    stationaryJaw,
    movableJaw,
    combinedStepText,
    valid: stationaryJaw.valid && movableJaw.valid,
    dogboneReliefCount: pkg.setupSheet.dogboneReliefs.length,
  };
}
