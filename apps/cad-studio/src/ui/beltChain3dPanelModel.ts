import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  chainLinks,
  openBeltLength,
  sprocketLimits,
  sprocketPitchDiameter,
  timingPitchDiameter,
  type ChainRow,
  type DriveRow,
  type TimingBeltRow,
  type VBeltRow,
} from '@barocss/cad-parts/drives';

export type Drive3dKind = 'timing-belt' | 'v-belt' | 'chain';
export type Drive3dPresetId = 'htd-5m-timing' | 'spa-v-belt' | 'iso-08b-chain';

export interface Drive3dInput {
  readonly kind: Drive3dKind;
  readonly driverCount: number; // teeth for timing/chain, datum Ø (mm) for v-belt
  readonly drivenCount: number; // teeth for timing/chain, datum Ø (mm) for v-belt
  readonly centerDistanceMM: number;
  readonly faceWidthMM: number;
  readonly boreMM: number;
  readonly vGrooves: number;
}

export interface Drive3dPreset {
  readonly id: Drive3dPresetId;
  readonly label: string;
  readonly summary: string;
  readonly input: Drive3dInput;
}

export interface Drive3dDiagram {
  readonly width: number;
  readonly height: number;
  readonly cx1: number;
  readonly cx2: number;
  readonly cy: number;
  readonly r1: number;
  readonly r2: number;
  readonly topLine: readonly [number, number, number, number];
  readonly botLine: readonly [number, number, number, number];
}

export interface Drive3dEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly driverPitchDiaMM: number;
  readonly drivenPitchDiaMM: number;
  readonly speedRatio: number;
  readonly beltLengthMM: number;
  readonly wrapDriverDeg: number;
  readonly wrapDrivenDeg: number;
  readonly spanAngleDeg: number;
  readonly chainLinksCount: number | null;
  readonly adjustedCenterMM: number | null;
  readonly diagram: Drive3dDiagram;
}

export interface Drive3dBuildResult {
  readonly doc: StudioDoc;
  readonly bodyCount: number;
  readonly totalVolumeMM3: number;
  readonly totalFaces: number;
}

const TIMING_5M_ROW: TimingBeltRow = {
  kind: 'timing-belt',
  id: 'htd-5m',
  pitch: 5,
  pitchLineOffset: 0.5,
  groove: [
    [-1.6, 0],
    [-1.1, 1.2],
    [1.1, 1.2],
    [1.6, 0],
  ],
  thickness: 2.2,
  estimate: true,
};

const SPA_VBELT_ROW: VBeltRow = {
  kind: 'v-belt',
  id: 'spa-v',
  angle: 38,
  datumWidth: 8.5,
  aboveDatum: 2,
  belowDatum: 9,
  spacing: 12,
  edge: 8,
  thickness: 8,
  estimate: true,
};

const ISO_08B_CHAIN_ROW: ChainRow = {
  kind: 'chain',
  id: 'iso-08b',
  pitch: 12.7,
  rollerDiameter: 8.51,
  innerWidth: 7.75,
  estimate: true,
};

export const DRIVE_3D_PRESETS: readonly Drive3dPreset[] = [
  {
    id: 'htd-5m-timing',
    label: 'Timing Belt 5M (20T → 40T · 2:1)',
    summary: 'Toothed synchronous timing pulleys + open belt band (3 watertight bodies)',
    input: {
      kind: 'timing-belt',
      driverCount: 20,
      drivenCount: 40,
      centerDistanceMM: 110,
      faceWidthMM: 15,
      boreMM: 10,
      vGrooves: 1,
    },
  },
  {
    id: 'spa-v-belt',
    label: 'V-Belt Drive SPA (Ø64 → Ø112 · 2-Groove)',
    summary: 'Dual-groove revolved V-pulleys + wrapped V-belt band (3 watertight bodies)',
    input: {
      kind: 'v-belt',
      driverCount: 64,
      drivenCount: 112,
      centerDistanceMM: 165,
      faceWidthMM: 28,
      boreMM: 16,
      vGrooves: 2,
    },
  },
  {
    id: 'iso-08b-chain',
    label: 'Roller Chain 08B (15T → 28T · Even Links)',
    summary: 'Pivot-clearance roller chain sprockets + even-link chain band (3 bodies)',
    input: {
      kind: 'chain',
      driverCount: 15,
      drivenCount: 28,
      centerDistanceMM: 180,
      faceWidthMM: 7,
      boreMM: 14,
      vGrooves: 1,
    },
  },
];

export function getDrive3dPreset(id: Drive3dPresetId): Drive3dPreset {
  return DRIVE_3D_PRESETS.find((p) => p.id === id) ?? DRIVE_3D_PRESETS[0];
}

function rowForKind(kind: Drive3dKind): DriveRow {
  if (kind === 'timing-belt') return TIMING_5M_ROW;
  if (kind === 'v-belt') return SPA_VBELT_ROW;
  return ISO_08B_CHAIN_ROW;
}

function pitchDiameters(input: Drive3dInput): { d1: number; d2: number } {
  if (input.kind === 'timing-belt') {
    const z1 = Math.max(12, Math.round(input.driverCount));
    const z2 = Math.max(12, Math.round(input.drivenCount));
    return {
      d1: timingPitchDiameter(TIMING_5M_ROW.pitch, z1),
      d2: timingPitchDiameter(TIMING_5M_ROW.pitch, z2),
    };
  }
  if (input.kind === 'chain') {
    const z1 = Math.max(9, Math.round(input.driverCount));
    const z2 = Math.max(9, Math.round(input.drivenCount));
    return {
      d1: sprocketPitchDiameter(ISO_08B_CHAIN_ROW.pitch, z1),
      d2: sprocketPitchDiameter(ISO_08B_CHAIN_ROW.pitch, z2),
    };
  }
  return {
    d1: Math.max(40, input.driverCount),
    d2: Math.max(40, input.drivenCount),
  };
}

function buildDriveDiagram(r1MM: number, r2MM: number, centerMM: number): Drive3dDiagram {
  const width = 224;
  const height = 104;
  const padX = 16;
  const padY = 14;
  const cy = height / 2;

  const totalW = Math.max(1, r1MM + centerMM + r2MM);
  const totalH = Math.max(1, 2 * Math.max(r1MM, r2MM));
  const scale = Math.min((width - padX * 2) / totalW, (height - padY * 2) / totalH);

  const r1 = Math.max(6, r1MM * scale);
  const r2 = Math.max(6, r2MM * scale);
  const cPx = centerMM * scale;
  const drawnW = r1 + cPx + r2;
  const startX = (width - drawnW) / 2;
  const cx1 = startX + r1;
  const cx2 = cx1 + cPx;

  const sinB = Math.max(-0.95, Math.min(0.95, (r2 - r1) / Math.max(1, cPx)));
  const cosB = Math.sqrt(Math.max(0.01, 1 - sinB * sinB));
  const topLine: readonly [number, number, number, number] = [
    cx1 - r1 * sinB,
    cy - r1 * cosB,
    cx2 - r2 * sinB,
    cy - r2 * cosB,
  ];
  const botLine: readonly [number, number, number, number] = [
    cx1 - r1 * sinB,
    cy + r1 * cosB,
    cx2 - r2 * sinB,
    cy + r2 * cosB,
  ];

  return { width, height, cx1, cx2, cy, r1, r2, topLine, botLine };
}

export function evaluateDrive3dPanel(input: Drive3dInput): Drive3dEvalResult {
  const { d1, d2 } = pitchDiameters(input);
  const r1 = d1 / 2;
  const r2 = d2 / 2;
  const c = Math.max(10, input.centerDistanceMM);
  const diagram = buildDriveDiagram(r1, r2, Math.max(c, r1 + r2 + 8));

  try {
    const belt = openBeltLength(r1, r2, c);
    let chainLinksCount: number | null = null;
    let adjustedCenterMM: number | null = null;
    if (input.kind === 'chain') {
      const ch = chainLinks(ISO_08B_CHAIN_ROW.pitch, r1, r2, c, 'even');
      chainLinksCount = ch.links;
      adjustedCenterMM = ch.centerDistance;
    }

    return {
      valid: true,
      error: null,
      driverPitchDiaMM: d1,
      drivenPitchDiaMM: d2,
      speedRatio: d2 / Math.max(1e-6, d1),
      beltLengthMM: belt.length,
      wrapDriverDeg: belt.wrap1,
      wrapDrivenDeg: belt.wrap2,
      spanAngleDeg: Math.abs(belt.beta),
      chainLinksCount,
      adjustedCenterMM,
      diagram,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      driverPitchDiaMM: d1,
      drivenPitchDiaMM: d2,
      speedRatio: d2 / Math.max(1e-6, d1),
      beltLengthMM: 0,
      wrapDriverDeg: 0,
      wrapDrivenDeg: 0,
      spanAngleDeg: 0,
      chainLinksCount: null,
      adjustedCenterMM: null,
      diagram,
    };
  }
}

function safeSprocketTip(teeth: number): number {
  const lim = sprocketLimits(ISO_08B_CHAIN_ROW, teeth);
  return +(lim.seatEdgeDiameter + 0.65 * (lim.pointedTipDiameter - lim.seatEdgeDiameter)).toFixed(2);
}

export function buildDrive3dStudioDoc(input: Drive3dInput): Drive3dBuildResult {
  const evalRes = evaluateDrive3dPanel(input);
  if (!evalRes.valid) {
    throw new Error(evalRes.error || 'Invalid belt/chain drive geometry.');
  }

  const row = rowForKind(input.kind);
  const c = evalRes.adjustedCenterMM ?? input.centerDistanceMM;
  const bore = Math.max(6, Math.min(input.boreMM, Math.min(evalRes.driverPitchDiaMM, evalRes.drivenPitchDiaMM) * 0.45));

  let doc: StudioDoc = {
    ...emptyDoc(),
    drives: { version: 1, rows: [row] },
  };

  if (input.kind === 'timing-belt') {
    const z1 = Math.max(12, Math.round(input.driverCount));
    const z2 = Math.max(12, Math.round(input.drivenCount));
    const width = Math.max(6, input.faceWidthMM);
    doc = withNode(doc, {
      kind: 'pulley',
      row: TIMING_5M_ROW.id,
      teeth: z1,
      width,
      bore,
      center: [0, 0],
      generator: 'pulley@0',
    });
    doc = withNode(doc, {
      kind: 'pulley',
      row: TIMING_5M_ROW.id,
      teeth: z2,
      width,
      bore,
      center: [c, 0],
      generator: 'pulley@0',
    });
    doc = withNode(doc, {
      kind: 'belt',
      row: TIMING_5M_ROW.id,
      wheels: [0, 1],
      generator: 'belt@0',
    });
  } else if (input.kind === 'v-belt') {
    const d1 = Math.max(40, input.driverCount);
    const d2 = Math.max(40, input.drivenCount);
    const grooves = Math.max(1, Math.min(4, Math.round(input.vGrooves)));
    doc = withNode(doc, {
      kind: 'pulley',
      row: SPA_VBELT_ROW.id,
      diameter: d1,
      grooves,
      bore,
      center: [0, 0],
      generator: 'pulley@0',
    });
    doc = withNode(doc, {
      kind: 'pulley',
      row: SPA_VBELT_ROW.id,
      diameter: d2,
      grooves,
      bore,
      center: [c, 0],
      generator: 'pulley@0',
    });
    doc = withNode(doc, {
      kind: 'belt',
      row: SPA_VBELT_ROW.id,
      wheels: [0, 1],
      generator: 'belt@0',
    });
  } else {
    const z1 = Math.max(9, Math.round(input.driverCount));
    const z2 = Math.max(9, Math.round(input.drivenCount));
    const width = Math.max(4, input.faceWidthMM);
    doc = withNode(doc, {
      kind: 'sprocket',
      row: ISO_08B_CHAIN_ROW.id,
      teeth: z1,
      tip: safeSprocketTip(z1),
      width,
      bore,
      center: [0, 0],
      generator: 'sprocket@0',
    });
    doc = withNode(doc, {
      kind: 'sprocket',
      row: ISO_08B_CHAIN_ROW.id,
      teeth: z2,
      tip: safeSprocketTip(z2),
      width,
      bore,
      center: [c, 0],
      generator: 'sprocket@0',
    });
    doc = withNode(doc, {
      kind: 'belt',
      row: ISO_08B_CHAIN_ROW.id,
      wheels: [0, 1],
      rounding: 'even',
      generator: 'belt@0',
    });
  }

  const ev = evaluateDoc(doc, 1, 4, false);
  if (!ev.ok) {
    throw new Error(ev.error.detail || '3D belt/chain drive evaluation refused.');
  }
  const totalVolumeMM3 = ev.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const totalFaces = ev.bodies.reduce((s, b) => s + b.mesh.faces.length, 0);

  return {
    doc,
    bodyCount: ev.bodies.length,
    totalVolumeMM3,
    totalFaces,
  };
}
