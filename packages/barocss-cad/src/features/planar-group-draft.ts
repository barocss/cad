// Surface-turning planar wall group Draft: turns any subset of planar side walls perpendicular to
// an arbitrary unit pull direction about a body-end or interior neutral plane, mitres adjacent
// planar walls along exact shared edges, preserves holed caps and native entity identities, and
// refuses collapse, self-intersection or hole collisions with DRAFT_TOPOLOGY_CHANGE.
import { buildBrep, checkBrep, lineCurve, type Brep, type BrepEdge, type BrepFace, type BrepLoop } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { evaluateCurve } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { Point } from '../types.js';
import { buildProfileLoop, type ProfileSegment, type ProfileSegmentInput, type XY } from './extruded-profile-solid.js';
import { affineChart, coverAffineTrim, uvPoint } from './prism-wall-offset.js';

type Fail = (
  code: 'INPUT' | 'CAPABILITY' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'PARAMETER',
  detail: string,
  diagnostic?: KernelDiagnostic,
) => never;

type Chart = NonNullable<ReturnType<typeof affineChart>>;

function pullBasis(d: Point): readonly [Point, Point, Point] {
  const n = unit(d);
  // Exact bases for signed cardinal pulls avoid trigonometric roundoff.
  if (Math.abs(n[2] - 1) <= 1e-15) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (Math.abs(n[2] + 1) <= 1e-15) return [[1, 0, 0], [0, -1, 0], [0, 0, -1]];
  if (Math.abs(n[0] - 1) <= 1e-15) return [[0, 1, 0], [0, 0, 1], [1, 0, 0]];
  if (Math.abs(n[0] + 1) <= 1e-15) return [[0, 1, 0], [0, 0, -1], [-1, 0, 0]];
  if (Math.abs(n[1] - 1) <= 1e-15) return [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  if (Math.abs(n[1] + 1) <= 1e-15) return [[0, 0, 1], [-1, 0, 0], [0, -1, 0]];
  const ref: Point = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unit(cross(ref, n));
  const e2 = cross(n, e1);
  return [e1, e2, n];
}

function segmentFromEdge2D(
  edge: BrepEdge,
  sense: 'forward' | 'reversed',
  moved: ReadonlyMap<string, Point>,
  vMap: ReadonlyMap<string, Point>,
  e1: Point,
  e2: Point,
): ProfileSegmentInput | undefined {
  const p0 = moved.get(edge.vertices[0]) ?? vMap.get(edge.vertices[0])!;
  const p1 = moved.get(edge.vertices[1]) ?? vMap.get(edge.vertices[1])!;
  const startPt = sense === 'forward' ? p0 : p1;
  const start: XY = [dot(startPt, e1), dot(startPt, e2)];
  if (edge.curve.degree === 1 && edge.curve.controlPoints.length === 2) {
    return { kind: 'line', start };
  }
  if (edge.curve.degree === 2) {
    // Reconstruct exact 2D circular arc from start, midpoint and end samples.
    const a3 = evaluateCurve(edge.curve, sense === 'forward' ? 0 : 1);
    const m3 = evaluateCurve(edge.curve, 0.5);
    const b3 = evaluateCurve(edge.curve, sense === 'forward' ? 1 : 0);
    const a: XY = [dot(a3, e1), dot(a3, e2)];
    const m: XY = [dot(m3, e1), dot(m3, e2)];
    const b: XY = [dot(b3, e1), dot(b3, e2)];
    const ax = a[0], ay = a[1], mx = m[0], my = m[1], bx = b[0], by = b[1];
    const det = 2 * (ax * (my - by) + mx * (by - ay) + bx * (ay - my));
    if (Math.abs(det) <= 1e-12) return undefined;
    const a2 = ax * ax + ay * ay, m2 = mx * mx + my * my, b2 = bx * bx + by * by;
    const cx = (a2 * (my - by) + m2 * (by - ay) + b2 * (ay - my)) / det;
    const cy = (a2 * (bx - mx) + m2 * (ax - bx) + b2 * (mx - ax)) / det;
    const crossDir = (mx - ax) * (by - my) - (my - ay) * (bx - mx);
    const direction = crossDir >= 0 ? 'ccw' : 'cw';
    return { kind: 'arc', start, center: [cx, cy], direction };
  }
  return undefined;
}

function pointOnArcAngle(angle: number, arc: Extract<ProfileSegment, { kind: 'arc' }>): boolean {
  const rel = angle - arc.startAngle;
  if (arc.sweep > 0) {
    let d = rel % (2 * Math.PI); if (d < 0) d += 2 * Math.PI;
    return d <= arc.sweep + 1e-9;
  }
  let d = rel % (2 * Math.PI); if (d > 0) d -= 2 * Math.PI;
  return d >= arc.sweep - 1e-9;
}

type LineOrArcSegment = Extract<ProfileSegment, { kind: 'line' | 'arc' }>;

function pointToSegmentDist2D(p: XY, s: LineOrArcSegment): number {
  if (s.kind === 'line') {
    const dx = s.end[0] - s.start[0], dy = s.end[1] - s.start[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - s.start[0]) * dx + (p[1] - s.start[1]) * dy) / l2)) : 0;
    return Math.hypot(p[0] - (s.start[0] + t * dx), p[1] - (s.start[1] + t * dy));
  }
  const dx = p[0] - s.center[0], dy = p[1] - s.center[1], d = Math.hypot(dx, dy);
  if (d > 1e-12 && pointOnArcAngle(Math.atan2(dy, dx), s)) return Math.abs(d - s.radius);
  return Math.min(Math.hypot(p[0] - s.start[0], p[1] - s.start[1]), Math.hypot(p[0] - s.end[0], p[1] - s.end[1]));
}

function segmentToSegmentDist2D(a: LineOrArcSegment, b: LineOrArcSegment): number {
  let best = Math.min(
    pointToSegmentDist2D(a.start, b), pointToSegmentDist2D(a.end, b),
    pointToSegmentDist2D(b.start, a), pointToSegmentDist2D(b.end, a),
  );
  if (a.kind === 'line' && b.kind === 'line') {
    const ux = a.end[0] - a.start[0], uy = a.end[1] - a.start[1];
    const vx = b.end[0] - b.start[0], vy = b.end[1] - b.start[1];
    const den = ux * vy - uy * vx;
    if (Math.abs(den) > 1e-12) {
      const wx = b.start[0] - a.start[0], wy = b.start[1] - a.start[1];
      const s = (wx * vy - wy * vx) / den, t = (wx * uy - wy * ux) / den;
      if (s >= 0 && s <= 1 && t >= 0 && t <= 1) return 0;
    }
    return best;
  }
  if (a.kind === 'line' && b.kind === 'arc') return segmentToSegmentDist2D(b, a);
  if (a.kind === 'arc' && b.kind === 'line') {
    const ux = b.end[0] - b.start[0], uy = b.end[1] - b.start[1], l2 = ux * ux + uy * uy;
    const tProj = l2 > 0 ? Math.max(0, Math.min(1, ((a.center[0] - b.start[0]) * ux + (a.center[1] - b.start[1]) * uy) / l2)) : 0;
    const closest: XY = [b.start[0] + tProj * ux, b.start[1] + tProj * uy];
    best = Math.min(best, pointToSegmentDist2D(closest, a));
    const l = Math.sqrt(l2);
    if (l > 0) {
      const tx = ux / l, ty = uy / l, dx = b.start[0] - a.center[0], dy = b.start[1] - a.center[1];
      const proj = dx * tx + dy * ty, perp = dx * (-ty) + dy * tx;
      const disc = a.radius * a.radius - perp * perp;
      if (disc >= 0) {
        const root = Math.sqrt(disc);
        for (const sLen of [-proj - root, -proj + root]) {
          if (sLen >= 0 && sLen <= l) {
            const ix = b.start[0] + sLen * tx, iy = b.start[1] + sLen * ty;
            if (pointOnArcAngle(Math.atan2(iy - a.center[1], ix - a.center[0]), a)) return 0;
          }
        }
      }
    }
    return best;
  }
  const arcA = a as Extract<ProfileSegment, { kind: 'arc' }>, arcB = b as Extract<ProfileSegment, { kind: 'arc' }>;
  const dx = arcB.center[0] - arcA.center[0], dy = arcB.center[1] - arcA.center[1], d = Math.hypot(dx, dy);
  if (d <= 1e-12) {
    return Math.abs(arcA.radius - arcB.radius);
  }
  const ex = dx / d, ey = dy / d;
  for (const sgn of [1, -1]) {
    const pA: XY = [arcA.center[0] + sgn * arcA.radius * ex, arcA.center[1] + sgn * arcA.radius * ey];
    if (pointOnArcAngle(Math.atan2(pA[1] - arcA.center[1], pA[0] - arcA.center[0]), arcA)) best = Math.min(best, pointToSegmentDist2D(pA, arcB));
    const pB: XY = [arcB.center[0] + sgn * arcB.radius * ex, arcB.center[1] + sgn * arcB.radius * ey];
    if (pointOnArcAngle(Math.atan2(pB[1] - arcB.center[1], pB[0] - arcB.center[0]), arcB)) best = Math.min(best, pointToSegmentDist2D(pB, arcA));
  }
  if (d <= arcA.radius + arcB.radius + 1e-12 && d >= Math.abs(arcA.radius - arcB.radius) - 1e-12) {
    const along = (arcA.radius * arcA.radius - arcB.radius * arcB.radius + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, arcA.radius * arcA.radius - along * along));
    for (const sgn of [1, -1]) {
      const ix = arcA.center[0] + along * ex - sgn * h * ey;
      const iy = arcA.center[1] + along * ey + sgn * h * ex;
      if (pointOnArcAngle(Math.atan2(iy - arcA.center[1], ix - arcA.center[0]), arcA)
        && pointOnArcAngle(Math.atan2(iy - arcB.center[1], ix - arcB.center[0]), arcB)) return 0;
    }
  }
  return best;
}

function sampleLoop2D(loop: readonly LineOrArcSegment[]): XY[] {
  const out: XY[] = [];
  for (const s of loop) {
    if (s.kind === 'line') { out.push(s.start); continue; }
    const steps = Math.max(4, Math.ceil(Math.abs(s.sweep) / (Math.PI / 72)));
    for (let k = 0; k < steps; k++) {
      const a = s.startAngle + s.sweep * (k / steps);
      out.push(k === 0 ? s.start : [s.center[0] + s.radius * Math.cos(a), s.center[1] + s.radius * Math.sin(a)]);
    }
  }
  return out;
}

function pointInLoop2D(p: XY, loop: readonly LineOrArcSegment[]): boolean {
  const ring = sampleLoop2D(loop);
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function loopDist2D(a: readonly LineOrArcSegment[], b: readonly LineOrArcSegment[]): number {
  let best = Infinity;
  for (const sa of a) for (const sb of b) {
    best = Math.min(best, segmentToSegmentDist2D(sa, sb));
    if (best === 0) return 0;
  }
  return best;
}

/**
 * Draft any subset of planar walls perpendicular to `pullDir` on a straight prism (upright,
 * rotated, or sketched on an independently tilted plane, with or without through-holes).
 * Returns `undefined` only if the target topology is not a planar-walled prism along `pullDir`.
 */
export function draftPlanarWallGroup(
  brep: Brep,
  names: readonly string[],
  pullDir: Point,
  neutral: number | undefined,
  angleRad: number,
  id: string,
  fail: Fail,
): Brep | undefined {
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.shells.length !== 1 || !brep.shells[0].closed) {
    return undefined;
  }
  const [e1, e2, d] = pullBasis(pullDir);
  const vMap = new Map(brep.vertices.map(v => [v.id, v.point]));
  const eMap = new Map(brep.edges.map(e => [e.id, e]));
  const lMap = new Map(brep.loops.map(l => [l.id, l]));
  const cMap = new Map(brep.coedges.map(c => [c.id, c]));
  const fMap = new Map(brep.faces.map(f => [f.id, f]));

  const resolved: BrepFace[] = [];
  const seenIds = new Set<string>();
  for (const name of names) {
    const matches = brep.faces.filter(f => f.name === name || (f.name ?? '').split('#')[0] === name);
    if (!matches.length) return fail('REFERENCE', `no face ${name} on the target`);
    if (matches.length !== 1) return undefined;
    const face = matches[0];
    if (seenIds.has(face.id)) return fail('CAPABILITY', `${name} is listed more than once (duplicate face meets itself along an edge)`);
    seenIds.add(face.id);
    resolved.push(face);
  }

  const extent0 = geometryScaleMM(brep.vertices.map(v => v.point));
  const roundoff0 = 64 * Number.EPSILON * Math.max(1, extent0);
  const linTol0 = linearToleranceMM(extent0);

  // Verify every selected face is planar, hole-free and perpendicular to the pull direction.
  const wallInfo = new Map<string, { readonly face: BrepFace; readonly chart: Chart; readonly normal: Point; readonly origin: Point }>();
  const readPlanarWall = (face: BrepFace) => {
    const cached = wallInfo.get(face.id);
    if (cached) return cached;
    if (face.loops.length !== 1) return undefined;
    const chart = affineChart(face.surface, face.sense);
    if (!chart) return undefined;
    const n = chart.normal;
    if (Math.abs(dot(n, d)) > 1e-9) return undefined;
    // Project out any floating-point normal component along d so n is strictly perpendicular to d.
    const nPerp = unit(sub(n, scale(d, dot(n, d))));
    const info = { face, chart, normal: nPerp, origin: chart.origin };
    wallInfo.set(face.id, info);
    return info;
  };

  for (const [idx, face] of resolved.entries()) {
    const g = faceGeometry(face);
    if (g.kind !== 'plane' || Math.abs(dot(g.n, d)) > 1e-9 || face.loops.length > 1) {
      return fail('CAPABILITY', `${names[idx]}: a draft takes side faces square to the pull without holes`);
    }
    if (!readPlanarWall(face)) return undefined;
  }

  const selectedSet = new Set(resolved.map(f => f.id));

  // Build edge -> incident faces lookup.
  const edgeUses = new Map<string, { face: BrepFace; loop: BrepLoop; coedgeId: string }[]>();
  for (const coedge of brep.coedges) {
    const loop = lMap.get(coedge.loop);
    const face = loop && fMap.get(loop.face);
    if (!loop || !face) return undefined;
    const list = edgeUses.get(coedge.edge) ?? [];
    list.push({ face, loop, coedgeId: coedge.id });
    edgeUses.set(coedge.edge, list);
  }

  // Determine the two cap stations z0 < z1 along pull d from the selected walls.
  const selectedStations: number[] = [];
  const railEdges = new Set<string>();
  const affectedWallFaces = new Set<string>(selectedSet);
  for (const face of resolved) {
    const loop = lMap.get(face.loops[0])!;
    if (loop.coedges.length !== 4) return undefined;
    const loopVerts: Point[] = [];
    for (const cid of loop.coedges) {
      const c = cMap.get(cid)!, e = eMap.get(c.edge)!;
      if (e.curve.degree !== 1 || e.curve.controlPoints.length !== 2) return undefined;
      const p0 = vMap.get(e.vertices[0])!, p1 = vMap.get(e.vertices[1])!;
      loopVerts.push(p0, p1);
    }
    const zs = loopVerts.map(p => dot(p, d));
    selectedStations.push(...zs);
  }
  const z0 = Math.min(...selectedStations), z1 = Math.max(...selectedStations);
  if (!(z1 - z0 > linTol0)) return undefined;

  const isCapStation = (z: number): 0 | 1 | -1 =>
    Math.abs(z - z0) <= roundoff0 ? 0 : Math.abs(z - z1) <= roundoff0 ? 1 : -1;

  // Verify every vertex of every selected wall sits on z0 or z1, and classify every vertical rail edge.
  for (const face of resolved) {
    const loop = lMap.get(face.loops[0])!;
    let railsOnFace = 0;
    for (const cid of loop.coedges) {
      const c = cMap.get(cid)!, e = eMap.get(c.edge)!;
      const a = vMap.get(e.vertices[0])!, b = vMap.get(e.vertices[1])!;
      const sa = isCapStation(dot(a, d)), sb = isCapStation(dot(b, d));
      if (sa < 0 || sb < 0) return undefined;
      if (sa !== sb) {
        // Vertical rail edge: must be parallel to d!
        const delta = sub(b, a);
        const perp = sub(delta, scale(d, dot(delta, d)));
        if (len(perp) > roundoff0) return undefined;
        railEdges.add(e.id);
        railsOnFace++;
      }
    }
    if (railsOnFace !== 2) return undefined;
  }

  // Neutral plane validation: neutral must lie in [z0, z1) along the pull direction.
  const zN = neutral ?? z0;
  if (zN < z0 - roundoff0 || zN >= z1 - linTol0) {
    return fail('SELECTION', `Draft neutral plane (${+zN.toPrecision(9)}) must lie at or above the start cap (${+z0.toPrecision(9)}) and below the end cap (${+z1.toPrecision(9)}) along the pull.`);
  }

  // Verify every face sharing a vertical rail edge with a selected wall is also a planar wall perpendicular to d.
  const railPairs: { edge: BrepEdge; vBot: string; vTop: string; faceA: BrepFace; faceB: BrepFace }[] = [];
  for (const eid of railEdges) {
    const edge = eMap.get(eid)!;
    const uses = edgeUses.get(eid) ?? [];
    if (uses.length !== 2 || uses[0].face.id === uses[1].face.id) return undefined;
    const faceA = uses[0].face, faceB = uses[1].face;
    if (!readPlanarWall(faceA) || !readPlanarWall(faceB)) return undefined;
    // Also verify the untouched neighbor wall has 4 straight edges between z0 and z1.
    for (const neighbor of [faceA, faceB]) {
      if (selectedSet.has(neighbor.id)) continue;
      const nLoop = lMap.get(neighbor.loops[0])!;
      if (nLoop.coedges.length !== 4) return undefined;
      for (const cid of nLoop.coedges) {
        const ne = eMap.get(cMap.get(cid)!.edge)!;
        if (ne.curve.degree !== 1 || ne.curve.controlPoints.length !== 2) return undefined;
        if (isCapStation(dot(vMap.get(ne.vertices[0])!, d)) < 0 || isCapStation(dot(vMap.get(ne.vertices[1])!, d)) < 0) return undefined;
      }
      affectedWallFaces.add(neighbor.id);
    }
    const [va, vb] = edge.vertices;
    const [vBot, vTop] = isCapStation(dot(vMap.get(va)!, d)) === 0 ? [va, vb] : [vb, va];
    railPairs.push({ edge, vBot, vTop, faceA, faceB });
  }

  const slope = Math.tan(angleRad);
  const shiftAt = (z: number) => -(z - zN) * slope;

  if (Math.abs(slope) * (z1 - z0) <= linTol0) {
    return fail('GEOMETRY', 'The draft angle is too small to move the selected walls.');
  }

  // Solve the exact mitred 3D corner positions at z0 and z1 for every rail edge.
  const moved = new Map<string, Point>();
  for (const { vBot, vTop, faceA, faceB } of railPairs) {
    const wA = wallInfo.get(faceA.id)!, wB = wallInfo.get(faceB.id)!;
    const selA = selectedSet.has(faceA.id), selB = selectedSet.has(faceB.id);
    const a1 = dot(e1, wA.normal), a2 = dot(e2, wA.normal);
    const b1 = dot(e1, wB.normal), b2 = dot(e2, wB.normal);
    const det = a1 * b2 - a2 * b1;

    for (const [vid, z] of [[vBot, z0], [vTop, z1]] as const) {
      const oldPt = vMap.get(vid)!;
      const shiftA = selA ? shiftAt(z) : 0;
      const shiftB = selB ? shiftAt(z) : 0;
      if (shiftA === 0 && shiftB === 0) continue;
      let nextPt: Point;
      if (Math.abs(det) <= 64 * Number.EPSILON) {
        // Collinear selected walls sharing the same normal can shift uniformly; otherwise refuse.
        if (selA && selB && dot(wA.normal, wB.normal) > 1 - 1e-9) {
          nextPt = add(oldPt, scale(wA.normal, shiftA));
        } else {
          return fail('GEOMETRY', 'Draft cannot intersect parallel adjacent wall supports.', {
            diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
            entityIds: [...names],
          });
        }
      } else {
        const rhsA = shiftA - dot(sub(oldPt, wA.origin), wA.normal);
        const rhsB = shiftB - dot(sub(oldPt, wB.origin), wB.normal);
        const alpha = (rhsA * b2 - rhsB * a2) / det;
        const beta = (a1 * rhsB - b1 * rhsA) / det;
        nextPt = add(oldPt, add(scale(e1, alpha), scale(e2, beta)));
      }
      const existing = moved.get(vid);
      if (existing && dist(existing, nextPt) > roundoff0) {
        return fail('GEOMETRY', 'Draft produces inconsistent corner intersections.', {
          diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
          entityIds: [...names],
        });
      }
      moved.set(vid, nextPt);
    }
  }

  if (moved.size === 0) {
    return fail('GEOMETRY', 'The draft angle is too small to move the selected walls.');
  }

  const allPoints = brep.vertices.map(v => moved.get(v.id) ?? v.point);
  const extent = Math.max(extent0, geometryScaleMM(allPoints));
  if (!Number.isFinite(extent) || extent > CadNumericPolicy.coordinateAbs) {
    return fail('PARAMETER', 'The drafted solid exceeds the ±10000 mm modeling coordinate range.');
  }
  const linTol = linearToleranceMM(extent);
  const roundoff = 64 * Number.EPSILON * Math.max(1, extent);

  // Identify every cap face touched by moved vertices and verify every cap loop (outer + holes).
  const affectedCaps: BrepFace[] = [];
  for (const face of brep.faces) {
    if (affectedWallFaces.has(face.id)) continue;
    const faceLoops = face.loops.map(lid => lMap.get(lid)!);
    const touchesMoved = faceLoops.some(loop =>
      loop.coedges.some(cid => {
        const e = eMap.get(cMap.get(cid)!.edge)!;
        return moved.has(e.vertices[0]) || moved.has(e.vertices[1]);
      }),
    );
    if (!touchesMoved) continue;
    const chart = affineChart(face.surface, face.sense);
    if (!chart || Math.abs(Math.abs(dot(chart.normal, d)) - 1) > 1e-9) return undefined;
    affectedCaps.push(face);
  }

  // Check for clean pyramid apex (1 unique moved cap vertex) or hip-roof ridge (2 unique moved cap vertices) collapse
  // on a single unholed straight-edged cap face before rejecting zero-length cap edges.
  const apexTol = Math.max(1e-5 * extent, 100 * linTol);
  if (affectedCaps.length === 1 && affectedCaps[0].loops.length === 1) {
    const cap = affectedCaps[0];
    const capLoop = lMap.get(cap.loops[0])!;
    const capCoedges = capLoop.coedges.map(cid => cMap.get(cid)!);
    const allStraight = capCoedges.every(c => {
      const e = eMap.get(c.edge)!;
      return e.curve.degree === 1 && e.curve.controlPoints.length === 2;
    });
    if (allStraight) {
      let collapsedEdgeCount = 0;
      let invertedEdge = false;
      const capVertexIds: string[] = [];
      const seenCapV = new Set<string>();
      for (const c of capCoedges) {
        const e = eMap.get(c.edge)!;
        const oldA = vMap.get(e.vertices[0])!, oldB = vMap.get(e.vertices[1])!;
        const newA = moved.get(e.vertices[0]) ?? oldA, newB = moved.get(e.vertices[1]) ?? oldB;
        const oldVec = sub(oldB, oldA), newVec = sub(newB, newA);
        const newLen = len(newVec);
        if (newLen <= apexTol) collapsedEdgeCount++;
        else if (!(dot(newVec, oldVec) > 0)) { invertedEdge = true; break; }
        for (const vid of e.vertices) {
          if (!seenCapV.has(vid)) { seenCapV.add(vid); capVertexIds.push(vid); }
        }
      }
      if (collapsedEdgeCount > 0 && !invertedEdge) {
        const clusters: { ids: string[]; pts: Point[] }[] = [];
        const vCluster = new Map<string, number>();
        for (const vid of capVertexIds) {
          const pt = moved.get(vid) ?? vMap.get(vid)!;
          let found = -1;
          for (let ci = 0; ci < clusters.length; ci++) {
            if (dist(pt, clusters[ci].pts[0]) <= apexTol) { found = ci; break; }
          }
          if (found >= 0) { clusters[found].ids.push(vid); clusters[found].pts.push(pt); vCluster.set(vid, found); }
          else { vCluster.set(vid, clusters.length); clusters.push({ ids: [vid], pts: [pt] }); }
        }
        const m = clusters.length;
        const validRidge = m === 1 || (m === 2 && (() => {
          const c0 = clusters[0].pts[0], c1 = clusters[1].pts[0];
          if (!(dist(c0, c1) > apexTol)) return false;
          let fwd = 0, rev = 0;
          for (const c of capCoedges) {
            const e = eMap.get(c.edge)!;
            const s0 = vCluster.get(c.sense === 'forward' ? e.vertices[0] : e.vertices[1])!;
            const s1 = vCluster.get(c.sense === 'forward' ? e.vertices[1] : e.vertices[0])!;
            if (s0 === 0 && s1 === 1) fwd++;
            else if (s0 === 1 && s1 === 0) rev++;
          }
          return fwd === 1 && rev === 1;
        })());
        if (validRidge) {
          const clusterCentroids: Point[] = clusters.map(cl => [
            cl.pts.reduce((a, p) => a + p[0], 0) / cl.pts.length,
            cl.pts.reduce((a, p) => a + p[1], 0) / cl.pts.length,
            cl.pts.reduce((a, p) => a + p[2], 0) / cl.pts.length,
          ]);
          const canonV = new Map<string, string>();
          for (let ci = 0; ci < clusters.length; ci++) {
            const keepId = clusters[ci].ids[0];
            for (const vid of clusters[ci].ids) canonV.set(vid, keepId);
          }
          const remapV = (vid: string) => canonV.get(vid) ?? vid;
          const posOf = new Map<string, Point>();
          const keptVertices: { id: string; point: Point }[] = [];
          for (const v of brep.vertices) {
            const ci = vCluster.get(v.id);
            if (ci !== undefined) {
              if (v.id === clusters[ci].ids[0]) {
                posOf.set(v.id, clusterCentroids[ci]);
                keptVertices.push({ id: v.id, point: clusterCentroids[ci] });
              }
            } else {
              const pt = moved.get(v.id) ?? v.point;
              posOf.set(v.id, pt);
              keptVertices.push({ id: v.id, point: pt });
            }
          }

          // Remap edges: drop collapsed cap edges; merge the two ridge edges (m = 2) into one shared edge.
          const ridgeEdgeId = m === 2 ? `${id}_ridge` : null;
          const ridgeV0 = m === 2 ? clusters[0].ids[0] : '';
          const ridgeV1 = m === 2 ? clusters[1].ids[0] : '';
          const collapsedEdges = new Set<string>();
          const ridgeSourceEdges = new Set<string>();
          for (const c of capCoedges) {
            const e = eMap.get(c.edge)!;
            const a0 = remapV(e.vertices[0]), a1 = remapV(e.vertices[1]);
            if (a0 === a1) collapsedEdges.add(e.id);
            else ridgeSourceEdges.add(e.id);
          }

          const keptEdges: { id: string; name?: string; curve: BrepEdge['curve']; vertices: readonly [string, string] }[] = [];
          const keptEdgeById = new Map<string, { id: string; curve: BrepEdge['curve']; vertices: readonly [string, string] }>();
          for (const e of brep.edges) {
            if (collapsedEdges.has(e.id) || ridgeSourceEdges.has(e.id)) continue;
            const v0 = remapV(e.vertices[0]), v1 = remapV(e.vertices[1]);
            const p0 = posOf.get(v0)!, p1 = posOf.get(v1)!;
            const updatedCurve = (e.vertices[0] !== v0 || e.vertices[1] !== v1 || moved.has(e.vertices[0]) || moved.has(e.vertices[1]))
              ? (e.curve.degree === 1 && e.curve.controlPoints.length === 2
                  ? lineCurve(e.curve.id, p0, p1)
                  : { ...e.curve, controlPoints: e.curve.controlPoints.map((pt, idx) => idx === 0 ? p0 : idx === e.curve.controlPoints.length - 1 ? p1 : pt) })
              : e.curve;
            const rec = { id: e.id, ...(e.name ? { name: e.name } : {}), curve: updatedCurve, vertices: [v0, v1] as readonly [string, string] };
            keptEdges.push(rec);
            keptEdgeById.set(rec.id, rec);
          }
          if (ridgeEdgeId) {
            const rec = { id: ridgeEdgeId, curve: lineCurve(ridgeEdgeId, posOf.get(ridgeV0)!, posOf.get(ridgeV1)!), vertices: [ridgeV0, ridgeV1] as readonly [string, string] };
            keptEdges.push(rec);
            keptEdgeById.set(rec.id, rec);
          }

          const rebuiltFaces: { id: string; name?: string; surface: BrepFace['surface']; sense: BrepFace['sense']; analytic?: BrepFace['analytic']; loops: { kind: 'outer' | 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] }[] = [];
          for (const face of brep.faces) {
            if (face.id === cap.id) continue;
            const faceLoopsInput: { kind: 'outer' | 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
            const allFacePoles: Point[] = [];
            for (const lid of face.loops) {
              const lp = lMap.get(lid)!;
              const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
              for (const cid of lp.coedges) {
                const c = cMap.get(cid)!, origE = eMap.get(c.edge)!;
                if (collapsedEdges.has(origE.id)) continue;
                if (ridgeSourceEdges.has(origE.id) && ridgeEdgeId) {
                  const startV = remapV(c.sense === 'forward' ? origE.vertices[0] : origE.vertices[1]);
                  const sense: 'forward' | 'reversed' = startV === ridgeV0 ? 'forward' : 'reversed';
                  uses.push({ edge: ridgeEdgeId, sense });
                  allFacePoles.push(...keptEdgeById.get(ridgeEdgeId)!.curve.controlPoints);
                } else {
                  uses.push({ edge: origE.id, sense: c.sense });
                  allFacePoles.push(...keptEdgeById.get(origE.id)!.curve.controlPoints);
                }
              }
              faceLoopsInput.push({ kind: lp.kind, uses });
            }

            let surface = face.surface;
            let analytic = face.analytic;
            if (affectedWallFaces.has(face.id)) {
              const origChart = affineChart(face.surface, face.sense);
              if (!origChart) return fail('GEOMETRY', 'Draft cannot preserve a planar chart.');
              let seed: Chart | undefined = origChart;
              if (selectedSet.has(face.id)) {
                const w = wallInfo.get(face.id)!;
                const lift = (p: Point): Point => {
                  const distOff = dot(sub(p, w.origin), w.normal) - shiftAt(dot(p, d));
                  return add(p, scale(w.normal, -distOff));
                };
                seed = affineChart({ ...origChart.surface, controlPoints: origChart.surface.controlPoints.map(row => row.map(lift)) }, face.sense);
              }
              const fitted = seed && coverAffineTrim(seed, face.sense, allFacePoles, roundoff);
              if (!fitted) return fail('GEOMETRY', 'Draft cannot preserve the planar supports and their trims.');
              surface = fitted.surface;
              analytic = planeDescriptorFromBilinear(fitted.surface, face.sense);
            }
            rebuiltFaces.push({
              id: face.id,
              ...(face.name ? { name: face.name } : {}),
              surface,
              sense: face.sense,
              ...(analytic ? { analytic } : {}),
              loops: faceLoopsInput,
            });
          }

          const collapsed = buildBrep({
            source: { family: 'draft', id },
            vertices: keptVertices,
            edges: keptEdges,
            bodies: [{ id: brep.bodies[0].id, kind: 'solid', shells: [{ id: brep.shells[0].id, closed: true, faces: rebuiltFaces }] }],
          });
          const fNameMap = new Map(collapsed.faces.map(f => [f.id, f.name ?? f.id]));
          const lFaceMap = new Map(collapsed.loops.map(l => [l.id, l.face]));
          const edgeFaceNames = new Map<string, string[]>();
          for (const co of collapsed.coedges) {
            const list = edgeFaceNames.get(co.edge) ?? [];
            list.push(fNameMap.get(lFaceMap.get(co.loop)!)!);
            edgeFaceNames.set(co.edge, list);
          }
          const namedEdges = collapsed.edges.map(e => e.name ? e : { ...e, name: [...new Set(edgeFaceNames.get(e.id) ?? [])].sort().join('|') });
          const result: Brep = { ...collapsed, edges: namedEdges };
          const report = checkBrep(result, { strict: true });
          if (!report.valid) return fail('GEOMETRY', `The drafted solid is invalid: ${report.issues[0]}`);
          return result;
        }
      }
    }
  }

  // Validate cap loop topology: no collapsed/inverted edges, no self-intersection, no hole collision.
  for (const cap of affectedCaps) {
    const faceLoops = cap.loops.map(lid => lMap.get(lid)!);
    let outerBuilt: readonly LineOrArcSegment[] | undefined;
    const innerBuilts: (readonly LineOrArcSegment[])[] = [];

    for (const loop of faceLoops) {
      const segInputs: ProfileSegmentInput[] = [];
      for (const cid of loop.coedges) {
        const c = cMap.get(cid)!, e = eMap.get(c.edge)!;
        if (e.curve.degree === 1 && e.curve.controlPoints.length === 2) {
          const oldA = vMap.get(e.vertices[0])!, oldB = vMap.get(e.vertices[1])!;
          const newA = moved.get(e.vertices[0]) ?? oldA, newB = moved.get(e.vertices[1]) ?? oldB;
          const oldVec = sub(oldB, oldA), newVec = sub(newB, newA);
          const newLen = len(newVec);
          if (!(newLen > linTol && dot(newVec, oldVec) > 0)) {
            return fail('GEOMETRY', 'The draft would collapse or cross a wall of the section.', {
              diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
              entityIds: [...names],
            });
          }
        }
        const seg = segmentFromEdge2D(e, c.sense, moved, vMap, e1, e2);
        if (!seg) return undefined;
        segInputs.push(seg);
      }
      let builtLoop: ReturnType<typeof buildProfileLoop>;
      try {
        builtLoop = buildProfileLoop(segInputs, { maximumSegments: 1024 });
      } catch {
        return fail('GEOMETRY', 'The draft would collapse or self-intersect the section.', {
          diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
          entityIds: [...names],
        });
      }
      if (builtLoop.segments.some(s => s.kind === 'nurbs')) return undefined;
      if (loop.kind === 'outer') outerBuilt = builtLoop.segments as readonly LineOrArcSegment[];
      else innerBuilts.push(builtLoop.segments as readonly LineOrArcSegment[]);
    }

    if (!outerBuilt) return undefined;
    // Verify all inner holes remain strictly inside the outer loop and mutually disjoint.
    for (const hole of innerBuilts) {
      if (!(loopDist2D(outerBuilt, hole) > linTol) || !pointInLoop2D(hole[0].start, outerBuilt)) {
        return fail('GEOMETRY', 'The draft would cause a drafted wall to reach or cross a hole.', {
          diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
          entityIds: [...names],
        });
      }
    }
    for (let i = 0; i < innerBuilts.length; i++) {
      for (let j = i + 1; j < innerBuilts.length; j++) {
        if (!(loopDist2D(innerBuilts[i], innerBuilts[j]) > linTol)
          || pointInLoop2D(innerBuilts[i][0].start, innerBuilts[j])
          || pointInLoop2D(innerBuilts[j][0].start, innerBuilts[i])) {
          return fail('GEOMETRY', 'The draft would cause two holes to reach or cross each other.', {
            diagnosticCode: 'DRAFT_TOPOLOGY_CHANGE',
            entityIds: [...names],
          });
        }
      }
    }
  }

  // Rebuild moved vertices and edges while preserving all IDs and names.
  const vertices = brep.vertices.map(v => {
    const pt = moved.get(v.id);
    return pt ? { ...v, point: pt } : v;
  });
  const changedEdges = new Set<string>();
  const edges = brep.edges.map(edge => {
    if (!edge.vertices.some(vid => moved.has(vid))) return edge;
    changedEdges.add(edge.id);
    const poles = edge.vertices.map((vid, idx) => moved.get(vid) ?? edge.curve.controlPoints[idx]);
    return { ...edge, curve: { ...edge.curve, controlPoints: poles } };
  });
  const newEdgeById = new Map(edges.map(e => [e.id, e]));

  // Rebuild planar surface charts for every affected wall and cap face.
  const changedFaces = new Map<string, BrepFace>();
  const loopChart = new Map<string, Chart>();
  const changedChartLoops = new Set<string>();

  const fitFace = (face: BrepFace) => {
    const origChart = affineChart(face.surface, face.sense);
    if (!origChart) return fail('GEOMETRY', 'Draft cannot preserve a planar chart.');
    const faceLoops = face.loops.map(lid => lMap.get(lid)!);
    const allFacePoles: Point[] = [];
    for (const loop of faceLoops) {
      for (const cid of loop.coedges) {
        const edge = newEdgeById.get(cMap.get(cid)!.edge)!;
        allFacePoles.push(...edge.curve.controlPoints);
      }
    }

    let seed: Chart | undefined = origChart;
    const isSelected = selectedSet.has(face.id);
    if (isSelected) {
      const w = wallInfo.get(face.id)!;
      const lift = (p: Point): Point => {
        const distOff = dot(sub(p, w.origin), w.normal) - shiftAt(dot(p, d));
        return add(p, scale(w.normal, -distOff));
      };
      seed = affineChart({
        ...origChart.surface,
        controlPoints: origChart.surface.controlPoints.map(row => row.map(lift)),
      }, face.sense);
    }

    const fitted = seed && coverAffineTrim(seed, face.sense, allFacePoles, roundoff);
    if (!fitted) return fail('GEOMETRY', 'Draft cannot preserve the planar supports and their trims.');

    if (isSelected) {
      const w = wallInfo.get(face.id)!;
      const expectedNormal = unit(add(w.normal, scale(d, slope)));
      const poles = fitted.surface.controlPoints.flat();
      const supportRoundoff = 64 * Number.EPSILON * Math.max(extent, geometryScaleMM(poles));
      if (len(sub(fitted.normal, expectedNormal)) > 128 * Number.EPSILON
        || poles.some(pt => Math.abs(dot(sub(pt, w.origin), w.normal) - shiftAt(dot(pt, d))) > supportRoundoff)) {
        return fail('GEOMETRY', 'Draft cannot preserve a selected wall support normal.');
      }
    }

    if (fitted.surface.controlPoints.flat().some(pt => pt.some(v => !Number.isFinite(v) || Math.abs(v) > CadNumericPolicy.coordinateAbs))) {
      return fail('PARAMETER', 'The drafted planar charts exceed the ±10000 mm modeling coordinate range.');
    }

    for (const lid of face.loops) {
      loopChart.set(lid, fitted);
      if (fitted !== origChart) changedChartLoops.add(lid);
    }
    if (fitted !== origChart) {
      const analytic = planeDescriptorFromBilinear(fitted.surface, face.sense);
      changedFaces.set(face.id, { ...face, surface: fitted.surface, ...(analytic ? { analytic } : {}) });
    }
  };

  for (const fid of affectedWallFaces) fitFace(fMap.get(fid)!);
  for (const cap of affectedCaps) fitFace(cap);

  const faces = brep.faces.map(f => changedFaces.get(f.id) ?? f);
  const coedges = brep.coedges.map(coedge => {
    if (!coedge.pcurve || (!changedEdges.has(coedge.edge) && !changedChartLoops.has(coedge.loop))) return coedge;
    const chart = loopChart.get(coedge.loop);
    if (!chart) return coedge;
    const { curve } = newEdgeById.get(coedge.edge)!;
    const pcurve = {
      ...curve,
      id: coedge.pcurve.id,
      controlPoints: curve.controlPoints.map(pt => uvPoint(chart, pt)),
    };
    return { ...coedge, pcurve };
  });

  const result: Brep = { ...brep, source: { family: 'draft', id }, vertices, edges, faces, coedges };
  const report = checkBrep(result, { strict: true });
  if (!report.valid) return fail('GEOMETRY', `The drafted solid is invalid: ${report.issues[0]}`);
  return result;
}
