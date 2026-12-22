import { resolveDrivenSketch } from '../sketch/driven';
// Finished sketches as profiles the feature commands take (Extrude, Revolve, Pipe, Loft): which sketches no
// feature uses yet, the picked ones, where they lie (outlines in world space, to draw and pick), and the
// sketches of a loft brought onto its first section's plane (the kernel lofts sections of one plane).
import { curveDomain, evaluateCurve, evaluateNurbs2, type Curve, type LoftSectionFrame } from '@barocss/cad';
import type { Vec3 } from '../engine/mesh';
import { dimParameterNames, isDimObject, NODE_EXTRA_FIELDS, type LoopSegment, type ModelNode, type NodeExtras, type DrivenSketchNode, type SketchNode } from '../doc/types';
import { parentsOf } from '../doc/graph';
import { toLocal, toWorld, xyPlane, yAxisOf, type SketchPlane } from '../sketch/plane';
import { loopOf } from '../sketch/loops';
import { sketchTextsToShapes, textShapePreviewOutlines } from '../sketch/explodeText';
import { resolveSketchDims } from '../sketch/reopen';
import { bandProfile } from '../sketch/band';
import { isRefusal, refusal } from '../engine/refusal';
import { dot, sub } from '../engine/vec3';
import type { XY } from '../doc/drawingTypes';

const num = (v: unknown) => Number(v);
type Params = Readonly<Record<string, number>>;
// A stored sketch with its `{ parameter }` sizes as numbers now; refuses a missing or non-finite parameter (as reopen does).
// With the sketch's index, a refusal names that sketch ("Sketch 2 uses parameter W, …").
const valued = (n: SketchNode | DrivenSketchNode, params: Params, index?: number): SketchNode => {
  // (B1: a band sketch is the loop its sources make now; a band that cannot be made is refused, never kept as it was.)
  if (n.kind === 'driven-sketch') return resolveDrivenSketch(n, params);
  if (n.profile === 'band') return bandProfile(n, params, index);
  try { return resolveSketchDims(n, params); } catch (e) {
    if (index === undefined || !isRefusal(e, 'PARAMETER_UNKNOWN')) throw e;
    throw refusal('PARAMETER_UNKNOWN', e.message.replace(/^\[\w+\] the sketch/, `Sketch ${index + 1}`));
  }
};

// Adds the name of every parameter referenced inside v to names.
function collectParameters(v: unknown, names: Set<string>): void {
  if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return;
  if (Array.isArray(v)) { for (const x of v) collectParameters(x, names); return; }
  if (isDimObject(v)) { for (const name of dimParameterNames(v)) names.add(name); return; }
  for (const x of Object.values(v)) collectParameters(x, names);
}

/** The parameters picked sketches are bound to, once each by name, with their values now (a bound size that cannot be read is left out). */
export function boundParameters(nodes: readonly ModelNode[], picked: readonly number[], params: Params = {}): [string, number][] {
  const names = new Set<string>();
  for (const i of picked) if (nodes[i]?.kind === 'sketch' || nodes[i]?.kind === 'driven-sketch') collectParameters(nodes[i], names);
  return [...names].sort().flatMap(name => Object.hasOwn(params, name) && Number.isFinite(params[name]) ? [[name, params[name]] as [string, number]] : []);
}

/** Sketch nodes no later node uses: the profiles waiting for a feature. */
export function isRegionSubsetFeature(node: ModelNode | undefined): boolean {
  return !!node && (
    node.kind === 'region-extrude'
    || ((node.kind === 'extrude' || node.kind === 'revolve') && Array.isArray(node.regions) && node.regions.length > 0)
  );
}

export function unusedSketches(nodes: readonly ModelNode[], includeRegionSources = false): number[] {
  const used = new Set(nodes.flatMap(node => includeRegionSources && isRegionSubsetFeature(node) ? [] : parentsOf(node)));
  return nodes.flatMap((n, i) => (n.kind === 'sketch' || n.kind === 'driven-sketch' || n.kind === 'fit-mesh-section') && !used.has(i) ? [i] : []);
}
/** The sketches a profile command works on: the picked ones, else the newest unused one. */
export function pickedSketches(nodes: readonly ModelNode[], picked: readonly number[] | undefined): number[] {
  const free = unusedSketches(nodes);
  if (picked?.length) return picked.filter(i => nodes[i]?.kind === 'sketch' || nodes[i]?.kind === 'driven-sketch' || nodes[i]?.kind === 'fit-mesh-section');
  return free.length ? [free[free.length - 1]] : [];
}

export const planeOf = (n: SketchNode | DrivenSketchNode): SketchPlane => n.plane ? { origin: [...n.plane.origin] as Vec3, normal: [...n.plane.normal] as Vec3, xAxis: [...n.plane.xAxis] as Vec3 } : xyPlane();

function sampleSegmentInterior(s: LoopSegment, a: XY, b: XY, out: XY[]): void {
  if (s.kind === 'nurbs') {
    const n = Math.max(12, Math.min(48, s.controlPoints.length * 4));
    const u0 = s.knots[0], u1 = s.knots[s.knots.length - 1];
    const curve2 = {
      degree: s.degree,
      knots: s.knots,
      controlPoints: s.controlPoints.map(p => [num(p[0]), num(p[1])] as [number, number]),
      weights: s.weights,
    };
    for (let k = 1; k < n; k++) {
      const pt = evaluateNurbs2(curve2, u0 + ((u1 - u0) * k) / n);
      out.push([pt[0], pt[1]]);
    }
    return;
  }
  if (s.kind !== 'arc') return;
  const c: XY = [num(s.center[0]), num(s.center[1])], r = Math.hypot(a[0] - c[0], a[1] - c[1]), a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let sweep = Math.atan2(b[1] - c[1], b[0] - c[0]) - a0;
  if (s.direction === 'ccw') { while (sweep <= 1e-12) sweep += 2 * Math.PI; } else { while (sweep >= -1e-12) sweep -= 2 * Math.PI; }
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 30)));
  for (let k = 1; k < n; k++) out.push([c[0] + r * Math.cos(a0 + sweep * k / n), c[1] + r * Math.sin(a0 + sweep * k / n)]);
}

function segmentExplicitEnd(s: LoopSegment | undefined): XY | null {
  if (!s) return null;
  if (s.kind === 'nurbs') {
    const lastPt = s.controlPoints[s.controlPoints.length - 1];
    return lastPt ? [num(lastPt[0]), num(lastPt[1])] : null;
  }
  return s.end ? [num(s.end[0]), num(s.end[1])] : null;
}

/** A loop of line and arc segments as points in the plane (arcs sampled about every 6°). */
export function sampleLoop(loop: readonly LoopSegment[]): XY[] {
  const out: XY[] = [];
  loop.forEach((s, i) => {
    const a: XY = [num(s.start[0]), num(s.start[1])], next = loop[(i + 1) % loop.length], b: XY = [num(next.start[0]), num(next.start[1])];
    out.push(a);
    sampleSegmentInterior(s, a, b, out);
  });
  return out;
}
function sampleOpenSegments(segments: readonly LoopSegment[], endPt: XY): XY[] {
  const out: XY[] = [];
  segments.forEach((s, i) => {
    const a: XY = [num(s.start[0]), num(s.start[1])];
    const next = segments[i + 1];
    const b: XY = next ? [num(next.start[0]), num(next.start[1])] : segmentExplicitEnd(s) ?? endPt;
    out.push(a);
    sampleSegmentInterior(s, a, b, out);
  });
  if (segments.length) {
    out.push(segmentExplicitEnd(segments[segments.length - 1]) ?? endPt);
  }
  return out;
}

function sampleWorldCurves(n: Extract<SketchNode, { profile: 'curve' }>): Vec3[][] {
  return n.curves.map((cur, idx) => {
    const c: Curve = {
      kind: 'curve',
      id: `sk_c${idx}`,
      degree: cur.degree,
      knots: cur.knots,
      controlPoints: cur.controlPoints.map(([x, y, z]) => [num(x), num(y), num(z)] as Vec3),
      weights: cur.weights,
    };
    const [t0, t1] = curveDomain(c);
    return Array.from({ length: 25 }, (_, k) => evaluateCurve(c, t0 + ((t1 - t0) * k) / 24) as Vec3);
  });
}

/** Every loop of a sketch (main, regions, holes) as world polylines (parameter-bound sizes at the document's values; refuses a missing parameter). */
export function profileRings(stored: SketchNode | DrivenSketchNode, params: Params = {}): Vec3[][] {
  const n = valued(stored, params), plane = planeOf(n);
  if (n.profile === 'curve') return sampleWorldCurves(n);
  if (n.profile === 'text') {
    const rings: Vec3[][] = [];
    for (const shape of sketchTextsToShapes(n.texts, params)) {
      const preview = textShapePreviewOutlines(shape);
      if (!preview) continue;
      for (const loop of [...preview.outer, ...preview.holes]) {
        if (loop.length >= 2) rings.push(loop.map(p => toWorld(plane, p)));
      }
    }
    return rings;
  }
  if (n.profile === 'polygon' && n.closed === false) {
    return [n.points.map(p => toWorld(plane, [num(p[0]), num(p[1])]))];
  }
  if (n.profile === 'loop' && n.closed === false) {
    const endPt: XY = n.end ? [num(n.end[0]), num(n.end[1])]
      : segmentExplicitEnd(n.segments[n.segments.length - 1])
      ?? [num(n.segments[0]?.start[0] ?? 0), num(n.segments[0]?.start[1] ?? 0)];
    return [sampleOpenSegments(n.segments, endPt).map(p => toWorld(plane, p))];
  }
  return [loopOf(n, params), ...(n.regions ?? []), ...(n.holes ?? [])].map(loop => sampleLoop(loop).map(p => toWorld(plane, p)));
}
/** The middle of a sketch's main loop (plane coordinates; parameter-bound sizes at the document's values; refuses a missing parameter). */
export function profileMiddle(stored: SketchNode | DrivenSketchNode, params: Params = {}): XY {
  const n = valued(stored, params);
  let pts: XY[];
  if (n.profile === 'curve') {
    const plane = planeOf(n);
    pts = sampleWorldCurves(n).flat().map(p => toLocal(plane, p));
  } else if (n.profile === 'text') {
    pts = [];
    for (const shape of sketchTextsToShapes(n.texts, params)) {
      const preview = textShapePreviewOutlines(shape);
      if (preview) {
        pts.push([
          (preview.bounds.min[0] + preview.bounds.max[0]) / 2,
          (preview.bounds.min[1] + preview.bounds.max[1]) / 2,
        ]);
      } else {
        pts.push([shape.at[0], shape.at[1]]);
      }
    }
  } else if (n.profile === 'polygon' && n.closed === false) {
    pts = n.points.map(p => [num(p[0]), num(p[1])] as XY);
  } else if (n.profile === 'loop' && n.closed === false) {
    const endPt: XY = n.end ? [num(n.end[0]), num(n.end[1])] : [num(n.segments[0]?.start[0] ?? 0), num(n.segments[0]?.start[1] ?? 0)];
    pts = sampleOpenSegments(n.segments, endPt);
  } else {
    pts = sampleLoop(loopOf(n, params));
  }
  return [pts.reduce((s, p) => s + p[0], 0) / (pts.length || 1), pts.reduce((s, p) => s + p[1], 0) / (pts.length || 1)];
}

/** Copy the current outline onto the saved Loft frame without moving its world geometry. */
export function copyLoftSection(node: SketchNode | DrivenSketchNode, source: number, base: SketchPlane, params: Params, exact = false): { segments: LoopSegment[]; z: number } | { error: string } {
  const projected = projectLoftSection(valued(node, params, source), source, base, exact, false, params);
  if ('error' in projected) return projected;
  return { segments: projected.segments, z: projected.z };
}

function projectLoftSection(sketch: SketchNode, source: number, base: SketchPlane, exact = false, allowHoles = false, params: Params = {}): { segments: LoopSegment[]; holes?: LoopSegment[][]; z: number } | { error: string } {
  if (sketch.profile === 'text') return { error: `Sketch ${source + 1} contains unexploded text: run Explode text first.` };
  const p = planeOf(sketch);
  if (sketch.regions?.length || (!allowHoles && sketch.holes?.length)) return { error: `Sketch ${source + 1} has holes or several shapes: a loft section is one closed shape.` };
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (dot(p.normal, base.normal) < 1 - 1e-9) return { error: `Sketch ${source + 1} is not on a plane parallel to the first section's (facing the same way).` };
  const z = dot([p.origin[0] - base.origin[0], p.origin[1] - base.origin[1], p.origin[2] - base.origin[2]], base.normal);
  const snap = (value: number) => exact ? value : Math.round(value * 1e9) / 1e9;
  const carry = (q: readonly unknown[]): [number, number] => {
    const l = toLocal(base, toWorld(p, [num(q[0]), num(q[1])]));
    return [snap(l[0]), snap(l[1])];
  };
  const carrySegment = (s: LoopSegment): LoopSegment => s.kind === 'arc'
    ? { kind: 'arc', start: carry(s.start), center: carry(s.center), direction: s.direction }
    : s.kind === 'nurbs'
      ? { kind: 'nurbs', start: carry(s.start), degree: s.degree, knots: [...s.knots], controlPoints: s.controlPoints.map(carry), weights: [...(s.weights ?? s.controlPoints.map(() => 1))] }
      : { kind: 'line', start: carry(s.start) };
  const segments: LoopSegment[] = loopOf(sketch, params).map(carrySegment);
  const holes: LoopSegment[][] | undefined = sketch.holes?.length ? sketch.holes.map(hole => hole.map(carrySegment)) : undefined;
  return { segments, ...(holes ? { holes } : {}), z: snap(z) };
}

/** Two-guide seams share the actual sketch vertices in world mm. Keep their exact coordinates. */
export function twoGuideLoftSections(nodes: readonly ModelNode[], picked: readonly number[], params: Params):
  { sections: ({ node: SketchNode; source: number } & ({ z: number } | { frame: LoftSectionFrame }))[] } | { error: string } {
  if ((picked.length !== 2 && picked.length !== 3) || new Set(picked).size !== picked.length)
    return { error: 'Pick two or three different closed sketches for a two-guide loft.' };
  const sketches = picked.map(source => nodes[source]);
  if (!sketches.every(sketch => sketch?.kind === 'sketch' || sketch?.kind === 'driven-sketch')) return { error: 'Pick finished sketches.' };
  const planes = sketches.map(planeOf);
  const plane = xyPlane(), sections: { node: SketchNode; z: number; source: number }[] = [];
  if (!planes.every(p => p.normal.every((normal, axis) => normal === plane.normal[axis]))) {
    const first = planes[0];
    if (!planes.every(section => first.normal.every((normal, axis) => normal === section.normal[axis] && first.xAxis[axis] === section.xAxis[axis])))
      return { error: 'For a two-guide loft, use sketch planes with the same normal and X axis.' };
    const ordered = picked.map((source, i) => ({ source, height: dot(sub(planes[i].origin, first.origin), first.normal) }))
      .sort((a, b) => a.height - b.height);
    if (ordered.some((section, i) => i > 0 && section.height === ordered[i - 1].height))
      return { error: 'For a two-guide loft, put each sketch on a different offset plane.' };
    return copyFramedLoftSections(nodes, ordered.map(section => section.source), params);
  }
  for (const [i, source] of picked.entries()) {
    const sketch = sketches[i];
    const section = projectLoftSection(valued(sketch, params, source), source, plane, true, false, params);
    if ('error' in section) return section;
    const { segments, z } = section;
    sections.push({ node: { kind: 'sketch', profile: 'loop', segments }, z, source });
  }
  sections.sort((a, b) => a.z - b.z);
  return { sections };
}

/**
 * Loft sections: the picked sketches ordered along the first one's normal, each as a loop sketch on the
 * first one's plane (its points carried across) with its distance along the normal. Null with a reason
 * when they do not lie on parallel planes facing one way, or two share a height. The section nodes are copies
 * with parameter-bound sizes as the numbers they have now (a snapshot: later parameter changes do not reach them);
 * a missing parameter is refused.
 */
export function loftSections(nodes: readonly ModelNode[], picked: readonly number[], params: Params = {}): { plane: SketchPlane; sections: { node: SketchNode; z: number; source: number }[] } | { error: string } {
  if (picked.length < 2) return { error: 'Pick two or more sketches (Shift-click) to loft through.' };
  const sketches = picked.map(i => ({ i, n: valued(nodes[i] as SketchNode | DrivenSketchNode, params, i) })), base = planeOf(sketches[0].n);
  const out: { node: SketchNode; z: number; source: number }[] = [];
  let expectedHoles: number | undefined;
  for (const { i, n } of sketches) {
    const section = projectLoftSection(n, i, base, false, true, params);
    if ('error' in section) return section;
    const { segments, holes, z } = section;
    const holeCount = holes?.length ?? 0;
    if (expectedHoles === undefined) expectedHoles = holeCount;
    else if (holeCount !== expectedHoles) return { error: `Sketch ${i + 1} has ${holeCount} hole(s): all loft sections must have ${expectedHoles} hole(s).` };
    out.push({ node: { kind: 'sketch', profile: 'loop', segments, ...(holes ? { holes } : {}), ...(sketches[0].n.plane ? { plane: { origin: [...base.origin] as Vec3, normal: [...base.normal] as Vec3, xAxis: [...base.xAxis] as Vec3 } } : {}) }, z, source: i });
  }
  out.sort((a, b) => a.z - b.z);
  // Measured from the lowest section's plane (the first height 0).
  if (out[0].z !== 0 && out[0].source !== picked[0]) return loftSections(nodes, [out[0].source, ...picked.filter(i => i !== out[0].source)], params);
  for (let k = 1; k < out.length; k++) if (!(out[k].z > out[k - 1].z + 1e-9)) return { error: 'Two sections lie at the same height: put each on its own offset plane.' };
  return { plane: base, sections: out };
}

/** The single Bézier guide keeps the two picked sections in authored order. */
export function framedLoftSections(nodes: readonly ModelNode[], picked: readonly number[], params: Params = {}) {
  if (picked.length !== 2) return { error: 'A guided loft needs exactly two finished sketches.' };
  return copyFramedLoftSections(nodes, picked, params);
}

/** Keep the supplied order and snapshot each sketch in its own world-mm frame. */
function copyFramedLoftSections(nodes: readonly ModelNode[], picked: readonly number[], params: Params):
  { sections: { node: SketchNode; frame: LoftSectionFrame; source: number }[] } | { error: string } {
  if (new Set(picked).size !== picked.length) return { error: 'Pick different sketches for the guided loft.' };
  const sections: { node: SketchNode; frame: LoftSectionFrame; source: number }[] = [];
  for (const source of picked) {
    const node = nodes[source];
    if (!Number.isInteger(source) || (node?.kind !== 'sketch' && node?.kind !== 'driven-sketch')) return { error: 'A picked loft section is not a finished sketch.' };
    const valuedNode = valued(node, params, source);
    // (After `valued`, as loftSections does: a band sketch is the strip or loop its sources make, and a strip has a hole.)
    if (valuedNode.regions?.length || valuedNode.holes?.length) return { error: `Sketch ${source + 1} has holes or several shapes: a loft section is one closed shape.` };
    const plane = planeOf(node);
    const copy = structuredClone(valuedNode) as SketchNode & NodeExtras;
    for (const key of NODE_EXTRA_FIELDS) delete copy[key];
    // Use the existing SketchPlane meaning, including yAxisOf's clean behavior. Do not carry or round profiles.
    sections.push({ node: copy, frame: { origin: [...plane.origin] as Vec3, xAxis: [...plane.xAxis] as Vec3, yAxis: yAxisOf(plane) }, source });
  }
  return { sections };
}
