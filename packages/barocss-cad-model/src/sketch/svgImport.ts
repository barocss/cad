// Native editable SketchNode SVG importer for `@barocss/cad-model` (#3752).
// Bridges `@barocss/cad/io`'s `svgToSketchCurves` into first-class editable `SketchNode` features
// (`profile: 'loop'` with `segments`, `regions`, `holes`, and editable `outline` vertices/bulges/beziers)
// ready for Extrude, Revolve, Thin-Extrude, and 2D Sketch Editor re-entry (never underlay-only).
import {
  svgToSketchCurves,
  type SvgImportOptions,
  type SvgImportReport,
  type SvgImportWarning,
  type SvgSketchPath,
  type SvgSketchResult,
  type SvgSketchSegment,
} from '@barocss/cad/io';
import type { DocPlane, LoopSegment, SketchNode, SketchOutline, StudioDoc } from '../doc/types';
import type { SketchShape } from './types';

export interface SvgSketchNodeOptions extends SvgImportOptions {
  /** Sketch placement plane in `StudioDoc` coordinates (defaults to XY plane). */
  readonly plane?: DocPlane;
  /** Optional reference to an existing datum plane node index in `StudioDoc`. */
  readonly planeRef?: number;
  /** Keep all outer profiles inside one multi-region `SketchNode` (default `true`). */
  readonly combineRegions?: boolean;
  /** Preserve open paths as editable construction geometry alongside closed profiles (default `true`). */
  readonly openPathsAsConstruction?: boolean;
}

export interface SvgSketchNodeImportResult {
  /** Primary native editable `SketchNode` (`null` if SVG contained zero geometry). */
  readonly node: SketchNode | null;
  /** All created native editable `SketchNode`s (1 when `combineRegions !== false`, or 1 per profile). */
  readonly nodes: readonly SketchNode[];
  /** Full analytic curve/profile extraction result from `@barocss/cad/io`. */
  readonly sketch: SvgSketchResult;
  /** Transparent import report (units, counts, unsupported elements, self-intersections). */
  readonly report: SvgImportReport;
  readonly warnings: readonly SvgImportWarning[];
}

export interface SvgDocImportResult extends SvgSketchNodeImportResult {
  /** Updated immutable `StudioDoc` with the imported native `SketchNode`(s) appended to `nodes`. */
  readonly doc: StudioDoc;
  /** Indices of the newly added sketch node(s) in `doc.nodes`. */
  readonly nodeIndices: readonly number[];
}

function toDocSegment(s: SvgSketchSegment): LoopSegment {
  if (s.kind === 'line') {
    return { kind: 'line', start: [s.start[0], s.start[1]], end: [s.end[0], s.end[1]] };
  }
  if (s.kind === 'arc') {
    return {
      kind: 'arc',
      start: [s.start[0], s.start[1]],
      end: [s.end[0], s.end[1]],
      center: [s.center[0], s.center[1]],
      direction: s.direction,
    };
  }
  return {
    kind: 'nurbs',
    start: [s.start[0], s.start[1]],
    degree: s.degree,
    knots: [...s.knots],
    controlPoints: s.controlPoints.map(([x, y]) => [x, y] as [number, number]),
    ...(s.weights ? { weights: [...s.weights] } : {}),
  };
}

function arcBulge(
  start: readonly [number, number],
  end: readonly [number, number],
  center: readonly [number, number],
  direction: 'ccw' | 'cw',
): number {
  const t0 = Math.atan2(start[1] - center[1], start[0] - center[0]);
  let t1 = Math.atan2(end[1] - center[1], end[0] - center[0]);
  if (direction === 'ccw') {
    while (t1 <= t0 + 1e-12) t1 += 2 * Math.PI;
  } else {
    while (t1 >= t0 - 1e-12) t1 -= 2 * Math.PI;
  }
  return Math.tan((t1 - t0) / 4);
}

/** Build an editable `SketchOutline` (vertices + analytic arc bulges + cubic Bézier handles) from a closed loop. */
function buildEditableOutline(segments: readonly SvgSketchSegment[]): SketchOutline | undefined {
  if (segments.length < 2) return undefined;
  const points: [number, number][] = [];
  const bulges: number[] = [];
  const beziers: ({ cp1: [number, number]; cp2: [number, number] } | null)[] = [];
  let hasBulge = false;
  let hasBezier = false;

  for (const s of segments) {
    points.push([s.start[0], s.start[1]]);
    if (s.kind === 'arc') {
      const b = arcBulge(s.start, s.end, s.center, s.direction);
      bulges.push(b);
      beziers.push(null);
      if (Math.abs(b) > 1e-12) hasBulge = true;
    } else if (s.kind === 'nurbs' && s.degree === 3 && s.controlPoints.length === 4) {
      bulges.push(0);
      beziers.push({
        cp1: [s.controlPoints[1][0], s.controlPoints[1][1]],
        cp2: [s.controlPoints[2][0], s.controlPoints[2][1]],
      });
      hasBezier = true;
    } else if (s.kind === 'line') {
      bulges.push(0);
      beziers.push(null);
    } else {
      return undefined;
    }
  }

  return {
    points,
    ...(hasBulge ? { bulges } : {}),
    ...(hasBezier ? { beziers } : {}),
  };
}

function openPathToConstructionShape(path: SvgSketchPath): SketchShape[] {
  const out: SketchShape[] = [];
  const segs = path.segments;
  if (segs.length === 0) return out;

  // If the open path is a single cubic Bézier, emit a native editable bezier construction shape
  if (segs.length === 1 && segs[0].kind === 'nurbs' && segs[0].controlPoints.length === 4) {
    const cp = segs[0].controlPoints;
    out.push({
      kind: 'bezier',
      poles: cp.map(([x, y]) => [x, y] as [number, number]),
      construction: true,
    });
    return out;
  }

  // Otherwise emit an open polygon construction shape preserving arc bulges and cubic Bézier handles
  const points: [number, number][] = segs.map(s => [s.start[0], s.start[1]]);
  const lastEnd = segs[segs.length - 1].end;
  points.push([lastEnd[0], lastEnd[1]]);
  const bulges: number[] = [];
  const beziers: ({ cp1: [number, number]; cp2: [number, number] } | null)[] = [];
  let hasBulge = false;
  let hasBezier = false;
  for (const s of segs) {
    if (s.kind === 'arc') {
      const b = arcBulge(s.start, s.end, s.center, s.direction);
      bulges.push(b);
      beziers.push(null);
      if (Math.abs(b) > 1e-12) hasBulge = true;
    } else if (s.kind === 'nurbs' && s.degree === 3 && s.controlPoints.length === 4) {
      bulges.push(0);
      beziers.push({
        cp1: [s.controlPoints[1][0], s.controlPoints[1][1]],
        cp2: [s.controlPoints[2][0], s.controlPoints[2][1]],
      });
      hasBezier = true;
    } else {
      bulges.push(0);
      beziers.push(null);
    }
  }
  out.push({
    kind: 'polygon',
    points,
    closed: false,
    ...(hasBulge ? { bulges } : {}),
    ...(hasBezier ? { beziers } : {}),
    construction: true,
  });
  return out;
}

/**
 * Import an SVG document into native editable `SketchNode` feature(s) (`profile: 'loop'`)
 * ready for Extrude, Revolve, Thin-Extrude, and 2D Sketch editing.
 */
export function importSvgToSketchNode(
  source: string | Uint8Array,
  options: SvgSketchNodeOptions = {},
): SvgSketchNodeImportResult {
  const sketch = svgToSketchCurves(source, options);
  const combineRegions = options.combineRegions !== false;
  const openPathsAsConstruction = options.openPathsAsConstruction !== false;
  const planeFields = {
    ...(options.plane ? { plane: options.plane } : {}),
    ...(options.planeRef !== undefined ? { planeRef: options.planeRef } : {}),
  };

  const constructionShapes: SketchShape[] = openPathsAsConstruction
    ? sketch.openPaths.flatMap(openPathToConstructionShape)
    : [];

  const nodes: SketchNode[] = [];

  if (sketch.profiles.length > 0) {
    if (combineRegions) {
      const first = sketch.profiles[0];
      const regions = sketch.profiles.slice(1).map(p => p.outer.map(toDocSegment));
      const holes = sketch.profiles.flatMap(p => p.holes.map(h => h.map(toDocSegment)));
      const outline = regions.length === 0 && holes.length === 0
        ? buildEditableOutline(first.outer)
        : undefined;
      nodes.push({
        kind: 'sketch',
        profile: 'loop',
        segments: first.outer.map(toDocSegment),
        ...(regions.length > 0 ? { regions } : {}),
        ...(holes.length > 0 ? { holes } : {}),
        ...(outline ? { outline } : {}),
        ...(constructionShapes.length > 0 ? { construction: constructionShapes } : {}),
        ...planeFields,
      });
    } else {
      sketch.profiles.forEach((prof, idx) => {
        const holes = prof.holes.map(h => h.map(toDocSegment));
        const outline = holes.length === 0 ? buildEditableOutline(prof.outer) : undefined;
        nodes.push({
          kind: 'sketch',
          profile: 'loop',
          segments: prof.outer.map(toDocSegment),
          ...(holes.length > 0 ? { holes } : {}),
          ...(outline ? { outline } : {}),
          ...(idx === 0 && constructionShapes.length > 0 ? { construction: constructionShapes } : {}),
          ...planeFields,
        });
      });
    }
  } else if (sketch.openPaths.length > 0) {
    // Open-only SVG: emit an editable open `loop` sketch node (compatible with Thin-Extrude / Sweep / Path Edit)
    const firstOpen = sketch.openPaths[0];
    const lastEnd = firstOpen.segments[firstOpen.segments.length - 1].end;
    const extraConstruction = sketch.openPaths.slice(1).flatMap(openPathToConstructionShape);
    nodes.push({
      kind: 'sketch',
      profile: 'loop',
      segments: firstOpen.segments.map(toDocSegment),
      end: [lastEnd[0], lastEnd[1]],
      closed: false,
      ...(extraConstruction.length > 0 ? { construction: extraConstruction } : {}),
      ...planeFields,
    });
  }

  return Object.freeze({
    node: nodes[0] ?? null,
    nodes: Object.freeze(nodes),
    sketch,
    report: sketch.report,
    warnings: sketch.warnings,
  });
}

/**
 * Immutably import an SVG document as native editable `SketchNode` feature(s) appended to `doc.nodes`.
 */
export function importSvgToDoc(
  doc: StudioDoc,
  source: string | Uint8Array,
  options: SvgSketchNodeOptions = {},
): SvgDocImportResult {
  const imported = importSvgToSketchNode(source, options);
  const startIndex = doc.nodes.length;
  const nextDoc: StudioDoc = imported.nodes.length > 0
    ? { ...doc, nodes: [...doc.nodes, ...imported.nodes] }
    : doc;
  const nodeIndices = imported.nodes.map((_, i) => startIndex + i);
  return Object.freeze({
    ...imported,
    doc: nextDoc,
    nodeIndices: Object.freeze(nodeIndices),
  });
}
