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

  return {
    softJaws,
    setupSheet,
    setupSheetHtml: renderCncSetupSheetHtml(setupSheet),
  };
}
