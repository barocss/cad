import {
  dxfToSketchCurves,
  parseDxf,
  type DxfImportResult,
  type DxfSketchBounds,
  type DxfSketchProfile,
  type DxfSketchResult,
  type DxfSketchSegment,
  type DxfUnits,
} from '@barocss/cad';
import {
  emptyDoc,
  withNode,
  type DocPlane,
  type LoopSegment,
  type SketchNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';

export type DxfImportPlaneId = 'xy' | 'xz' | 'yz';
export type DxfImportUnitChoice = 'auto' | 'mm' | 'in' | 'cm' | 'm' | 'ft';
export type DxfImportOutputMode = 'extrude' | 'sketch';
export type DxfImportTargetMode = 'new-part' | 'add-to-doc';

export interface DxfImportOptionItem<T extends string> {
  readonly id: T;
  readonly label: string;
}

export const DXF_IMPORT_PLANE_OPTIONS: readonly DxfImportOptionItem<DxfImportPlaneId>[] = [
  { id: 'xy', label: 'XY (Top)' },
  { id: 'xz', label: 'XZ (Front)' },
  { id: 'yz', label: 'YZ (Right)' },
];

export const DXF_IMPORT_UNIT_OPTIONS: readonly DxfImportOptionItem<DxfImportUnitChoice>[] = [
  { id: 'auto', label: 'Auto ($INSUNITS)' },
  { id: 'mm', label: 'Millimetres (mm)' },
  { id: 'in', label: 'Inches (in)' },
  { id: 'cm', label: 'Centimetres (cm)' },
  { id: 'm', label: 'Metres (m)' },
  { id: 'ft', label: 'Feet (ft)' },
];

export const DXF_IMPORT_OUTPUT_MODES: readonly DxfImportOptionItem<DxfImportOutputMode>[] = [
  { id: 'extrude', label: 'Sketch + Extrude' },
  { id: 'sketch', label: '2D Sketch only' },
];

export const DXF_IMPORT_TARGET_MODES: readonly DxfImportOptionItem<DxfImportTargetMode>[] = [
  { id: 'new-part', label: 'New part' },
  { id: 'add-to-doc', label: 'Add to current' },
];

export const DXF_IMPORT_UNIT_TO_MM: Readonly<Record<Exclude<DxfImportUnitChoice, 'auto'>, number>> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

export const DXF_IMPORT_PLANE_SPECS: Readonly<Record<DxfImportPlaneId, DocPlane | undefined>> = {
  xy: undefined,
  xz: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  yz: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
};

export const DXF_ACAD_VERSION_LABELS: Readonly<Record<string, string>> = {
  AC1009: 'R12',
  AC1012: 'R13',
  AC1014: 'R14',
  AC1015: '2000',
  AC1018: '2004',
  AC1021: '2007',
  AC1024: '2010',
  AC1027: '2013',
  AC1032: '2018',
};

export const DXF_DEFAULT_EXTRUDE_HEIGHT_MM = 6;
export const DXF_MIN_EXTRUDE_HEIGHT_MM = 0.1;
export const DXF_MAX_EXTRUDE_HEIGHT_MM = 10000;
export const DXF_PREVIEW_VIEWBOX = { width: 280, height: 152, pad: 14 } as const;

export interface DxfLayerSummary {
  readonly name: string;
  readonly entityCount: number;
}

export interface DxfParsedSource {
  readonly name: string;
  readonly parsed: DxfImportResult;
  readonly versionLabel: string;
  readonly detectedUnits: DxfUnits;
  readonly detectedUnitLabel: string;
  readonly layers: readonly DxfLayerSummary[];
  readonly totalEntities: number;
}

export interface DxfImportPreviewOptions {
  readonly unit: DxfImportUnitChoice;
  readonly selectedLayers: readonly string[];
  readonly includeHatchBoundaries?: boolean;
}

export interface DxfImportPreview {
  readonly sketch: DxfSketchResult;
  readonly profileCount: number;
  readonly holeCount: number;
  readonly openPathCount: number;
  readonly boundsMM: DxfSketchBounds | null;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly unitLabel: string;
  readonly outerSvgPaths: readonly string[];
  readonly holeSvgPaths: readonly string[];
  readonly openSvgPaths: readonly string[];
  readonly warningCount: number;
  readonly warningSample: string | null;
}

export interface DxfImportCommitOptions {
  readonly plane: DxfImportPlaneId;
  readonly outputMode: DxfImportOutputMode;
  readonly targetMode: DxfImportTargetMode;
  readonly extrudeHeightMM: number;
  readonly centerOnOrigin: boolean;
}

export interface DxfImportBuildResult {
  readonly doc: StudioDoc;
  readonly sketchNodeIndex: number;
  readonly extrudeNodeIndex: number | null;
  readonly profileCount: number;
  readonly holeCount: number;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly unitLabel: string;
}

function unitDisplayLabel(units: DxfUnits): string {
  switch (units) {
    case 'mm': return 'mm';
    case 'in': return 'in';
    case 'cm': return 'cm';
    case 'm': return 'm';
    case 'ft': return 'ft';
    case 'unitless': return 'unitless (1:1 mm)';
  }
}

/** Parse a raw ASCII DXF source once and discover its layers, version, and declared units. */
export function parseDxfImportSource(input: string | Uint8Array, name: string): DxfParsedSource {
  const parsed = parseDxf(input);
  const counts = new Map<string, number>();
  for (const entity of parsed.document.entities) {
    const layer = (entity.layer ?? '0').trim() || '0';
    counts.set(layer, (counts.get(layer) ?? 0) + 1);
  }
  const layers: DxfLayerSummary[] = [...counts.entries()]
    .map(([layerName, entityCount]) => ({ name: layerName, entityCount }))
    .sort((a, b) => b.entityCount - a.entityCount || a.name.localeCompare(b.name));
  const rawVer = parsed.report.acadVersion ?? '';
  const versionLabel = rawVer ? (DXF_ACAD_VERSION_LABELS[rawVer] ?? rawVer) : 'ASCII';
  const detectedUnits = parsed.report.units;
  return {
    name,
    parsed,
    versionLabel,
    detectedUnits,
    detectedUnitLabel: unitDisplayLabel(detectedUnits),
    layers,
    totalEntities: parsed.document.entities.length,
  };
}

function mergeBounds(a: DxfSketchBounds | null, b: DxfSketchBounds): DxfSketchBounds {
  if (!a) return { min: [b.min[0], b.min[1]], max: [b.max[0], b.max[1]] };
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1])],
  };
}

function evalNurbsPoint(
  degree: number,
  knots: readonly number[],
  controlPoints: readonly (readonly [number, number])[],
  weights: readonly number[] | undefined,
  u: number,
): [number, number] {
  const n = controlPoints.length - 1;
  if (n < 0) return [0, 0];
  const p = Math.min(Math.max(1, degree), n);
  const uMin = knots[p] ?? 0;
  const uMax = knots[n + 1] ?? 1;
  const t = Math.min(uMax, Math.max(uMin, u));
  let span = p;
  if (t >= uMax) {
    span = n;
  } else {
    for (let i = p; i <= n; i++) {
      if (t >= knots[i] && t < knots[i + 1]) {
        span = i;
        break;
      }
    }
  }
  const basis = new Array<number>(p + 1).fill(0);
  basis[0] = 1;
  for (let j = 1; j <= p; j++) {
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const left = t - (knots[span + 1 - j + r] ?? 0);
      const right = (knots[span + 1 + r] ?? 1) - t;
      const denom = right + left;
      const temp = denom > 1e-12 ? basis[r] / denom : 0;
      basis[r] = saved + right * temp;
      saved = left * temp;
    }
    basis[j] = saved;
  }
  let x = 0;
  let y = 0;
  let wSum = 0;
  for (let r = 0; r <= p; r++) {
    const idx = Math.min(n, Math.max(0, span - p + r));
    const pt = controlPoints[idx];
    const w = (weights?.[idx] ?? 1) * basis[r];
    x += pt[0] * w;
    y += pt[1] * w;
    wSum += w;
  }
  return wSum > 1e-12 ? [x / wSum, y / wSum] : [controlPoints[0][0], controlPoints[0][1]];
}

function sampleSegmentPoints(seg: DxfSketchSegment): [number, number][] {
  if (seg.kind === 'line') {
    return [[seg.start[0], seg.start[1]], [seg.end[0], seg.end[1]]];
  }
  if (seg.kind === 'arc') {
    const cx = seg.center[0];
    const cy = seg.center[1];
    const r = Math.hypot(seg.start[0] - cx, seg.start[1] - cy);
    if (!(r > 1e-9)) return [[seg.start[0], seg.start[1]], [seg.end[0], seg.end[1]]];
    const a0 = Math.atan2(seg.start[1] - cy, seg.start[0] - cx);
    let a1 = Math.atan2(seg.end[1] - cy, seg.end[0] - cx);
    if (seg.direction === 'ccw') {
      while (a1 <= a0 + 1e-9) a1 += Math.PI * 2;
    } else {
      while (a1 >= a0 - 1e-9) a1 -= Math.PI * 2;
    }
    const sweep = Math.abs(a1 - a0);
    const steps = Math.max(4, Math.min(48, Math.ceil(sweep / (Math.PI / 18))));
    const pts: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }
  const n = seg.controlPoints.length - 1;
  const p = Math.min(Math.max(1, seg.degree), Math.max(1, n));
  const u0 = seg.knots[p] ?? 0;
  const u1 = seg.knots[n + 1] ?? 1;
  const steps = Math.max(8, Math.min(48, seg.controlPoints.length * 4));
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const u = u0 + ((u1 - u0) * i) / steps;
    pts.push(evalNurbsPoint(seg.degree, seg.knots, seg.controlPoints, seg.weights, u));
  }
  return pts;
}

function segmentsToSvgPath(
  segments: readonly DxfSketchSegment[],
  closed: boolean,
  mapPoint: (p: readonly [number, number]) => [number, number],
): string {
  const parts: string[] = [];
  let hasMove = false;
  for (const seg of segments) {
    const pts = sampleSegmentPoints(seg);
    for (let i = 0; i < pts.length; i++) {
      const [sx, sy] = mapPoint(pts[i]);
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
      if (!hasMove) {
        parts.push(`M${sx.toFixed(2)} ${sy.toFixed(2)}`);
        hasMove = true;
      } else if (i > 0) {
        parts.push(`L${sx.toFixed(2)} ${sy.toFixed(2)}`);
      }
    }
  }
  if (closed && hasMove) parts.push('Z');
  return parts.join(' ');
}

/** Evaluate 2D sketch profiles, loop counts, bounds, and normalized SVG preview paths for current import options. */
export function evaluateDxfImportPreview(
  source: DxfParsedSource,
  options: DxfImportPreviewOptions,
): DxfImportPreview {
  const allLayersSelected =
    source.layers.length > 0 &&
    options.selectedLayers.length === source.layers.length;
  const explicitScale = options.unit === 'auto' ? undefined : DXF_IMPORT_UNIT_TO_MM[options.unit];
  const sketch = dxfToSketchCurves(source.parsed, {
    ...(options.selectedLayers.length === 0
      ? { layers: ['__BAROCSS_NONE__'] }
      : allLayersSelected
        ? {}
        : { layers: options.selectedLayers }),
    targetUnits: 'mm',
    ...(explicitScale !== undefined ? { scale: explicitScale } : {}),
    expandInserts: true,
    includeHatchBoundaries: options.includeHatchBoundaries ?? false,
  });

  let boundsMM: DxfSketchBounds | null = null;
  for (const profile of sketch.profiles) {
    boundsMM = mergeBounds(boundsMM, profile.bounds);
  }
  for (const path of sketch.openPaths) {
    boundsMM = mergeBounds(boundsMM, path.bounds);
  }

  const widthMM = boundsMM ? Math.max(0, boundsMM.max[0] - boundsMM.min[0]) : 0;
  const heightMM = boundsMM ? Math.max(0, boundsMM.max[1] - boundsMM.min[1]) : 0;

  const { width: vw, height: vh, pad } = DXF_PREVIEW_VIEWBOX;
  const innerW = vw - pad * 2;
  const innerH = vh - pad * 2;
  const spanX = Math.max(widthMM, 1e-6);
  const spanY = Math.max(heightMM, 1e-6);
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const cx = boundsMM ? (boundsMM.min[0] + boundsMM.max[0]) / 2 : 0;
  const cy = boundsMM ? (boundsMM.min[1] + boundsMM.max[1]) / 2 : 0;
  const mapPoint = (p: readonly [number, number]): [number, number] => [
    vw / 2 + (p[0] - cx) * scale,
    vh / 2 - (p[1] - cy) * scale,
  ];

  const outerSvgPaths: string[] = [];
  const holeSvgPaths: string[] = [];
  let holeCount = 0;
  for (const profile of sketch.profiles) {
    const outerD = segmentsToSvgPath(profile.outer, true, mapPoint);
    if (outerD) outerSvgPaths.push(outerD);
    for (const hole of profile.holes) {
      holeCount++;
      const holeD = segmentsToSvgPath(hole, true, mapPoint);
      if (holeD) holeSvgPaths.push(holeD);
    }
  }
  const openSvgPaths: string[] = [];
  for (const path of sketch.openPaths) {
    const openD = segmentsToSvgPath(path.segments, false, mapPoint);
    if (openD) openSvgPaths.push(openD);
  }

  const unitLabel = options.unit === 'auto'
    ? source.detectedUnitLabel
    : unitDisplayLabel(options.unit);

  return {
    sketch,
    profileCount: sketch.profiles.length,
    holeCount,
    openPathCount: sketch.openPaths.length,
    boundsMM,
    widthMM,
    heightMM,
    unitLabel,
    outerSvgPaths,
    holeSvgPaths,
    openSvgPaths,
    warningCount: sketch.warnings.length,
    warningSample: sketch.warnings[0]?.detail ?? null,
  };
}

function shiftLoopSegment(seg: DxfSketchSegment, dx: number, dy: number): LoopSegment {
  const shift = (p: readonly [number, number]): [number, number] => [
    Math.round((p[0] - dx) * 1e6) / 1e6,
    Math.round((p[1] - dy) * 1e6) / 1e6,
  ];
  if (seg.kind === 'line') {
    return { kind: 'line', start: shift(seg.start), end: shift(seg.end) };
  }
  if (seg.kind === 'arc') {
    return {
      kind: 'arc',
      start: shift(seg.start),
      end: shift(seg.end),
      center: shift(seg.center),
      direction: seg.direction,
    };
  }
  return {
    kind: 'nurbs',
    start: shift(seg.start),
    degree: seg.degree,
    knots: [...seg.knots],
    controlPoints: seg.controlPoints.map(shift),
    ...(seg.weights ? { weights: [...seg.weights] } : {}),
  };
}

function convertProfileLoops(
  profiles: readonly DxfSketchProfile[],
  dx: number,
  dy: number,
): { segments: LoopSegment[]; regions: LoopSegment[][]; holes: LoopSegment[][] } {
  const sorted = [...profiles].sort((a, b) => b.netArea - a.netArea);
  const [primary, ...rest] = sorted;
  const segments = primary.outer.map(seg => shiftLoopSegment(seg, dx, dy));
  const regions = rest.map(profile => profile.outer.map(seg => shiftLoopSegment(seg, dx, dy)));
  const holes: LoopSegment[][] = [];
  for (const profile of sorted) {
    for (const hole of profile.holes) {
      holes.push(hole.map(seg => shiftLoopSegment(seg, dx, dy)));
    }
  }
  return { segments, regions, holes };
}

/** Build a StudioDoc with the imported DXF sketch node and optional automatic extrusion. */
export function buildDxfImportDoc(
  baseDoc: StudioDoc,
  preview: DxfImportPreview,
  options: DxfImportCommitOptions,
): DxfImportBuildResult {
  if (preview.sketch.profiles.length === 0) {
    throw new Error(
      preview.openPathCount > 0
        ? `No closed sketch loops found (${preview.openPathCount} open path${preview.openPathCount === 1 ? '' : 's'} only). Enable a layer with closed contours or close the profile in your DXF.`
        : 'No sketch geometry found on the selected layers.',
    );
  }
  const dx = options.centerOnOrigin && preview.boundsMM
    ? (preview.boundsMM.min[0] + preview.boundsMM.max[0]) / 2
    : 0;
  const dy = options.centerOnOrigin && preview.boundsMM
    ? (preview.boundsMM.min[1] + preview.boundsMM.max[1]) / 2
    : 0;

  const { segments, regions, holes } = convertProfileLoops(preview.sketch.profiles, dx, dy);
  const plane = DXF_IMPORT_PLANE_SPECS[options.plane];

  const sketchNode: SketchNode = {
    kind: 'sketch',
    profile: 'loop',
    segments,
    ...(regions.length ? { regions } : {}),
    ...(holes.length ? { holes } : {}),
    ...(plane ? { plane } : {}),
  };

  const seedDoc = options.targetMode === 'new-part' ? emptyDoc() : baseDoc;
  const sketchNodeIndex = seedDoc.nodes.length;
  let nextDoc = withNode(seedDoc, sketchNode);

  let extrudeNodeIndex: number | null = null;
  if (options.outputMode === 'extrude') {
    const height = Math.min(
      DXF_MAX_EXTRUDE_HEIGHT_MM,
      Math.max(DXF_MIN_EXTRUDE_HEIGHT_MM, Number.isFinite(options.extrudeHeightMM) ? options.extrudeHeightMM : DXF_DEFAULT_EXTRUDE_HEIGHT_MM),
    );
    extrudeNodeIndex = nextDoc.nodes.length;
    nextDoc = withNode(nextDoc, {
      kind: 'extrude',
      sketch: sketchNodeIndex,
      height,
    });
  }

  return {
    doc: nextDoc,
    sketchNodeIndex,
    extrudeNodeIndex,
    profileCount: preview.profileCount,
    holeCount: preview.holeCount,
    widthMM: preview.widthMM,
    heightMM: preview.heightMM,
    unitLabel: preview.unitLabel,
  };
}
