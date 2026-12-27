// A part's faces as mates read them: each persistent face name with its exact plane, cylinder, sphere or cone, and its
// straight and circular edges (O24 c), in the part's own coordinates, from the kernel's B-rep (not the display mesh,
// which is single precision).
import { evaluateCadPart, evaluateNurbs2, faceGeometry, type Brep } from '@barocss/cad';
import { curvedFace, detectSlotsFromFaces, edgeKey, edgePoints, edgeShape, loopCurves, mergeEdges, nurbsEdgeShape, planeMoment } from './shapes';
import { withBeadRetry } from '../engine/part';
import { dimNumber, type DocPlane, type LoopSegment, type PartInstance, type SketchNode, type StudioDoc } from '../doc/types';
import { featureId } from '../doc/ids';
import { modelOf } from '../engine/directModel';
import { arcOf } from '../sketch/profile';
import { add, cross, dot, len, scale, sub, unit } from '../engine/vec3';
import { BASE, type FaceTable, type MateFace, type Vec3 } from './matesCore';
import { segmentsLength, type CurveSegment } from './pathCurve';
import { clean } from '../engine/placement';
import { datumWorld, readReferences } from '../engine/datumReferences';
import { occurrenceProblem, splitPart } from '../doc/occurrencePath';
import { faceKey } from '../engine/faceKey';
export { faceKey };
import { savedInstanceOf } from '../engine/instanceRigidity';
import { cutBase, cutsOf, partBoxOf } from '../engine/assemblyCut';
import { isLocalOnlyPart, LOCAL_DATUM_MATE_PLANES } from './frameIsolation';
/** Values within a nanometre of a round number are that number (a circle read back from its NURBS). */
const snap = (p: readonly number[]): Vec3 => [clean(p[0]), clean(p[1]), clean(p[2])];
const snapUnit = (p: readonly number[]): Vec3 => {
  const q = p.map(v => clean(v, 1e-12)), l = Math.hypot(q[0], q[1], q[2]);
  return [q[0] / l, q[1] / l, q[2] / l];
};
/** A part's origin planes as mate faces: `origin:xy` faces +Z, `origin:xz` +Y, `origin:yz` +X. */
export const ORIGIN_PLANES: FaceTable = {
  'origin:xy': { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1] },
  'origin:xz': { kind: 'plane', point: [0, 0, 0], normal: [0, 1, 0] },
  'origin:yz': { kind: 'plane', point: [0, 0, 0], normal: [1, 0, 0] },
};
/**
 * The flat and cylindrical faces of a part by name (pieces of one face, `x#1` and `x#2`, read as `x`). Cached by the
 * part's content: an evaluation fills it from the B-rep it built (rememberFaceTable, PERF3 A1); otherwise reading it
 * evaluates the part here (about a second for a 16-hole plate: on the main thread, once per content).
 */
export function faceTableOf(doc: StudioDoc): FaceTable {
  if (!doc.nodes.length && !doc.direct?.objects?.length) return { ...ORIGIN_PLANES };
  const key = faceKey(doc), have = tableCache.get(key);
  if (have) { tableCache.delete(key); tableCache.set(key, have); return have; }
  let table: FaceTable = { ...ORIGIN_PLANES };
  if (doc.nodes.length) {
    try {
      const outputs = withBeadRetry(doc, part => evaluateCadPart(part)).outputs;
      table = faceTableFrom(outputs);
    } catch { /* sketch-only or incomplete doc: still expose sketch/direct curves */ }
  }
  table = withDocCurves(table, doc);
  remember(key, table);
  return table;
}
/** A part's evaluation's face table, kept for faceTableOf (by the part's content). */
export function rememberFaceTable(doc: StudioDoc, table: FaceTable): void {
  if (doc.nodes.length || doc.direct?.objects?.length) remember(faceKey(doc), table);
}
function remember(key: string, table: FaceTable) { tableCache.delete(key); tableCache.set(key, table); if (tableCache.size > 128) tableCache.delete(tableCache.keys().next().value!); }
/**
 * The face table of a part's outputs (their B-reps): flat and round faces, spheres and cones (O24 c), a flat face's
 * centroid and a round face's or a cone's extent along its axis, its straight, circular, and spline edges by name (the
 * pieces of one edge, `x|y#1` and `x|y#2`, read as `x|y` when they are one circle, line or connected curve; else each
 * by its own), and detected straight/arc slots (`<feature>.slot`).
 */
interface CachedBrepFace {
  readonly face: Brep['faces'][number];
  readonly name: string;
  readonly ownEntry: MateFace | undefined;
  readonly entryUsed: MateFace | undefined;
  readonly points: readonly Vec3[] | null;
  readonly moment: { readonly area: number; readonly moment: Vec3 } | null | undefined;
  readonly span: readonly [number, number] | undefined;
}
interface CachedBrepExtract {
  readonly faces: readonly CachedBrepFace[];
  readonly edges: readonly { readonly key: string; readonly raw: string; readonly shape: MateFace }[];
}
const brepExtractCache = new WeakMap<Brep, CachedBrepExtract>();
/** Collects all boundary loop polylines and flat point samples for a single B-rep face. */
function extractFaceRings(
  f: Brep['faces'][number],
  loops: ReadonlyMap<string, Brep['loops'][number]>,
  coedges: ReadonlyMap<string, Brep['coedges'][number]>,
  edgePts: ReadonlyMap<string, Vec3[]>,
): { rings: { curves: Vec3[][]; outer: boolean }[]; points: Vec3[] } {
  const rings: { curves: Vec3[][]; outer: boolean }[] = [];
  const points: Vec3[] = [];
  for (const id of f.loops) {
    const l = loops.get(id)!;
    const curves = loopCurves(l, coedges, edgePts);
    rings.push({ curves, outer: l.kind === 'outer' });
    for (const curve of curves) for (const p of curve) points.push(p);
  }
  return { rings, points };
}
/** Computes the intrinsic area moment (planar) or axial span (cylindrical/conical) for a face's rings. */
function computeFaceMeasure(
  entry: MateFace,
  rings: { curves: Vec3[][]; outer: boolean }[],
): { moment?: { area: number; moment: Vec3 } | null; span?: [number, number] } {
  if (entry.kind === 'plane') return { moment: planeMoment(rings, entry.normal) };
  if (entry.kind === 'cylinder' || entry.kind === 'cone') {
    let lo = Infinity, hi = -Infinity;
    for (const r of rings) for (const curve of r.curves) for (const p of curve) {
      const t = (p[0] - entry.point[0]) * entry.axis[0] + (p[1] - entry.point[1]) * entry.axis[1] + (p[2] - entry.point[2]) * entry.axis[2];
      lo = Math.min(lo, t); hi = Math.max(hi, t);
    }
    return { span: [lo, hi] };
  }
  return {};
}
/** Accumulates a single face's precomputed or fallback measure into the combined face table maps. */
function applyFaceMeasure(
  name: string,
  entry: MateFace,
  moment: { readonly area: number; readonly moment: Vec3 } | null | undefined,
  span: readonly [number, number] | undefined,
  moments: Map<string, { area: number; moment: Vec3 }>,
  spans: Map<string, [number, number]>,
  noCentre: Set<string>,
): void {
  if (entry.kind === 'plane') {
    if (!moment) { noCentre.add(name); return; }
    const had = moments.get(name);
    moments.set(name, had ? { area: had.area + moment.area, moment: [had.moment[0] + moment.moment[0], had.moment[1] + moment.moment[1], had.moment[2] + moment.moment[2]] } : { area: moment.area, moment: [...moment.moment] });
  } else if ((entry.kind === 'cylinder' || entry.kind === 'cone') && span) {
    const [lo, hi] = spans.get(name) ?? [Infinity, -Infinity];
    spans.set(name, [Math.min(lo, span[0]), Math.max(hi, span[1])]);
  }
}
/** Extracts per-B-rep face entries, ring measures, and edges once per immutable Brep instance. */
function brepExtractOf(b: Brep): CachedBrepExtract {
  const cached = brepExtractCache.get(b);
  if (cached) return cached;
  const localTable: FaceTable = { ...ORIGIN_PLANES };
  const loops = new Map(b.loops.map(l => [l.id, l]));
  const coedges = new Map(b.coedges.map(c => [c.id, c]));
  const edgePts = new Map<string, Vec3[]>();
  for (const e of b.edges) edgePts.set(e.id, edgePoints(e));
  const faces: CachedBrepFace[] = [];
  for (const f of b.faces) {
    const name = (f.name ?? f.id).replace(/#\d+$/, '');
    let ownEntry: MateFace | undefined;
    if (!localTable[name]) {
      try {
        const g = faceGeometry(f);
        if (g.kind === 'plane') ownEntry = { kind: 'plane', point: snap(g.o), normal: snapUnit(g.n) };
        else if (g.kind === 'cylinder') ownEntry = { kind: 'cylinder', point: snap(g.c), axis: snapUnit(g.a), radius: clean(g.r), outer: g.out > 0 };
        else { const c = curvedFace(f); if (c) ownEntry = c; }
      } catch { /* a general surface: not mateable */ }
      if (ownEntry) localTable[name] = ownEntry;
    }
    const entry = localTable[name];
    if (!entry || entry.kind === 'sphere' || name.startsWith('origin:')) {
      faces.push({ face: f, name, ownEntry, entryUsed: entry, points: null, moment: undefined, span: undefined });
      continue;
    }
    const { rings, points } = extractFaceRings(f, loops, coedges, edgePts);
    const { moment, span } = computeFaceMeasure(entry, rings);
    faces.push({ face: f, name, ownEntry, entryUsed: entry, points, moment, span });
  }
  const edges: { key: string; raw: string; shape: MateFace }[] = [];
  for (const e of b.edges) {
    const key = e.name ? edgeKey(e.name) : null;
    if (!key) continue;
    const closed = e.vertices[0] === e.vertices[1];
    const shape = edgeShape(edgePts.get(e.id)!, closed) ?? nurbsEdgeShape(e, closed);
    if (shape) edges.push({ key, raw: e.name!, shape });
  }
  const out: CachedBrepExtract = { faces, edges };
  brepExtractCache.set(b, out);
  return out;
}
export function faceTableFrom(outputs: readonly { readonly brep: Brep }[]): FaceTable {
  // Every part's origin planes (in its own coordinates) mate like flat faces.
  const table: FaceTable = { ...ORIGIN_PLANES };
  const moments = new Map<string, { area: number; moment: Vec3 }>(), spans = new Map<string, [number, number]>(), edges = new Map<string, { raw: string; shape: MateFace }[]>();
  const facePts = new Map<string, Vec3[]>();
  const noCentre = new Set<string>();
  for (const o of outputs) {
    const b = o.brep, ext = brepExtractOf(b);
    let fallbackMaps: {
      loops: Map<string, Brep['loops'][number]>;
      coedges: Map<string, Brep['coedges'][number]>;
      edgePts: Map<string, Vec3[]>;
    } | null = null;
    for (const c of ext.faces) {
      const name = c.name;
      if (!table[name] && c.ownEntry) table[name] = c.ownEntry;
      const entry = table[name];
      if (!entry || entry.kind === 'sphere' || name.startsWith('origin:')) continue;
      if (entry === c.entryUsed && c.points !== null) {
        const collected = facePts.get(name) ?? [];
        for (const p of c.points) collected.push(p);
        facePts.set(name, collected);
        applyFaceMeasure(name, entry, c.moment, c.span, moments, spans, noCentre);
        continue;
      }
      if (!fallbackMaps) {
        const edgePts = new Map<string, Vec3[]>();
        for (const e of b.edges) edgePts.set(e.id, edgePoints(e));
        fallbackMaps = {
          loops: new Map(b.loops.map(l => [l.id, l])),
          coedges: new Map(b.coedges.map(ce => [ce.id, ce])),
          edgePts,
        };
      }
      const { rings, points } = extractFaceRings(c.face, fallbackMaps.loops, fallbackMaps.coedges, fallbackMaps.edgePts);
      const collected = facePts.get(name) ?? [];
      for (const p of points) collected.push(p);
      facePts.set(name, collected);
      const { moment, span } = computeFaceMeasure(entry, rings);
      applyFaceMeasure(name, entry, moment, span, moments, spans, noCentre);
    }
    for (const e of ext.edges) {
      (edges.get(e.key) ?? edges.set(e.key, []).get(e.key)!).push({ raw: e.raw, shape: e.shape });
    }
  }
  for (const [name, m] of moments) { const f = table[name]; if (f.kind === 'plane' && !noCentre.has(name) && Math.abs(m.area) > 1e-12) table[name] = { ...f, centre: snap([m.moment[0] / m.area, m.moment[1] / m.area, m.moment[2] / m.area]) }; }
  for (const [name, sp] of spans) { const f = table[name]; if ((f.kind === 'cylinder' || f.kind === 'cone') && sp[0] <= sp[1]) table[name] = { ...f, span: [clean(sp[0]), clean(sp[1])] }; }
  // (An edge's pieces: one entry when they are one circle, one line or one connected curve, else each by its own name.)
  for (const [key, pieces] of edges) {
    let one: MateFace | null = pieces[0].shape;
    for (let k = 1; one && k < pieces.length; k++) one = mergeEdges(one, pieces[k].shape);
    if (one) table[key] = one; else for (const p of pieces) table[p.raw] = p.shape;
  }
  for (const [slotName, slotFace] of Object.entries(detectSlotsFromFaces(table, facePts))) {
    if (!table[slotName]) table[slotName] = slotFace;
  }
  return table;
}
function planeFrame(plane?: DocPlane): { o: Vec3; x: Vec3; y: Vec3; n: Vec3 } {
  if (!plane) return { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };
  const n = snapUnit(plane.normal);
  const rawX = sub(plane.xAxis, scale(n, dot(plane.xAxis, n)));
  const x = len(rawX) > 1e-9 ? unit(rawX) : (Math.abs(n[0]) < 0.9 ? unit(sub([1, 0, 0], scale(n, n[0]))) : unit(sub([0, 1, 0], scale(n, n[1]))));
  return { o: snap(plane.origin), x, y: unit(cross(n, x)), n };
}
const lift2D = (f: { o: Vec3; x: Vec3; y: Vec3 }, p: readonly [number, number]): Vec3 =>
  add(f.o, add(scale(f.x, p[0]), scale(f.y, p[1])));
function loopSegmentsToCurveSegments(
  segs: readonly LoopSegment[],
  params: Readonly<Record<string, number>>,
  frame: { o: Vec3; x: Vec3; y: Vec3; n: Vec3 },
): CurveSegment[] {
  const out: CurveSegment[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i], next = segs[(i + 1) % segs.length];
    const p0: [number, number] = [dimNumber(s.start[0], params), dimNumber(s.start[1], params)];
    const p1: [number, number] = [dimNumber(next.start[0], params), dimNumber(next.start[1], params)];
    const a3 = lift2D(frame, p0), b3 = lift2D(frame, p1);
    if (s.kind === 'line') {
      if (len(sub(b3, a3)) > 1e-9) out.push({ kind: 'line', start: a3, end: b3 });
    } else if (s.kind === 'arc') {
      const c2: [number, number] = [dimNumber(s.center[0], params), dimNumber(s.center[1], params)];
      const r = Math.hypot(p0[0] - c2[0], p0[1] - c2[1]);
      if (!(r > 1e-9)) continue;
      const a0 = Math.atan2(p0[1] - c2[1], p0[0] - c2[0]);
      const a1 = Math.atan2(p1[1] - c2[1], p1[0] - c2[0]);
      let sweep = s.direction === 'ccw' ? a1 - a0 : a0 - a1;
      while (sweep <= 1e-12) sweep += 2 * Math.PI;
      while (sweep > 2 * Math.PI + 1e-12) sweep -= 2 * Math.PI;
      out.push({
        kind: 'arc',
        center: lift2D(frame, c2),
        axis: frame.n,
        radius: r,
        start: a3,
        end: b3,
        sweep: s.direction === 'ccw' ? sweep : -sweep,
      });
    } else if (s.kind === 'nurbs') {
      const n = Math.max(8, Math.min(32, s.controlPoints.length * 2));
      const u0 = s.knots[0], u1 = s.knots[s.knots.length - 1];
      const curve2 = {
        degree: s.degree,
        knots: s.knots,
        controlPoints: s.controlPoints.map(p => [dimNumber(p[0], params), dimNumber(p[1], params)] as [number, number]),
        weights: s.weights,
      };
      let prev3 = a3;
      for (let k = 1; k <= n; k++) {
        const pt2d = evaluateNurbs2(curve2, u0 + ((u1 - u0) * k) / n);
        const cur3 = lift2D(frame, [pt2d[0], pt2d[1]]);
        if (len(sub(cur3, prev3)) > 1e-9) out.push({ kind: 'line', start: prev3, end: cur3 });
        prev3 = cur3;
      }
    }
  }
  return out;
}
function sketchCurveFromPolygon(
  points: readonly [number, number][],
  bulges: readonly number[] | undefined,
  closed: boolean,
  frame: { o: Vec3; x: Vec3; y: Vec3; n: Vec3 },
): CurveSegment[] {
  const n = points.length, out: CurveSegment[] = [];
  if (n < 2) return out;
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i], b = points[(i + 1) % n], bulge = bulges?.[i] ?? 0;
    const a3 = lift2D(frame, a), b3 = lift2D(frame, b);
    if (len(sub(b3, a3)) <= 1e-9) continue;
    if (!bulge || Math.abs(bulge) < 1e-12) {
      out.push({ kind: 'line', start: a3, end: b3 });
    } else {
      const arc = arcOf(a, b, bulge);
      out.push({
        kind: 'arc',
        center: lift2D(frame, arc.center),
        axis: frame.n,
        radius: arc.radius,
        start: a3,
        end: b3,
        sweep: arc.sweep,
      });
    }
  }
  return out;
}
function curveFaceOf(segments: CurveSegment[], closed: boolean): MateFace | null {
  if (!segments.length) return null;
  const length = segmentsLength(segments);
  if (!(length > 1e-7)) return null;
  const first = segments[0];
  const point = first.kind === 'nurbs' ? first.controlPoints[0] : first.start;
  return { kind: 'curve', point: snap(point), segments, ...(closed ? { closed: true } : {}), length: clean(length) };
}
function slotFromSegments(
  segs: readonly CurveSegment[],
  axis: Vec3,
): Extract<MateFace, { kind: 'slot' }> | null {
  if (segs.length !== 4) return null;
  const lines = segs.filter((s): s is Extract<CurveSegment, { kind: 'line' }> => s.kind === 'line');
  const arcs = segs.filter((s): s is Extract<CurveSegment, { kind: 'arc' }> => s.kind === 'arc');
  if (lines.length === 2 && arcs.length === 2) {
    const r = arcs[0].radius, tol = Math.max(1e-3, 1e-3 * r);
    if (Math.abs(arcs[1].radius - r) <= tol && Math.abs(Math.abs(arcs[0].sweep) - Math.PI) < 1e-3 && Math.abs(Math.abs(arcs[1].sweep) - Math.PI) < 1e-3) {
      const d = len(sub(arcs[1].center, arcs[0].center));
      if (d > tol) {
        return { kind: 'slot', slotKind: 'straight', point: snap(arcs[0].center), end: snap(arcs[1].center), axis: snapUnit(axis), radius: clean(r), length: clean(d) };
      }
    }
  }
  if (arcs.length === 4) {
    // Arc slot: two semicircular end caps (|sweep| ≈ π, radius r) + two concentric side arcs (R-r, R+r).
    const caps = arcs.filter(a => Math.abs(Math.abs(a.sweep) - Math.PI) < 1e-3);
    const sides = arcs.filter(a => !caps.includes(a));
    if (caps.length === 2 && sides.length === 2) {
      const r = caps[0].radius, tol = Math.max(1e-3, 1e-3 * r);
      const rIn = Math.min(sides[0].radius, sides[1].radius), rOut = Math.max(sides[0].radius, sides[1].radius);
      const rMid = (rIn + rOut) * 0.5;
      if (Math.abs(caps[1].radius - r) <= tol && Math.abs((rOut - rIn) * 0.5 - r) <= tol && len(sub(sides[0].center, sides[1].center)) <= tol) {
        const origin = sides[0].center;
        const p1 = caps[0].center, p2 = caps[1].center;
        const sideRef = sides[0].radius === rOut ? sides[0] : sides[1];
        const e0 = unit(sub(p1, origin)), e1 = cross(axis, e0);
        const v2 = unit(sub(p2, origin));
        let ccw = Math.atan2(dot(v2, e1), dot(v2, e0));
        if (ccw <= 1e-12) ccw += 2 * Math.PI;
        // Midpoint of outer side arc determines sweep sign.
        const midAngle = sideRef.sweep * 0.5;
        const se0 = unit(sub(sideRef.start, origin)), se1 = cross(sideRef.axis, se0);
        const midPt = add(origin, scale(add(scale(se0, Math.cos(midAngle)), scale(se1, Math.sin(midAngle))), sideRef.radius));
        let ma = Math.atan2(dot(sub(midPt, origin), e1), dot(sub(midPt, origin), e0));
        if (ma < 0) ma += 2 * Math.PI;
        const sweep = ma > 1e-3 && ma < ccw - 1e-3 ? ccw : -(2 * Math.PI - ccw);
        return {
          kind: 'slot', slotKind: 'arc', point: snap(p1), end: snap(p2), axis: snapUnit(axis),
          radius: clean(r), length: clean(rMid * Math.abs(sweep)), center: snap(origin), arcRadius: clean(rMid), sweep,
        };
      }
    }
  }
  return null;
}
function extractSketchEntries(node: SketchNode, id: string, params: Readonly<Record<string, number>>): FaceTable {
  const out: FaceTable = {};
  const frame = planeFrame(node.plane);
  try {
    if (node.profile === 'loop') {
      const segs = loopSegmentsToCurveSegments(node.segments, params, frame);
      const cf = curveFaceOf(segs, true);
      if (cf) out[`${id}.curve`] = cf;
      if (node.slot) {
        const p1 = lift2D(frame, node.slot.a), p2 = lift2D(frame, node.slot.b), d = len(sub(p2, p1));
        if (d > 1e-7 && node.slot.r > 0) {
          out[`${id}.slot`] = { kind: 'slot', slotKind: 'straight', point: snap(p1), end: snap(p2), axis: frame.n, radius: clean(node.slot.r), length: clean(d) };
        }
      } else {
        const inferred = slotFromSegments(segs, frame.n);
        if (inferred) out[`${id}.slot`] = inferred;
      }
    } else if (node.profile === 'polygon') {
      const pts: [number, number][] = node.points.map(p => [dimNumber(p[0], params), dimNumber(p[1], params)]);
      const closed = node.outline?.spline ? node.outline.spline.closed : true;
      const segs = sketchCurveFromPolygon(pts, node.outline?.bulges, closed, frame);
      const cf = curveFaceOf(segs, closed);
      if (cf) out[`${id}.curve`] = cf;
    } else if (node.profile === 'rectangle') {
      const x0 = dimNumber(node.min[0], params), y0 = dimNumber(node.min[1], params);
      const x1 = dimNumber(node.max[0], params), y1 = dimNumber(node.max[1], params);
      const segs = sketchCurveFromPolygon([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], undefined, true, frame);
      const cf = curveFaceOf(segs, true);
      if (cf) out[`${id}.curve`] = cf;
    } else if (node.profile === 'circle') {
      const cx = dimNumber(node.center[0], params), cy = dimNumber(node.center[1], params), r = dimNumber(node.radius, params);
      if (r > 1e-7) {
        const c3 = lift2D(frame, [cx, cy]), s3 = lift2D(frame, [cx + r, cy]);
        const seg: CurveSegment = { kind: 'arc', center: c3, axis: frame.n, radius: r, start: s3, end: s3, sweep: 2 * Math.PI };
        const cf = curveFaceOf([seg], true);
        if (cf) out[`${id}.curve`] = cf;
      }
    }
    // Construction shapes (open splines, polylines, Beziers, slots) are also mateable path/slot targets.
    if (Array.isArray(node.construction)) {
      node.construction.forEach((shape, k) => {
        if (!shape || typeof shape !== 'object') return;
        const s = shape as Record<string, unknown>;
        if (s.kind === 'polygon' && Array.isArray(s.points) && s.points.length >= 2) {
          const pts = s.points as [number, number][];
          const bulges = Array.isArray(s.bulges) ? s.bulges as number[] : undefined;
          const closed = !!s.closed;
          const segs = sketchCurveFromPolygon(pts, bulges, closed, frame);
          const cf = curveFaceOf(segs, closed);
          if (cf) out[`${id}.curve#c${k}`] = cf;
        } else if (s.kind === 'bezier' && Array.isArray(s.poles) && s.poles.length >= 2) {
          const poles = (s.poles as [number, number][]).map(p => lift2D(frame, p));
          const deg = Math.min(3, poles.length - 1);
          const knots = [...Array(deg + 1).fill(0), ...Array(poles.length - deg - 1).fill(0).map((_, idx) => (idx + 1) / (poles.length - deg)), ...Array(deg + 1).fill(1)];
          const seg: CurveSegment = { kind: 'nurbs', degree: deg, knots, controlPoints: poles, weights: poles.map(() => 1) };
          const cf = curveFaceOf([seg], false);
          if (cf) out[`${id}.curve#c${k}`] = cf;
        } else if (s.kind === 'slot' && Array.isArray(s.a) && Array.isArray(s.b) && typeof s.r === 'number' && s.r > 0) {
          const p1 = lift2D(frame, s.a as [number, number]), p2 = lift2D(frame, s.b as [number, number]), d = len(sub(p2, p1));
          if (d > 1e-7) out[`${id}.slot#c${k}`] = { kind: 'slot', slotKind: 'straight', point: snap(p1), end: snap(p2), axis: frame.n, radius: clean(s.r), length: clean(d) };
        }
      });
    }
  } catch { /* ignore unresolvable sketch expressions */ }
  return out;
}
/** Merge sketch curves/slots and direct NURBS curves from `doc` onto a B-rep face table. */
export function withDocCurves(table: FaceTable, doc: StudioDoc): FaceTable {
  let out: FaceTable | null = null;
  const put = (key: string, face: MateFace) => {
    if (table[key]) return;
    if (!out) out = { ...table };
    if (!out[key]) out[key] = face;
  };
  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (node.kind !== 'sketch' || node.suppressed) continue;
    const id = featureId(doc.nodes, i);
    for (const [k, f] of Object.entries(extractSketchEntries(node, id, doc.parameters))) put(k, f);
  }
  if (doc.direct?.objects?.length) {
    for (const obj of doc.direct.objects) {
      if (obj.hidden) continue;
      const src = doc.direct.sources[obj.source];
      if (!src) continue;
      try {
        const model = modelOf(src);
        const geom = model.objects.find(o => o.id === obj.geometry);
        if (!geom || geom.kind !== 'curve') continue;
        const seg: CurveSegment = {
          kind: 'nurbs',
          degree: geom.degree,
          knots: [...geom.knots],
          controlPoints: geom.controlPoints.map(p => [p[0], p[1], p[2]] as Vec3),
          weights: [...geom.weights],
        };
        const length = segmentsLength([seg]);
        if (!(length > 1e-7)) continue;
        const closed = len(sub(seg.controlPoints[0], seg.controlPoints[seg.controlPoints.length - 1])) <= 1e-6;
        put(`curve:${obj.id}`, { kind: 'curve', point: snap(seg.controlPoints[0]), segments: [seg], ...(closed ? { closed: true } : {}), length: clean(length) });
      } catch { /* invalid direct source: skip */ }
    }
  }
  return out ?? table;
}
/** What a part's faces depend on: its nodes, parameters, and direct curves. */
/** The part face cache key lives in engine/faceKey.ts (re-exported above). */
// Face tables by part content (reading them evaluates the part), shared by mates, the chat's assembly tools,
// stored references' signatures (engine/references.ts), the requirement checks and the print rules.
const tableCache = new Map<string, FaceTable>();
/** A part's face table, cached by its content (the same as faceTableOf). */
export function tableOf(doc: StudioDoc): FaceTable {
  return faceTableOf(doc);
}
/**
 * The face tables of a document's parts: the base part's own, an instance's by its id (a sub-assembly: its own faces,
 * read from it folded as flattenAssembly folds it, as the studio reads it), and a part inside a sub-assembly by its path (`sub1/p2`): its faces
 * by its own names, in the sub-assembly's coordinates (undefined when the path leads nowhere).
 */
/**
 * Promotes faces and edges created by Assembly Cuts (`made.command === 'assembly-cut'`) onto deterministic
 * `assembly-cut:<cutId>.<face>` TopoKey aliases while retaining native evaluated face names (#4414).
 */
export function promoteAssemblyCutFaceTable(cutDoc: StudioDoc, rawTable: FaceTable): FaceTable {
  const toolFeatureToCutId = new Map<string, string>();
  for (let ni = 0; ni < cutDoc.nodes.length; ni++) {
    const node = cutDoc.nodes[ni];
    if (
      node.kind === 'difference'
      && node.made?.command === 'assembly-cut'
      && typeof node.made.values?.cut === 'string'
    ) {
      toolFeatureToCutId.set(featureId(cutDoc.nodes, node.tool.node), node.made.values.cut);
    }
  }
  if (toolFeatureToCutId.size === 0) return rawTable;
  const promoted: FaceTable = { ...rawTable };
  for (const [key, face] of Object.entries(rawTable)) {
    const segs = key.split('|');
    let replaced = false;
    const mapped = segs.map(seg => {
      const dotIdx = seg.indexOf('.');
      if (dotIdx <= 0) return seg;
      const cutId = toolFeatureToCutId.get(seg.slice(0, dotIdx));
      if (!cutId) return seg;
      replaced = true;
      return `assembly-cut:${cutId}${seg.slice(dotIdx)}`;
    });
    if (replaced) promoted[mapped.join('|')] = face;
  }
  return promoted;
}

export interface TablesForDeps {
  bodyDocOf: (inst: PartInstance) => StudioDoc;
  flatOf: (doc: StudioDoc) => StudioDoc;
  pathTable: (flat: FaceTable, doc: StudioDoc, path: readonly string[]) => FaceTable;
}

export function createTablesFor({ bodyDocOf, flatOf, pathTable }: TablesForDeps) {
  function tableWithAssemblyCuts(flat: StudioDoc, inst: PartInstance, parent: StudioDoc): FaceTable {
    const cuts = !inst.doc.instances?.length ? cutsOf(inst, parent) : [];
    if (!cuts.length) return tableOf(flat);
    const validCuts = cuts.filter(c => {
      const p = c?.profile as { kind?: string; radius?: number; w?: number; d?: number } | undefined;
      const okProfile =
        (p?.kind === 'circle' && typeof p.radius === 'number' && p.radius > 0)
        || (p?.kind === 'rectangle' && typeof p.w === 'number' && p.w > 0 && typeof p.d === 'number' && p.d > 0);
      return okProfile && Array.isArray(c.at) && c.at.length === 3 && Array.isArray(c.dir) && c.dir.some(v => v !== 0);
    });
    if (!validCuts.length) return tableOf(flat);
    try {
      const box = validCuts.some(c => c.depth === 'through') ? partBoxOf(flat, bodyDocOf(inst)) : null;
      const cutDoc = cutBase(flat, savedInstanceOf(inst), validCuts, box);
      const rawTable = tableOf(cutDoc);
      if (Object.keys(rawTable).length <= Object.keys(ORIGIN_PLANES).length) return tableOf(flat);
      return promoteAssemblyCutFaceTable(cutDoc, rawTable);
    } catch {
      return tableOf(flat);
    }
  }
  
  const tablesFor = (doc: StudioDoc) => (part: string): FaceTable | undefined => {
    if (part === BASE) return withDatums(tableOf(doc), doc);
    const { host, path } = splitPart(part), inst = doc.instances?.find(i => i.id === host);
    if (!inst) return undefined;
    // (A flexible sub-assembly occurrence: its faces where its joint values put its parts, assembly/flexible.ts.)
    const body = bodyDocOf(inst);
    let flat = body;
    try { flat = flatOf(body); } catch { /* a document that cannot be folded: its own features, as before */ }
    const table = !path.length && !inst.doc.instances?.length ? tableWithAssemblyCuts(flat, inst, doc) : tableOf(flat);
    if (path.length) return occurrenceProblem(inst.doc, host, path) ? undefined : pathTable(table, body, path);
    // (A sub-assembly's own faces only: a part inside is mated by its path, not by a folded name that moves with its siblings.)
    const resolved = inst.doc.instances?.length ? pathTable(table, body, []) : table;
    return isLocalOnlyPart(inst) ? { ...LOCAL_DATUM_MATE_PLANES, ...resolved } : resolved;
  };
  /**
   * The base part's datums as mate targets (A6.3, O75): `datum:<id>`, where its locked reference puts it — a plane datum
   * a flat face, an axis datum a round one (an axis to put a shaft on, radius its fitted one or 0). Point datums do not mate.
   */
  return tablesFor;
}

export function withDatums(table: FaceTable, doc: StudioDoc): FaceTable {
  const set = readReferences(doc.references);
  if (!set.datums.length) return table;
  const out: FaceTable = { ...table };
  for (const d0 of set.datums) {
    const d = datumWorld(set, d0);
    if (d.kind === 'plane' && d.normal) out[`datum:${d.id}`] = { kind: 'plane', point: snap(d.origin), normal: snapUnit(d.normal) };
    else if (d.kind === 'axis' && d.direction) out[`datum:${d.id}`] = { kind: 'cylinder', point: snap(d.origin), axis: snapUnit(d.direction), radius: d.radius ?? 0, outer: false };
  }
  return out;
}


