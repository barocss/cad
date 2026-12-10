import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  frameSection,
  type FrameSection,
  type FrameSectionSpec,
} from '@barocss/cad-frames';

export type FrameProfilePresetId =
  | 'tslot-2020'
  | 'tslot-2040'
  | 'rhs-40x40x3'
  | 'chs-48x3'
  | 'ibeam-80'
  | 'channel-60';

export type FrameAlloyId = 'steel-s355' | 'al-6063';

export interface FrameProfilePreset {
  readonly id: FrameProfilePresetId;
  readonly label: string;
  readonly defaultAlloy: FrameAlloyId;
  readonly defaultLengthMM: number;
  readonly spec: FrameSectionSpec;
}

export interface FrameSectionSvgLoop {
  readonly d: string;
  readonly isHole: boolean;
}

export interface FrameSectionEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly section: FrameSection | null;
  readonly areaMM2: number;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly linearMassKgPerM: number;
  readonly totalMassKg: number;
  readonly svgLoops: readonly FrameSectionSvgLoop[];
}

export interface FrameSectionBuildResult {
  readonly doc: StudioDoc;
  readonly bodyCount: number;
  readonly totalVolumeMM3: number;
  readonly totalFaces: number;
  readonly label: string;
}

const ALLOY_DENSITY_KG_PER_M3: Readonly<Record<FrameAlloyId, number>> = {
  'steel-s355': 7850,
  'al-6063': 2700,
};

export const FRAME_ALLOY_OPTIONS: readonly {
  readonly value: FrameAlloyId;
  readonly label: string;
}[] = [
  { value: 'al-6063', label: 'Al 6063-T5 Extrusion (2700 kg/m³)' },
  { value: 'steel-s355', label: 'S355 Structural Steel (7850 kg/m³)' },
];

export const FRAME_PROFILE_PRESETS: readonly FrameProfilePreset[] = [
  {
    id: 'tslot-2020',
    label: '2020 T-Slot Extrusion (4 Open Slots)',
    defaultAlloy: 'al-6063',
    defaultLengthMM: 240,
    spec: {
      kind: 'tslot',
      size: 20,
      cells: 1,
      openSlots: 4,
      opening: 6.2,
      lip: 1.8,
      undercut: 11,
      depth: 6.1,
      bore: 4.2,
    },
  },
  {
    id: 'tslot-2040',
    label: '2040 Dual-Cell T-Slot (6 Open Slots)',
    defaultAlloy: 'al-6063',
    defaultLengthMM: 260,
    spec: {
      kind: 'tslot',
      size: 20,
      cells: 2,
      openSlots: 6,
      opening: 6.2,
      lip: 1.8,
      undercut: 11,
      depth: 6.1,
      bore: 4.2,
    },
  },
  {
    id: 'rhs-40x40x3',
    label: 'SHS 40×40×3 Square Tube (R6)',
    defaultAlloy: 'steel-s355',
    defaultLengthMM: 280,
    spec: {
      kind: 'rect-tube',
      width: 40,
      height: 40,
      wall: 3,
      outerRadius: 6,
    },
  },
  {
    id: 'chs-48x3',
    label: 'CHS Ø48.3×3.2 Round Tube',
    defaultAlloy: 'steel-s355',
    defaultLengthMM: 280,
    spec: {
      kind: 'round-tube',
      diameter: 48.3,
      wall: 3.2,
    },
  },
  {
    id: 'ibeam-80',
    label: 'IPE 80 Structural I-Beam',
    defaultAlloy: 'steel-s355',
    defaultLengthMM: 320,
    spec: {
      kind: 'i-beam',
      height: 80,
      width: 46,
      web: 3.8,
      flange: 5.2,
      rootRadius: 5,
      toeRadius: 0,
      flangeSlope: 0,
    },
  },
  {
    id: 'channel-60',
    label: 'UPN 60 C-Channel Profile',
    defaultAlloy: 'steel-s355',
    defaultLengthMM: 300,
    spec: {
      kind: 'channel',
      height: 60,
      width: 30,
      web: 5,
      flange: 6,
      rootRadius: 5,
      toeRadius: 2.5,
      flangeSlope: 0,
    },
  },
];

export function getFrameProfilePreset(id: FrameProfilePresetId): FrameProfilePreset {
  return FRAME_PROFILE_PRESETS.find((p) => p.id === id) ?? FRAME_PROFILE_PRESETS[0];
}

function loopToSvgPath(
  segs: FrameSection['outer'],
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  scale: number,
): string {
  if (segs.length === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const cur = segs[i];
    const next = segs[(i + 1) % segs.length];
    const [sx, sy] = cur.start;
    const [ex, ey] = next.start;
    if (i === 0) {
      parts.push(`M ${mapX(sx).toFixed(2)} ${mapY(sy).toFixed(2)}`);
    }
    if (cur.kind === 'line') {
      parts.push(`L ${mapX(ex).toFixed(2)} ${mapY(ey).toFixed(2)}`);
    } else if (cur.kind === 'arc') {
      const [cx, cy] = cur.center;
      const r = Math.hypot(sx - cx, sy - cy);
      const a0 = Math.atan2(sy - cy, sx - cx);
      const a1 = Math.atan2(ey - cy, ex - cx);
      let dAng = cur.direction === 'ccw' ? a1 - a0 : a0 - a1;
      while (dAng <= 0) dAng += Math.PI * 2;
      while (dAng > Math.PI * 2) dAng -= Math.PI * 2;
      const largeArc = dAng > Math.PI + 1e-6 ? 1 : 0;
      // Y-axis is flipped in SVG, so CCW in XY maps to sweep=0 in SVG
      const sweep = cur.direction === 'ccw' ? 0 : 1;
      const rPx = Math.max(0.5, r * scale);
      parts.push(
        `A ${rPx.toFixed(2)} ${rPx.toFixed(2)} 0 ${largeArc} ${sweep} ${mapX(ex).toFixed(2)} ${mapY(ey).toFixed(2)}`,
      );
    } else {
      parts.push(`L ${mapX(ex).toFixed(2)} ${mapY(ey).toFixed(2)}`);
    }
  }
  parts.push('Z');
  return parts.join(' ');
}

export function evaluateFrameProfilePanel(
  presetId: FrameProfilePresetId,
  alloyId: FrameAlloyId,
  lengthMM: number,
): FrameSectionEvalResult {
  const preset = getFrameProfilePreset(presetId);
  try {
    const sec = frameSection(preset.spec);
    const widthMM = sec.box.max[0] - sec.box.min[0];
    const heightMM = sec.box.max[1] - sec.box.min[1];
    const density = ALLOY_DENSITY_KG_PER_M3[alloyId];
    const linearMassKgPerM = (sec.area * 1e-6) * density;
    const totalMassKg = linearMassKgPerM * (Math.max(20, lengthMM) / 1000);

    const svgW = 220;
    const svgH = 112;
    const pad = 16;
    const scale = Math.min((svgW - pad * 2) / Math.max(1, widthMM), (svgH - pad * 2) / Math.max(1, heightMM));
    const cx = (sec.box.min[0] + sec.box.max[0]) / 2;
    const cy = (sec.box.min[1] + sec.box.max[1]) / 2;
    const mapX = (x: number) => svgW / 2 + (x - cx) * scale;
    const mapY = (y: number) => svgH / 2 - (y - cy) * scale;

    const svgLoops: FrameSectionSvgLoop[] = [
      { d: loopToSvgPath(sec.outer, mapX, mapY, scale), isHole: false },
      ...sec.holes.map((h) => ({ d: loopToSvgPath(h, mapX, mapY, scale), isHole: true })),
    ];

    return {
      valid: true,
      error: null,
      section: sec,
      areaMM2: sec.area,
      widthMM,
      heightMM,
      linearMassKgPerM,
      totalMassKg,
      svgLoops,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      section: null,
      areaMM2: 0,
      widthMM: 0,
      heightMM: 0,
      linearMassKgPerM: 0,
      totalMassKg: 0,
      svgLoops: [],
    };
  }
}

export function buildFrameMemberStudioDoc(
  presetId: FrameProfilePresetId,
  lengthMM: number,
  portalMode: boolean,
): FrameSectionBuildResult {
  const preset = getFrameProfilePreset(presetId);
  const L = Math.max(40, lengthMM);
  let doc = emptyDoc();

  if (!portalMode) {
    doc = withNode(doc, {
      kind: 'frame-member',
      section: preset.spec,
      start: [0, 0, 0],
      end: [0, 0, L],
    } as never);
  } else {
    const span = Math.max(120, Math.round(L * 0.9));
    const sec = frameSection(preset.spec);
    const halfH = (sec.box.max[1] - sec.box.min[1]) / 2;
    doc = withNode(doc, {
      kind: 'frame-member',
      section: preset.spec,
      start: [0, 0, 0],
      end: [0, 0, L],
    } as never);
    doc = withNode(doc, {
      kind: 'frame-member',
      section: preset.spec,
      start: [span, 0, 0],
      end: [span, 0, L],
    } as never);
    doc = withNode(doc, {
      kind: 'frame-member',
      section: preset.spec,
      start: [0, 0, L + halfH],
      end: [span, 0, L + halfH],
    } as never);
  }

  const ev = evaluateDoc(doc, 1, 4, false);
  if (!ev.ok) {
    throw new Error(ev.error.detail || 'Frame member generation refused.');
  }
  const totalVolumeMM3 = ev.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const totalFaces = ev.bodies.reduce((s, b) => s + b.mesh.faces.length, 0);

  return {
    doc,
    bodyCount: ev.bodies.length,
    totalVolumeMM3,
    totalFaces,
    label: portalMode ? `${preset.id} 3-Member Portal` : `${preset.id} Beam (L=${L} mm)`,
  };
}
