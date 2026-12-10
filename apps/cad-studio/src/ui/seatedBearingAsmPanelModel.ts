import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import type { BearingRow } from '@barocss/cad-parts/hardware';

export type SeatedBearingPresetId = '6204-20mm' | '6205-25mm' | '6206-30mm';
export type ShaftSeatFitClass = 'j5' | 'k5' | 'm5';

export interface SeatedBearingPreset {
  readonly id: SeatedBearingPresetId;
  readonly label: string;
  readonly bearing: BearingRow;
  readonly shoulderDiaMM: number;
  readonly shoulderFilletMM: number;
  readonly keyWidthMM: number;
  readonly keyHeightMM: number;
  readonly keyDepthMM: number;
  readonly ringGrooveDiaMM: number;
  readonly ringGrooveWidthMM: number;
  readonly ringOuterDiaMM: number;
  readonly fitRows: readonly {
    readonly class: ShaftSeatFitClass;
    readonly upper: number;
    readonly lower: number;
  }[];
}

export interface SeatedBearingAsmInput {
  readonly presetId: SeatedBearingPresetId;
  readonly shaftFitClass: ShaftSeatFitClass;
  readonly shoulderDiaMM: number;
  readonly shoulderFilletMM: number;
  readonly includeKey: boolean;
  readonly includeRing: boolean;
}

export interface SeatedBearingAsmEval {
  readonly valid: boolean;
  readonly error: string | null;
  readonly designation: string;
  readonly boreMM: number;
  readonly outsideMM: number;
  readonly widthMM: number;
  readonly daMinMM: number;
  readonly daMaxMM: number;
  readonly raMaxMM: number;
  readonly abutmentOk: boolean;
  readonly filletOk: boolean;
  readonly fitMinInterferenceUm: number;
  readonly fitMaxInterferenceUm: number;
  readonly bodyCountPlanned: number;
}

export interface SeatedBearingAsmBuildResult {
  readonly doc: StudioDoc;
  readonly bodyCount: number;
  readonly totalVolumeMM3: number;
  readonly totalFaces: number;
  readonly summary: string;
}

export const SHAFT_FIT_CLASS_OPTIONS: readonly {
  readonly value: ShaftSeatFitClass;
  readonly label: string;
}[] = [
  { value: 'j5', label: 'j5 (Transition Light Load)' },
  { value: 'k5', label: 'k5 (Standard Interference)' },
  { value: 'm5', label: 'm5 (Heavy Radial Load)' },
];

export const SEATED_BEARING_PRESETS: readonly SeatedBearingPreset[] = [
  {
    id: '6204-20mm',
    label: '6204 Deep Groove (Ø20 × Ø47 × 14 mm)',
    bearing: {
      id: '6204',
      designation: '6204',
      bore: 20,
      outside: 47,
      width: 14,
      chamfer: 1.0,
      daMin: 25.0,
      daMax: 26.5,
      DaMax: 42.0,
      raMax: 1.0,
      boreDeviation: [0, -0.01],
      estimate: true,
    },
    shoulderDiaMM: 26.0,
    shoulderFilletMM: 0.8,
    keyWidthMM: 6,
    keyHeightMM: 6,
    keyDepthMM: 3.5,
    ringGrooveDiaMM: 19.0,
    ringGrooveWidthMM: 1.3,
    ringOuterDiaMM: 23.0,
    fitRows: [
      { class: 'j5', upper: 0.005, lower: -0.004 },
      { class: 'k5', upper: 0.011, lower: 0.002 },
      { class: 'm5', upper: 0.017, lower: 0.008 },
    ],
  },
  {
    id: '6205-25mm',
    label: '6205 Deep Groove (Ø25 × Ø52 × 15 mm)',
    bearing: {
      id: '6205',
      designation: '6205',
      bore: 25,
      outside: 52,
      width: 15,
      chamfer: 1.0,
      daMin: 30.0,
      daMax: 32.0,
      DaMax: 47.0,
      raMax: 1.0,
      boreDeviation: [0, -0.01],
      estimate: true,
    },
    shoulderDiaMM: 31.0,
    shoulderFilletMM: 0.8,
    keyWidthMM: 8,
    keyHeightMM: 7,
    keyDepthMM: 4.0,
    ringGrooveDiaMM: 23.9,
    ringGrooveWidthMM: 1.3,
    ringOuterDiaMM: 28.0,
    fitRows: [
      { class: 'j5', upper: 0.005, lower: -0.004 },
      { class: 'k5', upper: 0.011, lower: 0.002 },
      { class: 'm5', upper: 0.017, lower: 0.008 },
    ],
  },
  {
    id: '6206-30mm',
    label: '6206 Deep Groove (Ø30 × Ø62 × 16 mm)',
    bearing: {
      id: '6206',
      designation: '6206',
      bore: 30,
      outside: 62,
      width: 16,
      chamfer: 1.0,
      daMin: 35.6,
      daMax: 37.5,
      DaMax: 56.4,
      raMax: 1.0,
      boreDeviation: [0, -0.01],
      estimate: true,
    },
    shoulderDiaMM: 36.5,
    shoulderFilletMM: 0.8,
    keyWidthMM: 8,
    keyHeightMM: 7,
    keyDepthMM: 4.0,
    ringGrooveDiaMM: 28.6,
    ringGrooveWidthMM: 1.6,
    ringOuterDiaMM: 33.5,
    fitRows: [
      { class: 'j5', upper: 0.005, lower: -0.004 },
      { class: 'k5', upper: 0.011, lower: 0.002 },
      { class: 'm5', upper: 0.017, lower: 0.008 },
    ],
  },
];

export function getSeatedBearingPreset(id: SeatedBearingPresetId): SeatedBearingPreset {
  return SEATED_BEARING_PRESETS.find((p) => p.id === id) ?? SEATED_BEARING_PRESETS[0];
}

export function evaluateSeatedBearingAsm(input: SeatedBearingAsmInput): SeatedBearingAsmEval {
  const preset = getSeatedBearingPreset(input.presetId);
  const b = preset.bearing;
  const daMinMM = b.daMin ?? b.bore + 4;
  const daMaxMM = b.daMax ?? b.bore + 8;
  const raMaxMM = b.raMax ?? b.chamfer ?? 1.0;

  const abutmentOk = input.shoulderDiaMM >= daMinMM && input.shoulderDiaMM <= daMaxMM;
  const filletOk = input.shoulderFilletMM >= 0 && input.shoulderFilletMM <= raMaxMM;

  const fitRow =
    preset.fitRows.find((r) => r.class === input.shaftFitClass) ?? preset.fitRows[1];
  const boreUpper = b.boreDeviation?.[0] ?? 0;
  const boreLower = b.boreDeviation?.[1] ?? -0.01;
  // Positive interference (µm) when shaft > bore
  const fitMinInterferenceUm = Math.round((fitRow.lower - boreUpper) * 1000);
  const fitMaxInterferenceUm = Math.round((fitRow.upper - boreLower) * 1000);

  let error: string | null = null;
  if (!abutmentOk) {
    error = `Shoulder Ø${input.shoulderDiaMM.toFixed(1)} mm outside bearing abutment [${daMinMM.toFixed(1)}, ${daMaxMM.toFixed(1)}] mm.`;
  } else if (!filletOk) {
    error = `Shoulder fillet r=${input.shoulderFilletMM.toFixed(2)} mm exceeds bearing ra_max=${raMaxMM.toFixed(2)} mm.`;
  }

  return {
    valid: error === null,
    error,
    designation: b.designation ?? b.id,
    boreMM: b.bore,
    outsideMM: b.outside,
    widthMM: b.width,
    daMinMM,
    daMaxMM,
    raMaxMM,
    abutmentOk,
    filletOk,
    fitMinInterferenceUm,
    fitMaxInterferenceUm,
    bodyCountPlanned: 2 + (input.includeKey ? 1 : 0) + (input.includeRing ? 1 : 0),
  };
}

export function buildSeatedBearingAsmDoc(
  input: SeatedBearingAsmInput,
): SeatedBearingAsmBuildResult {
  const evalRes = evaluateSeatedBearingAsm(input);
  if (!evalRes.valid) {
    throw new Error(evalRes.error || 'Invalid bearing seat abutment geometry.');
  }

  const preset = getSeatedBearingPreset(input.presetId);
  const b = preset.bearing;
  const step1Len = b.width + 24;
  const step2Len = 30;
  const step3Len = 26;
  const fitRow =
    preset.fitRows.find((r) => r.class === input.shaftFitClass) ?? preset.fitRows[1];

  let doc: StudioDoc = {
    ...emptyDoc(),
    bearings: { version: 1, rows: [b] },
    fits: {
      version: 1,
      tables: [
        {
          id: 'iso-seat-fits',
          rows: [
            {
              class: fitRow.class,
              over: b.bore - 5,
              upTo: b.bore + 10,
              upper: fitRow.upper,
              lower: fitRow.lower,
              estimate: true,
            },
          ],
        },
      ],
    },
  };

  doc = withNode(doc, {
    kind: 'shaft',
    generator: 'shaft@0',
    center: [0, 0],
    steps: [
      {
        diameter: b.bore,
        length: step1Len,
        ...(input.shoulderFilletMM > 0 ? { fillet: input.shoulderFilletMM } : {}),
        ...(input.includeKey
          ? {
              keyseats: [
                {
                  width: preset.keyWidthMM,
                  depth: preset.keyDepthMM,
                  length: 14,
                  offset: 4,
                  ends: 'square',
                },
              ],
            }
          : {}),
      },
      {
        diameter: input.shoulderDiaMM,
        length: step2Len,
        ...(input.shoulderFilletMM > 0 ? { fillet: input.shoulderFilletMM } : {}),
      },
      {
        diameter: b.bore,
        length: step3Len,
        ...(input.includeRing
          ? {
              grooves: [
                {
                  diameter: preset.ringGrooveDiaMM,
                  width: preset.ringGrooveWidthMM,
                  at: 10,
                },
              ],
            }
          : {}),
      },
    ],
    chamfers: [0.8, 0.8],
  });

  doc = withNode(doc, {
    kind: 'bearing',
    row: b.id,
    shaft: 0,
    step: 1,
    against: 'end',
    shaftClass: fitRow.class,
  });

  if (input.includeKey) {
    doc = withNode(doc, {
      kind: 'key',
      shaft: 0,
      keyseat: 1,
      height: preset.keyHeightMM,
      ends: 'square',
    });
  }

  if (input.includeRing) {
    doc = withNode(doc, {
      kind: 'retaining-ring',
      shaft: 0,
      groove: 1,
      thickness: +(preset.ringGrooveWidthMM - 0.1).toFixed(2),
      outerDiameter: preset.ringOuterDiaMM,
    });
  }

  const ev = evaluateDoc(doc, 2, 4, false);
  if (!ev.ok) {
    throw new Error(ev.error.detail || 'Seated bearing assembly evaluation refused.');
  }
  const totalVolumeMM3 = ev.bodies.reduce((s, body) => s + (body.volume ?? 0), 0);
  const totalFaces = ev.bodies.reduce((s, body) => s + body.mesh.faces.length, 0);

  return {
    doc,
    bodyCount: ev.bodies.length,
    totalVolumeMM3,
    totalFaces,
    summary: `${b.designation ?? b.id} (${fitRow.class}) · ${ev.bodies.length} solids`,
  };
}
