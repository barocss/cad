// A sketch as DXF (R11b, O1): its profile at 1:1 in the sketch plane's own coordinates (mm), for a laser
// cutter or another CAD program. Each loop a closed LWPOLYLINE with its arcs as bulges (a lone circle a
// CIRCLE): the outer loop and the regions on PROFILE, holes on HOLES, construction shapes on CONSTRUCTION.
import { writeDxf, type DxfDocument, type DxfEntity, type DxfVersion, type DxfWriteResult, type DxfXY } from '@barocss/cad';
import { formatDim, resolveDim, type Dim, type LoopSegment, type SketchNode } from '../doc/types';
import { slotSegments, type P2 } from './profile';
import type { SketchShape } from './types';
import { refusal } from '../engine/refusal';
import { bandProfile } from './band';
import { bezierError, wellFormedBezierSegment } from './bezier';
import { evaluateEquationCurveShape } from './equationCurve';
import { loopOf } from './loops';
import { resolveSketchDims } from './reopen';
import { explodeSketchTextItemsToLoops } from '../engine/font/explode';
import { explodeSketchTextShape } from './explodeText';

export const SKETCH_DXF_VERSION = 'cad-studio-sketch-dxf-v1';


const LAYERS = [
  { name: 'PROFILE', color: 7, lineweight: 35 },
  { name: 'HOLES', color: 5, lineweight: 35 },
  { name: 'CONSTRUCTION', color: 8, linetype: 'BC_CONSTRUCTION', lineweight: 18 },
];
const LINETYPES = [{ name: 'BC_CONSTRUCTION', description: 'Construction _ _ _ (2, 1)', pattern: [2, -1] }];

function value(d: Dim, parameters: Readonly<Record<string, number>>): number {
  if (typeof d === 'number') return d;
  const v = resolveDim(d, parameters);
  if (v === null) throw refusal('SKETCH_PARAMETER', `The sketch uses the parameter “${formatDim(d)}”, which has no value.`);
  return v;
}
const point = (p: readonly [Dim, Dim], parameters: Readonly<Record<string, number>>): DxfXY => [value(p[0], parameters), value(p[1], parameters)];

/** The bulge of an arc from a to b about c, turning `ccw` or not: tan(sweep / 4). */
function bulgeOf(a: DxfXY, b: DxfXY, c: DxfXY, ccw: boolean): number {
  let sweep = Math.atan2(b[1] - c[1], b[0] - c[0]) - Math.atan2(a[1] - c[1], a[0] - c[0]);
  if (ccw) { while (sweep <= 0) sweep += 2 * Math.PI; } else { while (sweep >= 0) sweep -= 2 * Math.PI; }
  return Math.tan(sweep / 4);
}

/** A closed loop of segments (each from its start to the next one's) as one entity. */
function loopEntity(segments: readonly { kind: 'line' | 'arc'; start: DxfXY; center?: DxfXY; direction?: 'ccw' | 'cw' }[], layer: string): DxfEntity {
  if (segments.length === 1 && segments[0].kind === 'arc') {
    const s = segments[0], c = s.center!;
    return { type: 'circle', center: c, radius: Math.hypot(s.start[0] - c[0], s.start[1] - c[1]), layer };
  }
  const points = segments.map(s => s.start);
  const bulges = segments.map((s, i) => s.kind === 'arc' ? bulgeOf(s.start, segments[(i + 1) % segments.length].start, s.center!, s.direction !== 'cw') : 0);
  return { type: 'lwpolyline', points, ...(bulges.some(b => b !== 0) ? { bulges } : {}), closed: true, layer };
}

function docLoopEntities(segs: readonly LoopSegment[], parameters: Readonly<Record<string, number>>, layer: string): DxfEntity[] {
  if (!segs.some(s => s.kind === 'nurbs')) {
    return [loopEntity(segs.map(s => {
      if (s.kind === 'line') return { kind: 'line' as const, start: point(s.start, parameters) };
      if (s.kind === 'arc') return { kind: 'arc' as const, start: point(s.start, parameters), center: point(s.center, parameters), direction: s.direction };
      throw new Error('Unexpected segment kind');
    }), layer)];
  }
  const out: DxfEntity[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.kind === 'nurbs') {
      out.push({
        type: 'spline',
        degree: s.degree,
        knots: [...s.knots],
        control: s.controlPoints.map(p => point(p, parameters)),
        weights: [...(s.weights ?? s.controlPoints.map(() => 1))],
        layer,
      });
    } else if (s.kind === 'line') {
      const next = segs[(i + 1) % segs.length];
      out.push({ type: 'lwpolyline', points: [point(s.start, parameters), point(next.start, parameters)], closed: false, layer });
    } else {
      const next = segs[(i + 1) % segs.length];
      const a = point(s.start, parameters), b = point(next.start, parameters), c = point(s.center, parameters);
      out.push({ type: 'lwpolyline', points: [a, b], bulges: [bulgeOf(a, b, c, s.direction !== 'cw'), 0], closed: false, layer });
    }
  }
  return out;
}

function constructionEntities(shape: SketchShape, out: DxfEntity[]): void {
  const layer = 'CONSTRUCTION';
  if (shape.kind === 'rectangle') {
    const [x0, y0] = shape.a, [x1, y1] = shape.b;
    out.push({ type: 'lwpolyline', points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], closed: true, layer });
  } else if (shape.kind === 'circle') out.push({ type: 'circle', center: shape.c, radius: shape.r, layer });
  else if (shape.kind === 'slot') out.push(loopEntity(slotSegments(shape.a as P2, shape.b as P2, shape.r).map(s => s.kind === 'arc' ? { kind: 'arc' as const, start: s.start, center: s.center, direction: s.direction } : { kind: 'line' as const, start: s.start }), layer));
  // Stored Béziers remain non-cutting reference curves in plane-local mm, not profile boundaries.
  else if (shape.kind === 'bezier') {
    const why = bezierError(shape.poles); if (why) throw new Error(why);
    const degree = shape.poles.length - 1;
    out.push({ type: 'spline', degree, knots: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)],
      control: shape.poles.map(p => [p[0], p[1]]), weights: shape.poles.map(() => 1), layer });
  } else if (shape.kind === 'equation-curve') {
    const ev = evaluateEquationCurveShape(shape);
    if (!ev.ok) throw new Error(ev.error);
    const { curve2, segments, closedProfile } = ev.result;
    if (closedProfile) {
      for (const s of segments) {
        if (s.kind === 'nurbs') out.push({ type: 'spline', degree: s.degree, knots: [...s.knots], control: s.controlPoints.map(p => [p[0], p[1]]), weights: [...s.weights], layer });
      }
      for (let i = 0; i < segments.length; i++) {
        const s = segments[i];
        if (s.kind === 'line') {
          const next = segments[(i + 1) % segments.length];
          out.push({ type: 'lwpolyline', points: [[s.start[0], s.start[1]], [next.start[0], next.start[1]]], closed: false, layer });
        }
      }
    } else {
      out.push({ type: 'spline', degree: curve2.degree, knots: [...curve2.knots], control: curve2.controlPoints.map(p => [p[0], p[1]]), weights: [...curve2.weights], layer });
    }
  }
  else if (shape.kind === 'text') {
    const exploded = explodeSketchTextShape(shape);
    for (const poly of exploded.shapes) constructionEntities({ ...poly, construction: true }, out);
  }
  else if (shape.points.length >= 2 || (shape.closed && shape.points.length === 1 && shape.beziers?.[0])) {
    const n = shape.points.length;
    const segCount = shape.closed ? n : n - 1;
    const hasBeziers = !!shape.beziers?.slice(0, segCount).some(Boolean);
    if (hasBeziers) {
      for (let i = 0; i < segCount; i++) {
        const a = shape.points[i], b = shape.points[(i + 1) % n];
        const bez = shape.beziers?.[i];
        if (bez) {
          if (!wellFormedBezierSegment(bez)) throw new Error('Invalid cubic Bézier segment in construction polygon.');
          const why = bezierError([a, bez.cp1, bez.cp2, b]);
          if (why) throw new Error(why);
          out.push({
            type: 'spline',
            degree: 3,
            knots: [0, 0, 0, 0, 1, 1, 1, 1],
            control: [[a[0], a[1]], [bez.cp1[0], bez.cp1[1]], [bez.cp2[0], bez.cp2[1]], [b[0], b[1]]],
            weights: [1, 1, 1, 1],
            layer,
          });
        } else {
          const bulge = shape.bulges?.[i] ?? 0;
          out.push({
            type: 'lwpolyline',
            points: [[a[0], a[1]], [b[0], b[1]]],
            ...(bulge ? { bulges: [bulge, 0] } : {}),
            closed: false,
            layer,
          });
        }
      }
    } else {
      const bulges = shape.bulges?.slice(0, n);
      out.push({ type: 'lwpolyline', points: shape.points, ...(bulges?.some(b => b) ? { bulges: Array.from({ length: n }, (_, i) => bulges[i] ?? 0) } : {}), closed: shape.closed, layer });
    }
    for (const c of shape.circles ?? []) out.push({ type: 'circle', center: c.c, radius: c.r, layer });
  }
}

/** A sketch node as a DXF document in its plane's coordinates (mm). */
export function sketchDxfDocument(sketch: SketchNode, parameters: Readonly<Record<string, number>>): DxfDocument {
  // (A band sketch is drawn as the loop it makes, its construction sources as reference shapes.)
  const entities: DxfEntity[] = [];
  if (sketch.profile === 'text') {
    const expanded = explodeSketchTextItemsToLoops(sketch.texts, parameters);
    entities.push(...docLoopEntities(expanded.segments, parameters, 'PROFILE'));
    for (const r of expanded.regions) entities.push(...docLoopEntities(r, parameters, 'PROFILE'));
    for (const h of expanded.holes) entities.push(...docLoopEntities(h, parameters, 'HOLES'));
    for (const c of (sketch.construction ?? []) as SketchShape[]) if (c && typeof c === 'object' && 'kind' in c) constructionEntities(c, entities);
    return { units: 'mm', linetypes: LINETYPES, layers: LAYERS, entities };
  }
  const banded = bandProfile(sketch, parameters);
  const node = (banded.profile !== 'text' && banded.offsets?.length
    ? resolveSketchDims(banded, parameters)
    : banded) as Exclude<SketchNode, { profile: 'band' | 'text' }>;
  if (node.profile === 'rectangle') {
    const [x0, y0] = point(node.min, parameters), [x1, y1] = point(node.max, parameters);
    entities.push({ type: 'lwpolyline', points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], closed: true, layer: 'PROFILE' });
  } else if (node.profile === 'circle') entities.push({ type: 'circle', center: point(node.center, parameters), radius: value(node.radius, parameters), layer: 'PROFILE' });
  else if (node.profile === 'polygon') entities.push({ type: 'lwpolyline', points: node.points.map(p => point(p, parameters)), closed: node.closed !== false, layer: 'PROFILE' });
  else if (node.profile === 'curve') {
    const ctrl = node.curves.flatMap(cur => cur.controlPoints.map(([x, y]) => point([x, y], parameters)));
    if (ctrl.length >= 2) entities.push({ type: 'lwpolyline', points: ctrl, closed: node.closed === true, layer: 'PROFILE' });
  } else entities.push(...docLoopEntities(loopOf(node, parameters), parameters, 'PROFILE'));
  for (const r of node.regions ?? []) entities.push(...docLoopEntities(r, parameters, 'PROFILE'));
  for (const h of node.holes ?? []) entities.push(...docLoopEntities(h, parameters, 'HOLES'));
  for (const c of (node.construction ?? []) as SketchShape[]) if (c && typeof c === 'object' && 'kind' in c) constructionEntities(c, entities);
  return { units: 'mm', linetypes: LINETYPES, layers: LAYERS, entities };
}

/** A sketch as a DXF file (AC1015 by default, or R12). */
export function sketchDxf(node: SketchNode, parameters: Readonly<Record<string, number>>, version: DxfVersion = 'AC1015'): DxfWriteResult {
  return writeDxf(sketchDxfDocument(node, parameters), { version });
}
