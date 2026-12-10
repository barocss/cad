import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  couplingEnvelope,
  type CouplingRow,
} from '@barocss/cad-parts/drives';
import {
  buildHexStandoff,
  type HexStandoffStyle,
} from '@barocss/cad-parts/hardware';

export type Hardware3dMode = 'standoff' | 'coupling';
export type StandoffPresetId = 'm3-ff-12' | 'm3-mf-15' | 'm4-mf-20';
export type CouplingPresetId = 'rigid-10-12' | 'rigid-14-14' | 'rigid-16-20';

export interface StandoffInput {
  readonly style: HexStandoffStyle;
  readonly acrossFlatsMM: number;
  readonly bodyHeightMM: number;
  readonly boreDiameterMM: number;
  readonly studDiameterMM: number;
  readonly studLengthMM: number;
}

export interface StandoffPreset {
  readonly id: StandoffPresetId;
  readonly label: string;
  readonly input: StandoffInput;
}

export interface CouplingInput {
  readonly outsideDiaMM: number;
  readonly lengthMM: number;
  readonly bore1MM: number;
  readonly bore2MM: number;
  readonly boreStepMM: number;
}

export interface CouplingPreset {
  readonly id: CouplingPresetId;
  readonly label: string;
  readonly input: CouplingInput;
}

export interface StandoffEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly acrossCornersMM: number;
  readonly totalHeightMM: number;
  readonly minWallMM: number;
  readonly approxVolumeMM3: number;
}

export interface CouplingEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly outsideDiaMM: number;
  readonly lengthMM: number;
  readonly minWallMM: number;
  readonly approxVolumeMM3: number;
}

export interface Hardware3dBuildResult {
  readonly doc: StudioDoc;
  readonly volumeMM3: number;
  readonly faceCount: number;
  readonly label: string;
}

export const STANDOFF_STYLE_OPTIONS: readonly {
  readonly value: HexStandoffStyle;
  readonly label: string;
}[] = [
  { value: 'female-female', label: 'Female–Female Spacer' },
  { value: 'male-female', label: 'Male–Female Stud Standoff' },
];

export const STANDOFF_PRESETS: readonly StandoffPreset[] = [
  {
    id: 'm3-ff-12',
    label: 'M3 Female–Female (AF 5.5 × 12 mm)',
    input: {
      style: 'female-female',
      acrossFlatsMM: 5.5,
      bodyHeightMM: 12,
      boreDiameterMM: 2.5,
      studDiameterMM: 3.0,
      studLengthMM: 6,
    },
  },
  {
    id: 'm3-mf-15',
    label: 'M3 Male–Female (AF 5.5 × 15 + 6 mm)',
    input: {
      style: 'male-female',
      acrossFlatsMM: 5.5,
      bodyHeightMM: 15,
      boreDiameterMM: 2.5,
      studDiameterMM: 3.0,
      studLengthMM: 6,
    },
  },
  {
    id: 'm4-mf-20',
    label: 'M4 Male–Female (AF 7.0 × 20 + 8 mm)',
    input: {
      style: 'male-female',
      acrossFlatsMM: 7.0,
      bodyHeightMM: 20,
      boreDiameterMM: 3.3,
      studDiameterMM: 4.0,
      studLengthMM: 8,
    },
  },
];

export const COUPLING_PRESETS: readonly CouplingPreset[] = [
  {
    id: 'rigid-10-12',
    label: 'Stepped Rigid Ø10→Ø12 (OD 25 × 35 mm)',
    input: {
      outsideDiaMM: 25,
      lengthMM: 35,
      bore1MM: 10,
      bore2MM: 12,
      boreStepMM: 17.5,
    },
  },
  {
    id: 'rigid-14-14',
    label: 'Symmetric Rigid Ø14/Ø14 (OD 32 × 44 mm)',
    input: {
      outsideDiaMM: 32,
      lengthMM: 44,
      bore1MM: 14,
      bore2MM: 14,
      boreStepMM: 22,
    },
  },
  {
    id: 'rigid-16-20',
    label: 'Heavy Reducer Ø16→Ø20 (OD 42 × 54 mm)',
    input: {
      outsideDiaMM: 42,
      lengthMM: 54,
      bore1MM: 16,
      bore2MM: 20,
      boreStepMM: 27,
    },
  },
];

export function getStandoffPreset(id: StandoffPresetId): StandoffPreset {
  return STANDOFF_PRESETS.find((p) => p.id === id) ?? STANDOFF_PRESETS[0];
}

export function getCouplingPreset(id: CouplingPresetId): CouplingPreset {
  return COUPLING_PRESETS.find((p) => p.id === id) ?? COUPLING_PRESETS[0];
}

export function evaluateStandoffPanel(input: StandoffInput): StandoffEvalResult {
  const acrossCornersMM = (2 * input.acrossFlatsMM) / Math.sqrt(3);
  const totalHeightMM =
    input.style === 'male-female' ? input.bodyHeightMM + input.studLengthMM : input.bodyHeightMM;
  const minWallMM = (input.acrossFlatsMM - input.boreDiameterMM) / 2;
  const hexArea = (Math.sqrt(3) / 2) * input.acrossFlatsMM * input.acrossFlatsMM;
  const boreArea = Math.PI * (input.boreDiameterMM / 2) ** 2;
  const studVol =
    input.style === 'male-female'
      ? Math.PI * (input.studDiameterMM / 2) ** 2 * input.studLengthMM
      : 0;
  const boreLen = input.style === 'male-female' ? input.bodyHeightMM * 0.65 : input.bodyHeightMM;
  const approxVolumeMM3 = Math.max(0, hexArea * input.bodyHeightMM - boreArea * boreLen + studVol);

  if (input.boreDiameterMM >= input.acrossFlatsMM - 0.6) {
    return {
      valid: false,
      error: 'Bore diameter leaves insufficient hex wall thickness (< 0.3 mm).',
      acrossCornersMM,
      totalHeightMM,
      minWallMM,
      approxVolumeMM3,
    };
  }
  if (input.style === 'male-female' && input.studDiameterMM >= input.acrossFlatsMM) {
    return {
      valid: false,
      error: 'Male stud diameter must be smaller than hex across-flats.',
      acrossCornersMM,
      totalHeightMM,
      minWallMM,
      approxVolumeMM3,
    };
  }
  return {
    valid: true,
    error: null,
    acrossCornersMM,
    totalHeightMM,
    minWallMM,
    approxVolumeMM3,
  };
}

export function buildStandoffStudioDoc(input: StandoffInput): Hardware3dBuildResult {
  const res = buildHexStandoff({
    id: `standoff_${input.style}`,
    style: input.style,
    acrossFlats: input.acrossFlatsMM,
    bodyHeight: input.bodyHeightMM,
    boreDiameter: input.boreDiameterMM,
    ...(input.style === 'male-female'
      ? {
          studDiameter: input.studDiameterMM,
          studLength: input.studLengthMM,
        }
      : {}),
  });
  const doc = withNode(emptyDoc(), {
    kind: 'base-feature',
    name: `Hex_Standoff_${input.style === 'male-female' ? 'MF' : 'FF'}`,
    brep: res.brep,
    units: 'mm',
  });
  const ev = evaluateDoc(doc, 1, 4, false);
  if (!ev.ok || !ev.bodies[0]) {
    throw new Error(ev.ok ? 'Standoff produced no solid body.' : ev.error.detail);
  }
  return {
    doc,
    volumeMM3: ev.bodies[0].volume ?? 0,
    faceCount: ev.bodies[0].mesh.faces.length,
    label: `Hex Standoff (AF ${input.acrossFlatsMM} × H ${res.totalHeight.toFixed(1)} mm)`,
  };
}

function makeCouplingRow(input: CouplingInput): CouplingRow {
  return {
    kind: 'coupling',
    id: 'rigid-cpl',
    type: 'rigid-sleeve',
    outside: input.outsideDiaMM,
    length: input.lengthMM,
    bore: [input.bore1MM, input.bore2MM],
    boreStep: Math.max(2, Math.min(input.lengthMM - 2, input.boreStepMM)),
    estimate: true,
  };
}

export function evaluateCouplingPanel(input: CouplingInput): CouplingEvalResult {
  const maxBore = Math.max(input.bore1MM, input.bore2MM);
  const minWallMM = (input.outsideDiaMM - maxBore) / 2;
  const step = Math.max(2, Math.min(input.lengthMM - 2, input.boreStepMM));
  const outerVol = Math.PI * (input.outsideDiaMM / 2) ** 2 * input.lengthMM;
  const b1Vol = Math.PI * (input.bore1MM / 2) ** 2 * step;
  const b2Vol = Math.PI * (input.bore2MM / 2) ** 2 * (input.lengthMM - step);
  const approxVolumeMM3 = Math.max(0, outerVol - b1Vol - b2Vol);

  try {
    couplingEnvelope(makeCouplingRow(input));
    return {
      valid: true,
      error: null,
      outsideDiaMM: input.outsideDiaMM,
      lengthMM: input.lengthMM,
      minWallMM,
      approxVolumeMM3,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      outsideDiaMM: input.outsideDiaMM,
      lengthMM: input.lengthMM,
      minWallMM,
      approxVolumeMM3,
    };
  }
}

export function buildCouplingStudioDoc(input: CouplingInput): Hardware3dBuildResult {
  const row = makeCouplingRow(input);
  let doc: StudioDoc = {
    ...emptyDoc(),
    drives: { version: 1, rows: [row] },
  };
  doc = withNode(doc, {
    kind: 'coupling',
    row: row.id,
    center: [0, 0],
    generator: 'coupling@0',
  });
  const ev = evaluateDoc(doc, 1, 4, false);
  if (!ev.ok || !ev.bodies[0]) {
    throw new Error(ev.ok ? 'Coupling produced no solid body.' : ev.error.detail);
  }
  return {
    doc,
    volumeMM3: ev.bodies[0].volume ?? 0,
    faceCount: ev.bodies[0].mesh.faces.length,
    label: `Rigid Coupling Ø${input.bore1MM}/Ø${input.bore2MM} × L${input.lengthMM} mm`,
  };
}
