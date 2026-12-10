import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  shaftSolid,
  type ShaftReport,
  type ShaftSpec,
} from '@barocss/cad-parts/shafts';

export type Shaft3dPresetId = 'gearbox-input' | 'motor-drive' | 'spindle-arbor';
export type KeyseatEndStyle = 'end-mill' | 'square';

export interface Shaft3dInput {
  readonly driveDiaMM: number;
  readonly driveLenMM: number;
  readonly centerDiaMM: number;
  readonly centerLenMM: number;
  readonly tailDiaMM: number;
  readonly tailLenMM: number;
  readonly shoulderFilletMM: number;
  readonly endChamferMM: number;
  readonly includeKeyseat: boolean;
  readonly keyWidthMM: number;
  readonly keyDepthMM: number;
  readonly keyLengthMM: number;
  readonly keyEnds: KeyseatEndStyle;
  readonly includeGroove: boolean;
  readonly grooveWidthMM: number;
  readonly grooveDepthMM: number;
  readonly includeCrossHole: boolean;
  readonly crossHoleDiaMM: number;
}

export interface Shaft3dPreset {
  readonly id: Shaft3dPresetId;
  readonly label: string;
  readonly summary: string;
  readonly input: Shaft3dInput;
}

export interface Shaft3dDiagramRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Shaft3dDiagram {
  readonly width: number;
  readonly height: number;
  readonly centerY: number;
  readonly stepRects: readonly Shaft3dDiagramRect[];
  readonly keyseatRect: Shaft3dDiagramRect | null;
  readonly grooveRects: readonly Shaft3dDiagramRect[];
  readonly holeCircle: { readonly cx: number; readonly cy: number; readonly r: number } | null;
}

export interface Shaft3dEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly spec: ShaftSpec | null;
  readonly report: ShaftReport | null;
  readonly approxMassG: number;
  readonly totalLengthMM: number;
  readonly maxDiameterMM: number;
  readonly diagram: Shaft3dDiagram;
}

export interface Shaft3dBuildResult {
  readonly doc: StudioDoc;
  readonly volumeMM3: number;
  readonly faceCount: number;
  readonly totalLengthMM: number;
  readonly featureCount: number;
}

export const KEYSEAT_END_OPTIONS: readonly {
  readonly value: KeyseatEndStyle;
  readonly label: string;
}[] = [
  { value: 'end-mill', label: 'End-Mill (Rounded DIN 6885)' },
  { value: 'square', label: 'Square Sled-Runner' },
];

export const SHAFT_3D_PRESETS: readonly Shaft3dPreset[] = [
  {
    id: 'gearbox-input',
    label: 'Gearbox Input (Ø20/32/20 · Key+Groove)',
    summary: '3-step input shaft with DIN keyseat on drive journal, retaining-ring groove & pin hole',
    input: {
      driveDiaMM: 20,
      driveLenMM: 34,
      centerDiaMM: 32,
      centerLenMM: 42,
      tailDiaMM: 20,
      tailLenMM: 28,
      shoulderFilletMM: 1.5,
      endChamferMM: 1.0,
      includeKeyseat: true,
      keyWidthMM: 6,
      keyDepthMM: 3.5,
      keyLengthMM: 20,
      keyEnds: 'end-mill',
      includeGroove: true,
      grooveWidthMM: 2.0,
      grooveDepthMM: 1.2,
      includeCrossHole: true,
      crossHoleDiaMM: 4.0,
    },
  },
  {
    id: 'motor-drive',
    label: 'Servo Motor Shaft (Ø16/24/14 · Keyed)',
    summary: 'Compact high-speed stepped rotor shaft with square keyseat and snap-ring seat',
    input: {
      driveDiaMM: 16,
      driveLenMM: 28,
      centerDiaMM: 24,
      centerLenMM: 36,
      tailDiaMM: 14,
      tailLenMM: 22,
      shoulderFilletMM: 1.0,
      endChamferMM: 0.8,
      includeKeyseat: true,
      keyWidthMM: 5,
      keyDepthMM: 3.0,
      keyLengthMM: 16,
      keyEnds: 'square',
      includeGroove: true,
      grooveWidthMM: 1.5,
      grooveDepthMM: 1.0,
      includeCrossHole: false,
      crossHoleDiaMM: 3.0,
    },
  },
  {
    id: 'spindle-arbor',
    label: 'Spindle Arbor (Ø24/40/24 · Heavy)',
    summary: 'Heavy CNC spindle arbor with dual retaining-ring groove and cross-locking pin bore',
    input: {
      driveDiaMM: 24,
      driveLenMM: 40,
      centerDiaMM: 40,
      centerLenMM: 50,
      tailDiaMM: 24,
      tailLenMM: 34,
      shoulderFilletMM: 2.0,
      endChamferMM: 1.5,
      includeKeyseat: true,
      keyWidthMM: 8,
      keyDepthMM: 4.0,
      keyLengthMM: 24,
      keyEnds: 'end-mill',
      includeGroove: true,
      grooveWidthMM: 2.2,
      grooveDepthMM: 1.4,
      includeCrossHole: true,
      crossHoleDiaMM: 5.0,
    },
  },
];

const STEEL_DENSITY_G_PER_MM3 = 7.85e-3;
const SHAFT_CENTER_XY: readonly [number, number] = [0, 0];

export function getShaft3dPreset(id: Shaft3dPresetId): Shaft3dPreset {
  return SHAFT_3D_PRESETS.find((p) => p.id === id) ?? SHAFT_3D_PRESETS[0];
}

export function buildShaftSpec(input: Shaft3dInput): ShaftSpec {
  const driveDia = Math.max(8, input.driveDiaMM);
  const driveLen = Math.max(12, input.driveLenMM);
  const centerDia = Math.max(driveDia + 4, input.centerDiaMM);
  const centerLen = Math.max(14, input.centerLenMM);
  const tailDia = Math.max(8, Math.min(centerDia - 2, input.tailDiaMM));
  const tailLen = Math.max(12, input.tailLenMM);

  const maxFillet0 = Math.max(0.2, Math.min((centerDia - driveDia) / 2 - 0.5, driveLen * 0.25));
  const maxFillet1 = Math.max(0.2, Math.min((centerDia - tailDia) / 2 - 0.5, tailLen * 0.25));
  const fillet0 = input.shoulderFilletMM > 0 ? Math.min(input.shoulderFilletMM, maxFillet0) : undefined;
  const fillet1 = input.shoulderFilletMM > 0 ? Math.min(input.shoulderFilletMM, maxFillet1) : undefined;
  const chamfer = Math.max(0, Math.min(input.endChamferMM, Math.min(driveDia, tailDia) * 0.15));

  const keyOffset = Math.max(chamfer + 2, 3);
  const keyLength = Math.min(input.keyLengthMM, Math.max(4, driveLen - keyOffset - (fillet0 ?? 0) - 2));
  const keyseats = input.includeKeyseat
    ? [
        {
          width: Math.min(input.keyWidthMM, driveDia * 0.4),
          depth: Math.min(input.keyDepthMM, driveDia * 0.25),
          length: keyLength,
          offset: keyOffset,
          ends: input.keyEnds,
        },
      ]
    : undefined;

  const grooveAt = Math.max((fillet1 ?? 0) + 3, Math.min(tailLen - chamfer - input.grooveWidthMM - 2, tailLen * 0.45));
  const grooveDia = Math.max(4, tailDia - 2 * input.grooveDepthMM);
  const grooves = input.includeGroove
    ? [
        {
          diameter: grooveDia,
          width: Math.min(input.grooveWidthMM, tailLen * 0.25),
          at: grooveAt,
        },
      ]
    : undefined;

  const holes = input.includeCrossHole
    ? [
        {
          diameter: Math.min(input.crossHoleDiaMM, centerDia * 0.35),
          at: driveLen + centerLen * 0.5,
          angle: 90,
        },
      ]
    : undefined;

  return {
    steps: [
      {
        diameter: driveDia,
        length: driveLen,
        ...(fillet0 !== undefined ? { fillet: fillet0 } : {}),
        ...(keyseats ? { keyseats } : {}),
      },
      {
        diameter: centerDia,
        length: centerLen,
        ...(fillet1 !== undefined ? { fillet: fillet1 } : {}),
      },
      {
        diameter: tailDia,
        length: tailLen,
        ...(grooves ? { grooves } : {}),
      },
    ],
    ...(chamfer > 0 ? { chamfers: [chamfer, chamfer] as const } : {}),
    ...(holes ? { holes } : {}),
  };
}

function buildShaftDiagram(spec: ShaftSpec): Shaft3dDiagram {
  const width = 224;
  const height = 104;
  const padX = 14;
  const padY = 14;
  const centerY = height / 2;

  const totalLen = spec.steps.reduce((s, st) => s + st.length, 0);
  const maxDia = Math.max(...spec.steps.map((st) => st.diameter), 1);
  const scaleX = (width - padX * 2) / Math.max(1, totalLen);
  const scaleY = (height - padY * 2) / maxDia;

  const stepRects: Shaft3dDiagramRect[] = [];
  let keyseatRect: Shaft3dDiagramRect | null = null;
  const grooveRects: Shaft3dDiagramRect[] = [];

  let z = 0;
  for (const st of spec.steps) {
    const x = padX + z * scaleX;
    const w = st.length * scaleX;
    const h = st.diameter * scaleY;
    const y = centerY - h / 2;
    stepRects.push({ x, y, w, h });

    if (st.keyseats && st.keyseats.length > 0) {
      const ks = st.keyseats[0];
      keyseatRect = {
        x: padX + (z + ks.offset) * scaleX,
        y: y + 1,
        w: Math.max(4, ks.length * scaleX),
        h: Math.max(3, ks.depth * scaleY),
      };
    }

    if (st.grooves && st.grooves.length > 0) {
      const gr = st.grooves[0];
      const gx = padX + (z + gr.at) * scaleX;
      const gw = Math.max(2.5, gr.width * scaleX);
      const gd = Math.max(2, ((st.diameter - gr.diameter) / 2) * scaleY);
      grooveRects.push({ x: gx, y, w: gw, h: gd });
      grooveRects.push({ x: gx, y: y + h - gd, w: gw, h: gd });
    }

    z += st.length;
  }

  let holeCircle: Shaft3dDiagram['holeCircle'] = null;
  if (spec.holes && spec.holes.length > 0) {
    const h = spec.holes[0];
    holeCircle = {
      cx: padX + h.at * scaleX,
      cy: centerY,
      r: Math.max(2.5, (h.diameter / 2) * Math.min(scaleX, scaleY)),
    };
  }

  return {
    width,
    height,
    centerY,
    stepRects,
    keyseatRect,
    grooveRects,
    holeCircle,
  };
}

export function evaluateShaft3dPanel(input: Shaft3dInput): Shaft3dEvalResult {
  const spec = buildShaftSpec(input);
  const diagram = buildShaftDiagram(spec);
  const totalLengthMM = spec.steps.reduce((s, st) => s + st.length, 0);
  const maxDiameterMM = Math.max(...spec.steps.map((st) => st.diameter));
  const approxVolMM3 = spec.steps.reduce(
    (s, st) => s + Math.PI * (st.diameter / 2) ** 2 * st.length,
    0,
  );

  try {
    const built = shaftSolid(spec);
    return {
      valid: true,
      error: null,
      spec,
      report: built.report,
      approxMassG: approxVolMM3 * STEEL_DENSITY_G_PER_MM3,
      totalLengthMM: built.report.length,
      maxDiameterMM,
      diagram,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      spec,
      report: null,
      approxMassG: approxVolMM3 * STEEL_DENSITY_G_PER_MM3,
      totalLengthMM,
      maxDiameterMM,
      diagram,
    };
  }
}

export function buildShaft3dStudioDoc(input: Shaft3dInput): Shaft3dBuildResult {
  const spec = buildShaftSpec(input);
  const doc = withNode(emptyDoc(), {
    kind: 'shaft',
    generator: 'shaft@0',
    center: [...SHAFT_CENTER_XY],
    steps: spec.steps.map((st) => ({
      diameter: st.diameter,
      length: st.length,
      ...(st.fillet !== undefined ? { fillet: st.fillet } : {}),
      ...(st.grooves
        ? {
            grooves: st.grooves.map((g) => ({
              diameter: g.diameter,
              width: g.width,
              at: g.at,
            })),
          }
        : {}),
      ...(st.keyseats
        ? {
            keyseats: st.keyseats.map((k) => ({
              width: k.width,
              depth: k.depth,
              length: k.length,
              offset: k.offset,
              ...(k.ends ? { ends: k.ends } : {}),
            })),
          }
        : {}),
    })),
    ...(spec.chamfers ? { chamfers: [spec.chamfers[0], spec.chamfers[1]] as [number, number] } : {}),
    ...(spec.holes
      ? {
          holes: spec.holes.map((h) => ({
            diameter: h.diameter,
            at: h.at,
            ...(h.angle !== undefined ? { angle: h.angle } : {}),
          })),
        }
      : {}),
  });

  const ev = evaluateDoc(doc, 1, 4, false);
  if (!ev.ok) {
    throw new Error(ev.error.detail || '3D stepped shaft generation refused.');
  }
  const body = ev.bodies[0];
  if (!body) {
    throw new Error('3D stepped shaft produced no solid body.');
  }

  const featureCount =
    spec.steps.length +
    (input.includeKeyseat ? 1 : 0) +
    (input.includeGroove ? 1 : 0) +
    (input.includeCrossHole ? 1 : 0);

  return {
    doc,
    volumeMM3: body.volume ?? 0,
    faceCount: body.mesh.faces.length,
    totalLengthMM: spec.steps.reduce((s, st) => s + st.length, 0),
    featureCount,
  };
}
