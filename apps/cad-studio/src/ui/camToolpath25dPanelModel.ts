import { tessellateBrep } from '@barocss/cad';
import {
  computeChipLoadMM,
  computeSurfaceSpeedMPerMin,
  emitGCode,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
  type CamToolpath,
  type CamXY2D,
} from '@barocss/cad-cae/cam';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type CamOpPresetId = 'pocket-mold-cavity' | 'profile-outer-plate' | 'active-doc-contour';

export interface CamOpPresetMeta {
  readonly id: CamOpPresetId;
  readonly label: string;
  readonly opKind: 'pocket' | 'profile';
  readonly widthMM: number;
  readonly heightMM: number;
  readonly depthMM: number;
  readonly defaultToolDiaMM: number;
}

export const CAM_OP_PRESETS: readonly CamOpPresetMeta[] = [
  {
    id: 'pocket-mold-cavity',
    label: '2.5D Mold Cavity Pocket (60×40×8)',
    opKind: 'pocket',
    widthMM: 60,
    heightMM: 40,
    depthMM: 8,
    defaultToolDiaMM: 6,
  },
  {
    id: 'profile-outer-plate',
    label: 'Outside Contour Profile (80×48×10)',
    opKind: 'profile',
    widthMM: 80,
    heightMM: 48,
    depthMM: 10,
    defaultToolDiaMM: 8,
  },
  {
    id: 'active-doc-contour',
    label: 'Active Viewport Solid (2.5D Envelope)',
    opKind: 'profile',
    widthMM: 64,
    heightMM: 32,
    depthMM: 8,
    defaultToolDiaMM: 6,
  },
];

export const CAM_DIALECT_OPTIONS: readonly {
  readonly value: 'grbl' | 'fanuc';
  readonly label: string;
}[] = [
  { value: 'grbl', label: 'GRBL / ISO' },
  { value: 'fanuc', label: 'Fanuc O-Series' },
];

export interface CamToolpathInput {
  readonly presetId: CamOpPresetId;
  readonly toolDiaMM: number;
  readonly flutes: number;
  readonly spindleRpm: number;
  readonly feedMMPerMin: number;
  readonly stepdownMM: number;
  readonly stepoverPct: number;
  readonly dialect: 'grbl' | 'fanuc';
}

export const CAM_TOOLPATH_DEFAULTS: CamToolpathInput = {
  presetId: 'pocket-mold-cavity',
  toolDiaMM: 6,
  flutes: 3,
  spindleRpm: 12000,
  feedMMPerMin: 1800,
  stepdownMM: 2.5,
  stepoverPct: 45,
  dialect: 'grbl',
};

export interface CamSvgSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly kind: 'rapid' | 'feed';
}

export interface CamToolpathEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly programName: string;
  readonly toolpath: CamToolpath | null;
  readonly gcode: string;
  readonly gcodeLines: number;
  readonly chipLoadMM: number;
  readonly surfaceSpeedMPerMin: number;
  readonly contourXY: readonly CamXY2D[];
  readonly svgSegments: readonly CamSvgSegment[];
  readonly boundsMM: readonly [number, number, number, number];
}

function readActiveXYBounds(doc: StudioDoc): {
  readonly widthMM: number;
  readonly heightMM: number;
  readonly depthMM: number;
} | null {
  try {
    const snap = snapshotOf(doc);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let found = false;
    for (const out of Object.values(snap.outputs)) {
      if (!out.brep || out.brep.faces.length === 0) continue;
      found = true;
      const tess = tessellateBrep(out.brep, { segmentsPerQuarter: 6 });
      for (let i = 0; i < tess.positions.length; i += 3) {
        const x = tess.positions[i];
        const y = tess.positions[i + 1];
        const z = tess.positions[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
    if (!found || !Number.isFinite(minX)) return null;
    return {
      widthMM: Math.max(16, maxX - minX),
      heightMM: Math.max(16, maxY - minY),
      depthMM: Math.max(2, Math.min(30, maxZ - minZ)),
    };
  } catch {
    return null;
  }
}

export function getCamOpPreset(id: CamOpPresetId): CamOpPresetMeta {
  return CAM_OP_PRESETS.find((p) => p.id === id) ?? CAM_OP_PRESETS[0];
}

export function evaluateCamToolpathPanel(
  doc: StudioDoc,
  input: CamToolpathInput,
): CamToolpathEvalResult {
  const preset = getCamOpPreset(input.presetId);
  const live = input.presetId === 'active-doc-contour' ? readActiveXYBounds(doc) : null;
  const w = live?.widthMM ?? preset.widthMM;
  const h = live?.heightMM ?? preset.heightMM;
  const depth = live?.depthMM ?? preset.depthMM;
  const dia = Math.max(1, Math.min(20, input.toolDiaMM));
  const flutes = Math.max(1, Math.min(8, Math.round(input.flutes)));
  const rpm = Math.max(1000, Math.min(36000, Math.round(input.spindleRpm)));
  const feed = Math.max(100, Math.min(10000, Math.round(input.feedMMPerMin)));
  const stepdown = Math.max(0.5, Math.min(depth, input.stepdownMM));
  const stepoverRatio = Math.max(0.15, Math.min(0.85, input.stepoverPct / 100));

  const contour: readonly CamXY2D[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];

  try {
    const tool = {
      number: 1,
      kind: 'flat-endmill' as const,
      diameterMM: dia,
      flutes,
      fluteLengthMM: Math.max(depth + 6, dia * 3),
    };
    const cutParams = {
      spindleRpm: rpm,
      feedRateMMPerMin: feed,
      plungeRateMMPerMin: Math.round(feed * 0.3),
      safeZMM: 12,
      retractZMM: 4,
      stepdownMM: stepdown,
      stepoverRatio,
    };

    const toolpath =
      preset.opKind === 'pocket'
        ? generatePocketToolpath2D(tool, cutParams, {
            boundary: contour,
            topZMM: 0,
            bottomZMM: -depth,
            finishPerimeter: true,
          })
        : generateProfileToolpath2D(tool, cutParams, {
            contour,
            topZMM: 0,
            bottomZMM: -depth,
            side: 'outside',
            cutDirection: 'climb',
          });

    const programName =
      preset.opKind === 'pocket' ? 'MOLD_CAVITY_25D' : 'PART_CONTOUR_25D';
    const gcode = emitGCode([toolpath], {
      dialect: input.dialect,
      programName,
      includeComments: true,
    });

    // Extract top-layer XY segments for clean, fast SVG rendering
    const segments: CamSvgSegment[] = [];
    let minX = 0;
    let minY = 0;
    let maxX = w;
    let maxY = h;
    for (let i = 1; i < toolpath.moves.length && segments.length < 220; i++) {
      const prev = toolpath.moves[i - 1];
      const cur = toolpath.moves[i];
      if (Math.hypot(cur.x - prev.x, cur.y - prev.y) < 0.05) continue;
      if (cur.x < minX) minX = cur.x;
      if (cur.y < minY) minY = cur.y;
      if (cur.x > maxX) maxX = cur.x;
      if (cur.y > maxY) maxY = cur.y;
      segments.push({
        x1: prev.x,
        y1: prev.y,
        x2: cur.x,
        y2: cur.y,
        kind: cur.kind === 'rapid' ? 'rapid' : 'feed',
      });
    }

    return {
      valid: true,
      error: null,
      programName,
      toolpath,
      gcode,
      gcodeLines: gcode.split('\n').length,
      chipLoadMM: computeChipLoadMM(feed, rpm, flutes),
      surfaceSpeedMPerMin: computeSurfaceSpeedMPerMin(dia, rpm),
      contourXY: contour,
      svgSegments: segments,
      boundsMM: [minX - 6, minY - 6, maxX + 6, maxY + 6],
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      programName: 'CAM_ERR',
      toolpath: null,
      gcode: '',
      gcodeLines: 0,
      chipLoadMM: computeChipLoadMM(feed, rpm, flutes),
      surfaceSpeedMPerMin: computeSurfaceSpeedMPerMin(dia, rpm),
      contourXY: contour,
      svgSegments: [],
      boundsMM: [-6, -6, w + 6, h + 6],
    };
  }
}
