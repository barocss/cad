import { emptyDoc, withNode, type BodyRef, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';

export type RectangularReliefMode = 'emboss' | 'engrave';
export type RectangularReliefPresetId = 'nameplate-boss' | 'serial-pocket' | 'gasket-pad';

export interface RectangularReliefPreset {
  readonly id: RectangularReliefPresetId;
  readonly label: string;
  readonly summary: string;
  readonly slabW: number;
  readonly slabD: number;
  readonly slabH: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly depth: number;
  readonly mode: RectangularReliefMode;
}

export interface RectangularReliefInput {
  readonly outputKey?: string;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly depth: number;
  readonly mode: RectangularReliefMode;
}

export interface ReliefBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface ReliefTargetSummary {
  readonly outputKey: string;
  readonly bounds: ReliefBounds;
  readonly volumeMM3: number;
  readonly suggestedMinX: number;
  readonly suggestedMinY: number;
  readonly suggestedMaxX: number;
  readonly suggestedMaxY: number;
  readonly suggestedDepth: number;
}

export interface RectangularReliefApplyResult {
  readonly doc: StudioDoc;
  readonly mode: RectangularReliefMode;
  readonly volumeMM3: number;
  readonly deltaVolumeMM3: number;
  readonly faceCount: number;
  readonly bounds: ReliefBounds;
}

export interface ReliefPlanDiagram {
  readonly width: number;
  readonly height: number;
  readonly slabRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly reliefRect: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
  readonly insideBounds: boolean;
  readonly footprintWidthMM: number;
  readonly footprintHeightMM: number;
}

export const RELIEF_MODE_OPTIONS: readonly {
  readonly value: RectangularReliefMode;
  readonly label: string;
}[] = [
  { value: 'emboss', label: 'Emboss (+Z Raised Boss)' },
  { value: 'engrave', label: 'Engrave (−Z Recessed Pocket)' },
];

export const RELIEF_PRESETS: readonly RectangularReliefPreset[] = [
  {
    id: 'nameplate-boss',
    label: 'Nameplate Boss (Emboss 20×8×3 mm)',
    summary: 'Raised +3 mm rectangular boss centered on 40×30×10 mm upright block',
    slabW: 40,
    slabD: 30,
    slabH: 10,
    minX: 10,
    minY: 11,
    maxX: 30,
    maxY: 19,
    depth: 3,
    mode: 'emboss',
  },
  {
    id: 'serial-pocket',
    label: 'Serial Tag Pocket (Engrave 22×8×2.5 mm)',
    summary: 'Recessed −2.5 mm engraved rectangular pocket on 40×30×10 mm plate',
    slabW: 40,
    slabD: 30,
    slabH: 10,
    minX: 9,
    minY: 11,
    maxX: 31,
    maxY: 19,
    depth: 2.5,
    mode: 'engrave',
  },
  {
    id: 'gasket-pad',
    label: 'Mounting Pad (Emboss 26×14×4 mm)',
    summary: 'Raised +4 mm machined mounting pad on 44×32×12 mm flange block',
    slabW: 44,
    slabD: 32,
    slabH: 12,
    minX: 9,
    minY: 9,
    maxX: 35,
    maxY: 23,
    depth: 4,
    mode: 'emboss',
  },
];

const DEFAULT_FALLBACK_BOUNDS: ReliefBounds = {
  minX: 0,
  maxX: 40,
  minY: 0,
  maxY: 30,
  minZ: 0,
  maxZ: 10,
};

const XY_ORIGIN: readonly [number, number, number] = [0, 0, 0];
const Z_NORMAL: readonly [number, number, number] = [0, 0, 1];
const X_AXIS: readonly [number, number, number] = [1, 0, 0];

export function getReliefPreset(id: RectangularReliefPresetId): RectangularReliefPreset {
  return RELIEF_PRESETS.find((p) => p.id === id) ?? RELIEF_PRESETS[0];
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function inspectActiveReliefTarget(
  doc: StudioDoc,
  preferredOutputKey?: string,
): ReliefTargetSummary | null {
  const keys = Object.keys(doc.outputs);
  if (keys.length === 0) return null;
  const outputKey =
    preferredOutputKey && doc.outputs[preferredOutputKey] ? preferredOutputKey : keys[0];
  const ev = evaluateDoc(doc, 1, 4, false);
  if (!ev.ok) return null;
  const body = ev.bodies.find((b) => b.key === outputKey) ?? ev.bodies[0];
  if (!body) return null;

  const { min, max } = body.mesh.bounds;
  const bounds: ReliefBounds = {
    minX: min[0],
    maxX: max[0],
    minY: min[1],
    maxY: max[1],
    minZ: min[2],
    maxZ: max[2],
  };
  const spanX = Math.max(1, bounds.maxX - bounds.minX);
  const spanY = Math.max(1, bounds.maxY - bounds.minY);
  const spanZ = Math.max(1, bounds.maxZ - bounds.minZ);
  return {
    outputKey,
    bounds,
    volumeMM3: body.volume ?? 0,
    suggestedMinX: round1(bounds.minX + spanX * 0.25),
    suggestedMaxX: round1(bounds.maxX - spanX * 0.25),
    suggestedMinY: round1(bounds.minY + spanY * 0.25),
    suggestedMaxY: round1(bounds.maxY - spanY * 0.25),
    suggestedDepth: round1(Math.max(1, Math.min(4, spanZ * 0.25))),
  };
}

export function applyRectangularReliefToDoc(
  doc: StudioDoc,
  input: RectangularReliefInput,
): RectangularReliefApplyResult {
  const keys = Object.keys(doc.outputs);
  if (keys.length === 0) {
    throw new Error('No output body in active document. Build a slab or model first.');
  }
  const outputKey =
    input.outputKey && doc.outputs[input.outputKey] ? input.outputKey : keys[0];
  const parent: BodyRef = doc.outputs[outputKey];

  const beforeEv = evaluateDoc(doc, 1, 4, false);
  const beforeVol =
    beforeEv.ok
      ? (beforeEv.bodies.find((b) => b.key === outputKey)?.volume ??
        beforeEv.bodies[0]?.volume ??
        0)
      : 0;

  const nextDoc = withNode(doc, {
    kind: 'rectangular-relief',
    parent,
    min: [input.minX, input.minY],
    max: [input.maxX, input.maxY],
    depth: input.depth,
    mode: input.mode,
  });

  const afterEv = evaluateDoc(nextDoc, 1, 4, false);
  if (!afterEv.ok) {
    throw new Error(afterEv.error.detail || 'Rectangular relief refused on target body.');
  }
  const body = afterEv.bodies[0];
  if (!body) {
    throw new Error('Rectangular relief produced no output body.');
  }

  const volumeMM3 = body.volume ?? 0;
  const { min, max } = body.mesh.bounds;
  return {
    doc: nextDoc,
    mode: input.mode,
    volumeMM3,
    deltaVolumeMM3: volumeMM3 - beforeVol,
    faceCount: body.mesh.faces.length,
    bounds: {
      minX: min[0],
      maxX: max[0],
      minY: min[1],
      maxY: max[1],
      minZ: min[2],
      maxZ: max[2],
    },
  };
}

export function buildRectangularReliefDemoDoc(
  presetId: RectangularReliefPresetId,
  override?: Partial<Omit<RectangularReliefInput, 'outputKey'>>,
): RectangularReliefApplyResult {
  const preset = getReliefPreset(presetId);
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: {
      origin: [...XY_ORIGIN],
      normal: [...Z_NORMAL],
      xAxis: [...X_AXIS],
    },
    min: [0, 0],
    max: [preset.slabW, preset.slabD],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: preset.slabH,
  });

  return applyRectangularReliefToDoc(doc, {
    minX: override?.minX ?? preset.minX,
    minY: override?.minY ?? preset.minY,
    maxX: override?.maxX ?? preset.maxX,
    maxY: override?.maxY ?? preset.maxY,
    depth: override?.depth ?? preset.depth,
    mode: override?.mode ?? preset.mode,
  });
}

export function buildReliefPlanDiagram(
  bounds: ReliefBounds | null,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): ReliefPlanDiagram {
  const b = bounds ?? DEFAULT_FALLBACK_BOUNDS;
  const width = 220;
  const height = 112;
  const padX = 24;
  const padY = 16;

  const spanX = Math.max(1e-3, b.maxX - b.minX);
  const spanY = Math.max(1e-3, b.maxY - b.minY);
  const scale = Math.min((width - padX * 2) / spanX, (height - padY * 2) / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;
  const ox = (width - drawnW) / 2;
  const oy = (height - drawnH) / 2;

  const rx0 = ox + (minX - b.minX) * scale;
  const rx1 = ox + (maxX - b.minX) * scale;
  const ry0 = oy + (b.maxY - maxY) * scale;
  const ry1 = oy + (b.maxY - minY) * scale;

  const insideBounds =
    maxX > minX &&
    maxY > minY &&
    minX > b.minX &&
    maxX < b.maxX &&
    minY > b.minY &&
    maxY < b.maxY;

  return {
    width,
    height,
    slabRect: { x: ox, y: oy, w: drawnW, h: drawnH },
    reliefRect: {
      x: Math.min(rx0, rx1),
      y: Math.min(ry0, ry1),
      w: Math.max(2, Math.abs(rx1 - rx0)),
      h: Math.max(2, Math.abs(ry1 - ry0)),
    },
    insideBounds,
    footprintWidthMM: Math.max(0, maxX - minX),
    footprintHeightMM: Math.max(0, maxY - minY),
  };
}
