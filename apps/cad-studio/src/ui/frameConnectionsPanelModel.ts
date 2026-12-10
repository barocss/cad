import { brepMassProperties, type Brep } from '@barocss/cad';
import {
  buildFrameBasePlate,
  buildFrameClampSolid,
  buildFrameLugSolids,
  buildFrameSplicePlate,
  computeFrameSpliceBoltCenters,
  type FrameBasePlateBoltPattern,
  type FrameClampStyle,
  type FrameLugStyle,
} from '@barocss/cad-frames';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type FrameConnectionKind =
  | 'base-plate'
  | 'splice-plate'
  | 'lifting-lug'
  | 'tube-clamp';

export interface FrameConnectionPresetMeta {
  readonly id: FrameConnectionKind;
  readonly label: string;
  readonly bodyName: string;
  readonly defaultWidthMM: number;
  readonly defaultLengthMM: number;
  readonly defaultThickMM: number;
  readonly defaultHoleDiaMM: number;
}

export const FRAME_CONNECTION_PRESETS: readonly FrameConnectionPresetMeta[] = [
  {
    id: 'base-plate',
    label: 'Bolted Column Base Plate (4-Bolt)',
    bodyName: 'Frame_Base_Plate',
    defaultWidthMM: 120,
    defaultLengthMM: 120,
    defaultThickMM: 12,
    defaultHoleDiaMM: 14,
  },
  {
    id: 'splice-plate',
    label: 'Beam Splice / Fish Plate (AISC)',
    bodyName: 'Frame_Splice_Plate',
    defaultWidthMM: 80,
    defaultLengthMM: 180,
    defaultThickMM: 10,
    defaultHoleDiaMM: 12,
  },
  {
    id: 'lifting-lug',
    label: 'Twin Clevis Lifting Lug (Pin Ear)',
    bodyName: 'Frame_Clevis_Lug',
    defaultWidthMM: 44,
    defaultLengthMM: 52,
    defaultThickMM: 10,
    defaultHoleDiaMM: 18,
  },
  {
    id: 'tube-clamp',
    label: 'DIN 3567 U-Strap Tube Saddle Clamp',
    bodyName: 'Frame_Tube_Clamp',
    defaultWidthMM: 32,
    defaultLengthMM: 36,
    defaultThickMM: 4,
    defaultHoleDiaMM: 9,
  },
];

export const BASE_PLATE_PATTERN_OPTIONS: readonly {
  readonly value: FrameBasePlateBoltPattern;
  readonly label: string;
}[] = [
  { value: '4-bolt', label: '4-Bolt Anchor' },
  { value: '2-bolt', label: '2-Bolt Anchor' },
  { value: 'none', label: 'Plain Pad' },
];

export const LUG_STYLE_OPTIONS: readonly {
  readonly value: FrameLugStyle;
  readonly label: string;
}[] = [
  { value: 'clevis', label: 'Twin Clevis' },
  { value: 'single', label: 'Single Ear' },
];

export const CLAMP_STYLE_OPTIONS: readonly {
  readonly value: FrameClampStyle;
  readonly label: string;
}[] = [
  { value: 'u-strap', label: 'U-Strap (2 Ears)' },
  { value: 'p-clip', label: 'P-Clip (1 Ear)' },
];

export interface FrameConnectionInput {
  readonly kind: FrameConnectionKind;
  readonly widthMM: number;
  readonly lengthMM: number;
  readonly thicknessMM: number;
  readonly holeDiaMM: number;
  readonly boltPattern: FrameBasePlateBoltPattern;
  readonly lugStyle: FrameLugStyle;
  readonly clampStyle: FrameClampStyle;
}

export const FRAME_CONNECTION_DEFAULTS: FrameConnectionInput = {
  kind: 'base-plate',
  widthMM: 120,
  lengthMM: 120,
  thicknessMM: 12,
  holeDiaMM: 14,
  boltPattern: '4-bolt',
  lugStyle: 'clevis',
  clampStyle: 'u-strap',
};

const STEEL_DENSITY_G_PER_MM3 = 7.85e-3;

const XY_WORLD_FRAME = {
  origin: [0, 0, 0] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
  uAxis: [1, 0, 0] as [number, number, number],
  vAxis: [0, 1, 0] as [number, number, number],
  basisX: [1, 0, 0] as [number, number, number],
  basisY: [0, 1, 0] as [number, number, number],
  vSign: 1 as const,
  cardinalAxis: 'z' as const,
  cardinalSign: 1 as const,
  faces: [] as const,
};

function throwFail(_code: string, detail: string): never {
  throw new Error(detail);
}

export interface FrameConnectionEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly bodyName: string;
  readonly breps: readonly Brep[];
  readonly solidCount: number;
  readonly totalFaces: number;
  readonly volumeCM3: number;
  readonly steelMassG: number;
  readonly boltCount: number;
  readonly boltCentersXY: readonly (readonly [number, number])[];
}

export function getFrameConnectionPreset(
  id: FrameConnectionKind,
): FrameConnectionPresetMeta {
  return (
    FRAME_CONNECTION_PRESETS.find((p) => p.id === id) ??
    FRAME_CONNECTION_PRESETS[0]
  );
}

export function evaluateFrameConnection(
  input: FrameConnectionInput,
): FrameConnectionEvalResult {
  const preset = getFrameConnectionPreset(input.kind);
  const w = Math.max(16, input.widthMM);
  const l = Math.max(16, input.lengthMM);
  const t = Math.max(2, input.thicknessMM);
  const d = Math.max(4, input.holeDiaMM);

  try {
    let breps: Brep[] = [];
    let boltCentersXY: (readonly [number, number])[] = [];

    if (input.kind === 'base-plate') {
      const margin = Math.max(d * 1.15, Math.min(w, l) * 0.16);
      const bp = buildFrameBasePlate(
        XY_WORLD_FRAME,
        {
          center: [0, 0],
          width: w,
          length: l,
          thickness: t,
          cornerRadius: Math.min(10, Math.min(w, l) * 0.12),
          boltPattern: input.boltPattern,
          boltHoleDiameter: d,
          boltMargin: margin,
          angleDeg: 0,
          embed: 0,
        },
        'base_plate',
        throwFail,
      );
      breps = [bp];
      if (input.boltPattern === '4-bolt') {
        const bx = w / 2 - margin;
        const by = l / 2 - margin;
        boltCentersXY = [
          [-bx, -by],
          [bx, -by],
          [bx, by],
          [-bx, by],
        ];
      } else if (input.boltPattern === '2-bolt') {
        const bx = w / 2 - margin;
        boltCentersXY = [
          [-bx, 0],
          [bx, 0],
        ];
      }
    } else if (input.kind === 'splice-plate') {
      const seamSpan = Math.max(d * 2.4, l * 0.22);
      const pitch = Math.max(d * 2.2, (l - seamSpan - d * 3) / 2);
      const gauge = Math.max(d * 2.1, w * 0.48);
      const rows = w >= d * 4.5 ? (2 as const) : (1 as const);
      const params = {
        center: [0, 0] as [number, number],
        length: l,
        width: w,
        thickness: t,
        chamfer: Math.min(8, Math.min(w, l) * 0.08),
        boltDiameter: d,
        boltsPerSide: 2,
        boltRows: rows,
        seamSpan,
        boltPitch: Math.min(pitch, (l - seamSpan) * 0.35),
        rowGauge: Math.min(gauge, w - d * 2.2),
        angleDeg: 0,
        embed: 0,
      };
      const sp = buildFrameSplicePlate(
        XY_WORLD_FRAME,
        params,
        'splice_plate',
        throwFail,
      );
      breps = [sp];
      boltCentersXY = computeFrameSpliceBoltCenters(params, throwFail);
    } else if (input.kind === 'lifting-lug') {
      const res = buildFrameLugSolids(
        XY_WORLD_FRAME,
        {
          center: [0, 0],
          style: input.lugStyle,
          width: w,
          height: l,
          thickness: t,
          holeDiameter: Math.min(d, w * 0.55),
          clevisGap: Math.max(12, t * 1.8),
          angleDeg: 0,
          embed: 0,
        },
        'lifting_lug',
        throwFail,
      );
      breps = [...res.ears, ...(res.basePad ? [res.basePad] : [])];
      boltCentersXY = [[0, 0]];
    } else {
      const clamp = buildFrameClampSolid(
        XY_WORLD_FRAME,
        {
          center: [0, 0],
          style: input.clampStyle,
          tubeDiameter: Math.max(12, w),
          bandWidth: Math.max(14, l),
          thickness: Math.max(2, Math.min(8, t)),
          earLength: Math.max(18, d * 2.4),
          boltHoleDiameter: d,
          standoff: 0,
          angleDeg: 0,
          embed: 0,
        },
        'tube_clamp',
        throwFail,
      );
      breps = [clamp];
      const earX = Math.max(12, w) * 0.5 + Math.max(2, Math.min(8, t)) + Math.max(18, d * 2.4) * 0.5;
      boltCentersXY =
        input.clampStyle === 'u-strap' ? [[-earX, 0], [earX, 0]] : [[earX, 0]];
    }

    let totalFaces = 0;
    let totalVolumeMM3 = 0;
    for (const b of breps) {
      totalFaces += b.faces.length;
      totalVolumeMM3 += Math.abs(brepMassProperties(b, STEEL_DENSITY_G_PER_MM3).volume);
    }

    return {
      valid: true,
      error: null,
      bodyName: preset.bodyName,
      breps,
      solidCount: breps.length,
      totalFaces,
      volumeCM3: totalVolumeMM3 / 1000,
      steelMassG: totalVolumeMM3 * STEEL_DENSITY_G_PER_MM3,
      boltCount: boltCentersXY.length,
      boltCentersXY,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      bodyName: preset.bodyName,
      breps: [],
      solidCount: 0,
      totalFaces: 0,
      volumeCM3: 0,
      steelMassG: 0,
      boltCount: 0,
      boltCentersXY: [],
    };
  }
}

export function buildFrameConnectionStudioDoc(
  res: FrameConnectionEvalResult,
): StudioDoc {
  if (!res.valid || res.breps.length === 0) {
    throw new Error(res.error ?? 'No valid structural connection B-rep available.');
  }
  let doc = emptyDoc();
  for (let i = 0; i < res.breps.length; i++) {
    doc = withNode(doc, {
      kind: 'base-feature',
      name:
        res.breps.length === 1
          ? res.bodyName
          : `${res.bodyName}_${i + 1}`,
      brep: res.breps[i],
      units: 'mm',
    });
  }
  return {
    ...doc,
    parameters: {
      connectionSolids: res.solidCount,
      connectionBolts: res.boltCount,
      connectionMassG: Number(res.steelMassG.toFixed(1)),
    },
  };
}
