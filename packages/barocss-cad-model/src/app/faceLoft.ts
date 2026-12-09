import { CadNumericPolicy, type LoftSectionFrame } from '@barocss/cad';
import type { BodyRef, LoopSegment, ModelNode, SketchNode, StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { cross, dot, len, sub, unit, type Vec3 } from '../engine/vec3';
import { loopOf } from '../sketch/loops';
import { isDefaultPlane, offsetPlane, planeOfDisplayFace, toLocal, toWorld, yAxisOf, type SketchPlane } from '../sketch/plane';
import { resolveSketchDims } from '../sketch/reopen';
import type { Ctx } from './commands';
import { faceProfile } from './faceProfile';
import { planeOf } from './profiles';
import { resolveSketchPlaneRef } from './resolveSketchPlaneRef';
import type { XY } from '../doc/drawingTypes';

type Params = Readonly<Record<string, number>>;

export interface FaceLoftSectionZ {
  readonly node: SketchNode;
  readonly z: number;
  readonly sourceNode?: number;
  readonly label: string;
}

export interface FaceLoftSectionFramed {
  readonly node: SketchNode;
  readonly frame: LoftSectionFrame;
  readonly sourceNode?: number;
  readonly label: string;
}

export type ResolvedSelectionLoft =
  | { readonly mode: 'z'; readonly sections: FaceLoftSectionZ[]; readonly from: number[] }
  | { readonly mode: 'framed'; readonly sections: FaceLoftSectionFramed[]; readonly from: number[] }
  | { readonly error: string };

type NumericLoopSegment = { kind: 'line'; start: XY } | { kind: 'arc'; start: XY; center: XY; direction: 'ccw' | 'cw' };

interface ExtractedSection {
  readonly segments: NumericLoopSegment[];
  readonly plane: SketchPlane;
  readonly sourceNode?: number;
  readonly label: string;
}

const snap0 = (x: number): number => (Math.abs(x) < 1e-12 ? 0 : x);
const cleanXY = ([x, y]: readonly [number, number]): XY => [snap0(x), snap0(y)];
const cleanVec3 = ([x, y, z]: readonly [number, number, number]): Vec3 => [snap0(x), snap0(y), snap0(z)];

function sampleArcPoint(start: XY, center: XY, end: XY, direction: 'ccw' | 'cw', frac: number): XY {
  const r = Math.hypot(start[0] - center[0], start[1] - center[1]);
  const a0 = Math.atan2(start[1] - center[1], start[0] - center[0]);
  if (Math.hypot(end[0] - start[0], end[1] - start[1]) < 1e-9) {
    const a = a0 + (direction === 'cw' ? -2 : 2) * Math.PI * frac;
    return [center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)];
  }
  const a1 = Math.atan2(end[1] - center[1], end[0] - center[0]);
  let da = a1 - a0;
  if (direction === 'cw') {
    if (da >= 0) da -= 2 * Math.PI;
  } else {
    if (da <= 0) da += 2 * Math.PI;
  }
  const a = a0 + da * frac;
  return [center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)];
}

function loopSignedArea(segments: readonly NumericLoopSegment[]): number {
  const pts: XY[] = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    pts.push(s.start);
    if (s.kind === 'arc') {
      const end = segments[(i + 1) % segments.length].start;
      pts.push(sampleArcPoint(s.start, s.center, end, s.direction, 0.25));
      pts.push(sampleArcPoint(s.start, s.center, end, s.direction, 0.5));
      pts.push(sampleArcPoint(s.start, s.center, end, s.direction, 0.75));
    }
  }
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area2 += x1 * y2 - x2 * y1;
  }
  return area2 * 0.5;
}

function reverseLoop(segments: readonly NumericLoopSegment[]): NumericLoopSegment[] {
  const n = segments.length;
  const out: NumericLoopSegment[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const s = segments[i];
    const end = segments[(i + 1) % n].start;
    if (s.kind === 'arc') {
      out.push({
        kind: 'arc',
        start: [end[0], end[1]],
        center: [s.center[0], s.center[1]],
        direction: s.direction === 'ccw' ? 'cw' : 'ccw',
      });
    } else {
      out.push({ kind: 'line', start: [end[0], end[1]] });
    }
  }
  return out;
}

function normalizeSegments(node: SketchNode): NumericLoopSegment[] {
  return loopOf(node).map(s => {
    const start: XY = [Number(s.start[0]), Number(s.start[1])];
    if (s.kind === 'arc') {
      const center: XY = [Number(s.center[0]), Number(s.center[1])];
      return { kind: 'arc', start, center, direction: s.direction };
    }
    return { kind: 'line', start };
  });
}

function sameHandedness(fromPlane: SketchPlane, toPlane: SketchPlane): boolean {
  const fy = yAxisOf(fromPlane);
  const ty = yAxisOf(toPlane);
  const fromDet = dot(cross(fromPlane.xAxis, fy), toPlane.normal);
  const toDet = dot(cross(toPlane.xAxis, ty), toPlane.normal);
  return fromDet * toDet >= 0;
}

function projectLoopToPlane(segments: readonly NumericLoopSegment[], fromPlane: SketchPlane, toPlane: SketchPlane): NumericLoopSegment[] {
  const flipDir = !sameHandedness(fromPlane, toPlane);
  const projected: NumericLoopSegment[] = segments.map(s => {
    const start = cleanXY(toLocal(toPlane, toWorld(fromPlane, s.start)));
    if (s.kind === 'arc') {
      const center = cleanXY(toLocal(toPlane, toWorld(fromPlane, s.center)));
      const direction = flipDir ? (s.direction === 'ccw' ? 'cw' : 'ccw') : s.direction;
      return { kind: 'arc', start, center, direction };
    }
    return { kind: 'line', start };
  });
  return loopSignedArea(projected) < -1e-9 ? reverseLoop(projected) : projected;
}

function alignAffineResidual(segments0: readonly NumericLoopSegment[], segments1: NumericLoopSegment[]): NumericLoopSegment[] {
  const n = segments0.length;
  if (n < 4 || segments1.length !== n) return segments1;
  if (segments0.some(s => s.kind !== 'line') || segments1.some(s => s.kind !== 'line')) return segments1;
  const lo = segments0.map(s => s.start);
  const hi = segments1.map(s => [s.start[0], s.start[1]] as XY);
  const det = (lo[1][0] - lo[0][0]) * (lo[2][1] - lo[0][1]) - (lo[1][1] - lo[0][1]) * (lo[2][0] - lo[0][0]);
  if (Math.abs(det) <= 1e-12) return segments1;
  for (let i = 3; i < n; i++) {
    const q = lo[i];
    const u = ((q[0] - lo[0][0]) * (lo[2][1] - lo[0][1]) - (q[1] - lo[0][1]) * (lo[2][0] - lo[0][0])) / det;
    const v = ((lo[1][0] - lo[0][0]) * (q[1] - lo[0][1]) - (lo[1][1] - lo[0][1]) * (q[0] - lo[0][0])) / det;
    const ex = hi[0][0] + u * (hi[1][0] - hi[0][0]) + v * (hi[2][0] - hi[0][0]);
    const ey = hi[0][1] + u * (hi[1][1] - hi[0][1]) + v * (hi[2][1] - hi[0][1]);
    if (Math.abs(ex - hi[i][0]) <= 1e-4 && Math.abs(ey - hi[i][1]) <= 1e-4) {
      hi[i] = [ex, ey];
    } else {
      return segments1;
    }
  }
  return hi.map(start => ({ kind: 'line', start }));
}

function loopCentroid2D(segments: readonly NumericLoopSegment[]): XY {
  let sx = 0, sy = 0;
  for (const s of segments) {
    sx += s.start[0];
    sy += s.start[1];
  }
  const n = Math.max(1, segments.length);
  return [sx / n, sy / n];
}

function rotateStraightSegments(segments: readonly NumericLoopSegment[], shift: number): NumericLoopSegment[] {
  const n = segments.length;
  if (!n || shift % n === 0) return [...segments];
  const s = ((shift % n) + n) % n;
  return [...segments.slice(s), ...segments.slice(0, s)];
}

function alignConvexPolygonLoop(segments0: readonly NumericLoopSegment[], plane0: SketchPlane, segments1: NumericLoopSegment[], plane1: SketchPlane): NumericLoopSegment[] {
  if (segments0.length !== segments1.length || segments0.length < 3) return segments1;
  if (segments0.some(s => s.kind !== 'line') || segments1.some(s => s.kind !== 'line')) return segments1;
  const w0 = segments0.map(s => toWorld(plane0, s.start));
  const w1 = segments1.map(s => toWorld(plane1, s.start));
  const n = w0.length;
  let bestShift = 0;
  let bestScore = Infinity;
  for (let shift = 0; shift < n; shift++) {
    let score = 0;
    for (let i = 0; i < n; i++) {
      const d = sub(w1[(i + shift) % n], w0[i]);
      score += dot(d, d);
    }
    if (score < bestScore) {
      bestScore = score;
      bestShift = shift;
    }
  }
  return rotateStraightSegments(segments1, bestShift);
}

/** Extract a closed planar SketchNode boundary from one picked flat DisplayFace. */
export function extractFlatFaceSection(body: BodyResult, faceIndex: number, labelPrefix?: string): ExtractedSection | { error: string } {
  const face = body.mesh.faces[faceIndex];
  if (!face) return { error: 'Picked face is no longer available on the current body.' };
  const label = labelPrefix ?? (face.name ? `Face ${face.name}` : `Face ${faceIndex + 1}`);
  if (face.kind !== 'plane') {
    return { error: `${label} is curved: direct Loft requires flat planar faces.` };
  }
  const fp = faceProfile(body.mesh, faceIndex);
  if (!fp) return { error: `${label} does not have a valid closed outer boundary.` };
  if (fp.holes?.length || fp.regions?.length) {
    return { error: `${label} has holes or multiple regions: a loft section must be one closed outer loop.` };
  }
  const plane = fp.plane ?? planeOfDisplayFace(face);
  if (!plane) return { error: `${label} does not define a valid plane.` };
  return {
    segments: normalizeSegments(fp),
    plane,
    ...(body.ref?.node !== undefined ? { sourceNode: body.ref.node } : {}),
    label,
  };
}

function uniqueSourceNodes(entries: readonly ExtractedSection[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const e of entries) {
    if (e.sourceNode === undefined || !Number.isInteger(e.sourceNode) || e.sourceNode < 0 || seen.has(e.sourceNode)) continue;
    seen.add(e.sourceNode);
    out.push(e.sourceNode);
  }
  return out;
}

/**
 * Resolve mixed/face loft sections from picked solid flat faces and optional finished sketches.
 * Returns null if no faces are picked (caller should run sketch-only loft helpers unchanged).
 */
export function resolveSelectionLoftSections(
  ctx: Pick<Ctx, 'bodies' | 'selection'>,
  nodes: readonly ModelNode[],
  params: Params = {},
): ResolvedSelectionLoft | null {
  const facePicks = ctx.selection.faces ?? [];
  const sketchPicks = ctx.selection.sketches ?? [];
  if (!facePicks.length) return null;

  if (facePicks.length + sketchPicks.length < 2) {
    return { error: 'Pick two or more flat solid faces or finished sketches (Shift-click to add sections).' };
  }

  const seenFaces = new Set<string>();
  const entries: ExtractedSection[] = [];
  for (const pick of facePicks) {
    const key = `${pick.body}:${pick.face}`;
    if (seenFaces.has(key)) return { error: 'Pick distinct flat faces for Loft.' };
    seenFaces.add(key);
    const body = ctx.bodies[pick.body];
    if (!body) return { error: `Picked body ${pick.body + 1} is not available.` };
    const sec = extractFlatFaceSection(body, pick.face);
    if ('error' in sec) return sec;
    entries.push(sec);
  }

  for (const sketchIndex of sketchPicks) {
    const raw = nodes[sketchIndex];
    if (raw?.kind !== 'sketch') return { error: `Selection ${sketchIndex + 1} is not a finished sketch.` };
    let resolved: SketchNode;
    try {
      resolved = resolveSketchDims(raw, params);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
    if (resolved.holes?.length || resolved.regions?.length) {
      return { error: `Sketch ${sketchIndex + 1} has holes or multiple regions: a loft section is one closed shape.` };
    }
    const resolvedWithPlane = resolveSketchPlaneRef({ format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: { ...params }, nodes: [...nodes], outputs: {} }, resolved);
    entries.push({
      segments: normalizeSegments(resolvedWithPlane),
      plane: planeOf(resolvedWithPlane),
      sourceNode: sketchIndex,
      label: `Sketch ${sketchIndex + 1}`,
    });
  }

  const firstPlane = entries[0].plane;
  const allParallel = entries.every(e => Math.abs(dot(e.plane.normal, firstPlane.normal)) >= 1 - 1e-6);

  if (allParallel) {
    const projected = entries.map(e => ({
      ...e,
      z: dot(sub(e.plane.origin, firstPlane.origin), firstPlane.normal),
      projectedSegments: projectLoopToPlane(e.segments, e.plane, firstPlane),
    }));
    projected.sort((a, b) => a.z - b.z);

    for (let k = 1; k < projected.length; k++) {
      if (projected[k].z - projected[k - 1].z <= CadNumericPolicy.linearTolerance) {
        return { error: 'Selected sections lie on the same plane: pick faces or sketches separated along their normal.' };
      }
    }

    const minZ = projected[0].z;
    const basePlane: SketchPlane = Math.abs(minZ) > 1e-12 ? offsetPlane(firstPlane, minZ) : firstPlane;
    const sections: FaceLoftSectionZ[] = projected.map(item => {
      const z = snap0(item.z - minZ);
      const node: SketchNode = {
        kind: 'sketch',
        profile: 'loop',
        segments: item.projectedSegments,
        ...(isDefaultPlane(basePlane) ? {} : { plane: basePlane }),
      };
      return {
        node,
        z,
        ...(item.sourceNode !== undefined ? { sourceNode: item.sourceNode } : {}),
        label: item.label,
      };
    });
    return { mode: 'z', sections, from: uniqueSourceNodes(entries) };
  }

  if (entries.length !== 2) {
    return { error: 'Non-parallel flat face Loft currently supports 2 sections; pick parallel sections for 3 or more.' };
  }

  // Non-parallel framed loft (two convex flat polygons with consistent forward normals).
  const [e0, e1] = entries;
  const c0 = toWorld(e0.plane, loopCentroid2D(e0.segments));
  const c1 = toWorld(e1.plane, loopCentroid2D(e1.segments));
  const span = sub(c1, c0);
  if (len(span) <= CadNumericPolicy.linearTolerance) {
    return { error: 'Picked flat faces coincide; pick separated faces.' };
  }

  const orientEntry = (entry: ExtractedSection): { node: SketchNode; frame: LoftSectionFrame; plane: SketchPlane; segments: NumericLoopSegment[] } => {
    const center3d = toWorld(entry.plane, loopCentroid2D(entry.segments));
    const flip = dot(entry.plane.normal, span) < 0;
    const normal = flip
      ? cleanVec3([-entry.plane.normal[0], -entry.plane.normal[1], -entry.plane.normal[2]])
      : cleanVec3(entry.plane.normal);
    const xAxis = cleanVec3(unit(entry.plane.xAxis));
    const plane: SketchPlane = { origin: center3d, normal, xAxis };
    const segments = projectLoopToPlane(entry.segments, entry.plane, plane);
    const yAxis = yAxisOf(plane);
    const frame: LoftSectionFrame = { origin: [...plane.origin] as Vec3, xAxis: [...plane.xAxis] as Vec3, yAxis };
    const node: SketchNode = {
      kind: 'sketch',
      profile: 'loop',
      segments,
      ...(isDefaultPlane(plane) ? {} : { plane }),
    };
    return { node, frame, plane, segments };
  };

  const f0 = orientEntry(e0);
  const f1Raw = orientEntry(e1);
  const alignedSegs1 = alignAffineResidual(f0.segments, alignConvexPolygonLoop(f0.segments, f0.plane, f1Raw.segments, f1Raw.plane));
  const f1Node: SketchNode = {
    kind: 'sketch',
    profile: 'loop',
    segments: alignedSegs1,
    ...(isDefaultPlane(f1Raw.plane) ? {} : { plane: f1Raw.plane }),
  };

  const sections: FaceLoftSectionFramed[] = [
    { node: f0.node, frame: f0.frame, ...(e0.sourceNode !== undefined ? { sourceNode: e0.sourceNode } : {}), label: e0.label },
    { node: f1Node, frame: f1Raw.frame, ...(e1.sourceNode !== undefined ? { sourceNode: e1.sourceNode } : {}), label: e1.label },
  ];
  return { mode: 'framed', sections, from: uniqueSourceNodes(entries) };
}

/** Resolve one planar face selected by BodyRef + persistent face name from an already-evaluated body. */
export function resolveBodyFaceRef(bodies: readonly BodyResult[], bodyRef: BodyRef, faceName: string): BodyResult | undefined {
  return bodies.find(b => b.ref?.node === bodyRef.node && b.ref?.side === bodyRef.side);
}
