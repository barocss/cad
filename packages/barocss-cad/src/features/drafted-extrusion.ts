// Extrusion with draft: a closed line + arc profile (with optional inner hole loops) in the XY plane
// swept from z0 to z1 while every wall leans into the material by the draft angle (the outer section
// shrinks by (z1 − z0)·tan θ, each hole grows by (z1 − z0)·tan θ). A straight wall becomes a sloping
// plane, an arc a cone patch about the arc's centre. Tangent joints stay tangent; two straight walls
// meet in a sloping edge through their offset lines' meeting point; non-tangent line–arc joints meet
// along exact degree-2 parabolic plane × cone curves. One circular arc and its chord have exact
// parabolic joints in either draft direction when their original circle and stable chord frame can be
// proved. Qualified original minor and major circular sectors have exact joins at their two radial
// walls. Non-tangent arc–arc joints, self-intersections, hole collisions and drafts steep enough to
// collapse a wall are refused.
import { BrepError, buildBrep, checkBrep, loopVectorArea, surfaceNormalAtCentre, type AnalyticSurfaceDescriptor, type Brep } from '../brep/brep-core.js';
import { analyticCone, analyticCylinder, analyticPlane, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { sideName } from '../document/side-names.js';
import { buildProfileLoop, segmentCurve, type ProfileSegment, type ProfileSegmentInput, type XY } from './extruded-profile-solid.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { CadNumericPolicy, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { draftHalfDisk, draftCardinalCircularSegment, draftObliqueCircularSegment } from './drafted-half-disk.js';
import { draftRadialSector } from './drafted-quarter-disk.js';
import { draftedNurbsExtrusion } from './nurbs-draft.js';

export interface DraftedExtrusionInput {
  readonly profile: readonly ProfileSegmentInput[];
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  readonly z0: number; readonly z1: number;
  /** Degrees, |θ| < 89: positive leans the walls into the material towards z1. */
  readonly draft: number;
  /** Face names: `${tag}.side{i}`, `${tag}.top`, `${tag}.bottom` (as an upright extrusion's). */
  readonly tag: string;
  /** The sketch's segment tags (R10a, D86): sides named `${tag}.side[t]` instead of by position. */
  readonly sideTags?: readonly string[];
  /** Optional hole segment tags matching `holes`: `${tag}.hole{h}.side[t]`. */
  readonly holeTags?: readonly (readonly string[])[];
  readonly id?: string;
}

const fail = (detail: string): never => { throw new BrepError('GEOMETRY', 'drafted extrusion: ' + detail); };
const QUADRATIC = [0, 0, 0, 1, 1, 1];

type DraftProfileSegment = Extract<ProfileSegment, { kind: 'line' | 'arc' }>;

type SeamKind =
  | { readonly kind: 'line' }
  | { readonly kind: 'parabola'; readonly mid: Point };

interface OffsetLoopResult {
  readonly top: DraftProfileSegment[];
  readonly seams: SeamKind[];
  readonly hasNonTangent: boolean;
}

function wrapPi(angle: number): number {
  let a = angle;
  while (a <= -Math.PI) a += 2 * Math.PI;
  while (a > Math.PI) a -= 2 * Math.PI;
  return a;
}

function withinModelingRange(point: Point): boolean {
  return point.every(v => Number.isFinite(v) && Math.abs(v) <= CadNumericPolicy.coordinateAbs);
}

function segmentToInput(s: DraftProfileSegment): ProfileSegmentInput {
  if (s.kind === 'line') return { kind: 'line', start: s.start };
  return { kind: 'arc', start: s.start, center: s.center, direction: s.sweep > 0 ? 'ccw' : 'cw' };
}

function splitSingleCircle(built: readonly DraftProfileSegment[]): DraftProfileSegment[] {
  if (built.length > 1) return [...built];
  const arc = built[0];
  if (arc.kind !== 'arc') fail('a profile needs at least two segments');
  const a = arc as Extract<ProfileSegment, { kind: 'arc' }>, half = a.sweep / 2, mid = a.startAngle + half;
  const m: XY = [a.center[0] + a.radius * Math.cos(mid), a.center[1] + a.radius * Math.sin(mid)];
  return [{ ...a, end: m, sweep: half, length: a.length / 2 }, { ...a, start: m, startAngle: mid, sweep: half, length: a.length / 2 }];
}

function isRadialSectorProfile(loop: readonly DraftProfileSegment[]): boolean {
  if (loop.length !== 3) return false;
  const i = loop.findIndex(s => s.kind === 'arc');
  if (i < 0) return false;
  const arc = loop[i] as Extract<ProfileSegment, { kind: 'arc' }>;
  const startWall = loop[(i + 2) % 3], endWall = loop[(i + 1) % 3];
  if (startWall.kind !== 'line' || endWall.kind !== 'line') return false;
  return startWall.start[0] === arc.center[0] && startWall.start[1] === arc.center[1]
    && endWall.end[0] === arc.center[0] && endWall.end[1] === arc.center[1];
}

/** The profile's segments moved `d` into the material (to the left of each), joints re-met. */
function offsetLoop(loop: readonly DraftProfileSegment[], d: number, z0: number, z1: number, allowNonTangentLineArc: boolean): OffsetLoopResult {
  const n = loop.length, h = z1 - z0, slopePerZ = d / h;
  const left = (s: DraftProfileSegment, at: 'start' | 'end'): XY => {
    if (s.kind === 'line') { const l = s.length; return [-(s.end[1] - s.start[1]) / l, (s.end[0] - s.start[0]) / l]; }
    const p = at === 'start' ? s.start : s.end, r: XY = [(p[0] - s.center[0]) / s.radius, (p[1] - s.center[1]) / s.radius];
    return s.sweep > 0 ? [-r[0], -r[1]] : r; // counter-clockwise: the centre side
  };
  const dir = (s: DraftProfileSegment, at: 'start' | 'end'): XY => { const l = left(s, at); return [l[1], -l[0]]; };
  let scale = Math.max(1, Math.abs(z0), Math.abs(z1), Math.abs(d));
  for (const s of loop) {
    scale = Math.max(scale, Math.abs(s.start[0]), Math.abs(s.start[1]));
    if (s.kind === 'arc') scale = Math.max(scale, s.radius, Math.abs(s.center[0]), Math.abs(s.center[1]));
  }
  const linTol = Math.max(1e-9, linearToleranceMM(scale));
  const corners: XY[] = [];
  const seams: SeamKind[] = [];
  let hasNonTangent = false;

  for (let i = 0; i < n; i++) {
    const a = loop[(i - 1 + n) % n], b = loop[i], v = b.start, da = dir(a, 'end'), db = dir(b, 'start');
    const cross = da[0] * db[1] - da[1] * db[0], dotp = da[0] * db[0] + da[1] * db[1];
    if (Math.abs(cross) <= 1e-9 && dotp > 0) {
      const l = left(b, 'start');
      corners.push([v[0] + l[0] * d, v[1] + l[1] * d]);
      seams.push({ kind: 'line' });
      continue;
    }
    if (a.kind === 'line' && b.kind === 'line') {
      if (Math.abs(cross) <= 1e-9) fail('the draft meets antiparallel straight walls');
      // Two straight walls: their offset lines meet.
      const la = left(a, 'end'), lb = left(b, 'start'), pa: XY = [v[0] + la[0] * d, v[1] + la[1] * d], pb: XY = [v[0] + lb[0] * d, v[1] + lb[1] * d];
      const s = ((pb[0] - pa[0]) * db[1] - (pb[1] - pa[1]) * db[0]) / cross;
      corners.push([pa[0] + da[0] * s, pa[1] + da[1] * s]);
      seams.push({ kind: 'line' });
      continue;
    }
    if (!allowNonTangentLineArc || (a.kind === 'arc' && b.kind === 'arc')) {
      fail(`the joint at (${+v[0].toFixed(6)}, ${+v[1].toFixed(6)}) between a curve and another wall is not tangent (not supported yet)`);
    }
    // Exact plane x cone intersection for a non-tangent line-arc joint: both surfaces share the same
    // draft slope |d/h|, so the sloping plane is parallel to a cone generator and meets it in a parabola.
    hasNonTangent = true;
    const line = a.kind === 'line' ? a : (b as Extract<ProfileSegment, { kind: 'line' }>);
    const arc = a.kind === 'arc' ? a : (b as Extract<ProfileSegment, { kind: 'arc' }>);
    const tx = (line.end[0] - line.start[0]) / line.length, ty = (line.end[1] - line.start[1]) / line.length;
    const lx = -ty, ly = tx; // inward (left) unit normal of the line
    const cx = arc.center[0], cy = arc.center[1], r0 = arc.radius, sigma = Math.sign(arc.sweep);
    const r1 = r0 - sigma * d;
    if (!(r1 > linTol)) fail('the draft closes an arc before the top (steeper than the profile allows)');
    const dvx = v[0] - cx, dvy = v[1] - cy;
    const u0 = dvx * tx + dvy * ty;
    const v0 = dvx * lx + dvy * ly;
    if (!(Math.abs(u0) > 1e-9 * Math.max(1, r0))) {
      fail(`the joint at (${+v[0].toFixed(6)}, ${+v[1].toFixed(6)}) between a curve and another wall is degenerate`);
    }
    const v1 = v0 + d;
    const disc = r1 * r1 - v1 * v1;
    if (!(disc > linTol * linTol)) fail('the draft closes a line-arc joint before the top (steeper than the profile allows)');
    const u1 = Math.sign(u0) * Math.sqrt(disc);
    const topCorner: XY = [cx + u1 * tx + v1 * lx, cy + u1 * ty + v1 * ly];
    const uMid = (u0 + u1) / 2;
    const sMid = h * u0 / (u0 + u1);
    const vMid = v0 + slopePerZ * sMid;
    const midPoint: Point = [cx + uMid * tx + vMid * lx, cy + uMid * ty + vMid * ly, z0 + sMid];
    corners.push(topCorner);
    seams.push({ kind: 'parabola', mid: midPoint });
  }

  const top = loop.map((s, i): DraftProfileSegment => {
    const start = corners[i], end = corners[(i + 1) % n];
    if (s.kind === 'line') {
      const len = Math.hypot(end[0] - start[0], end[1] - start[1]);
      const along = (end[0] - start[0]) * (s.end[0] - s.start[0]) + (end[1] - start[1]) * (s.end[1] - s.start[1]);
      if (!(len > linTol && along > 0)) fail('the draft closes a straight wall before the top (steeper than the profile allows)');
      return { kind: 'line', start, end, length: len };
    }
    const r = s.radius - Math.sign(s.sweep) * d;
    if (!(r > linTol)) fail('the draft closes an arc before the top (steeper than the profile allows)');
    if (seams[i].kind === 'line' && seams[(i + 1) % n].kind === 'line') {
      return { ...s, start, end, radius: r, length: Math.abs(s.sweep) * r };
    }
    const dStart = wrapPi(Math.atan2(start[1] - s.center[1], start[0] - s.center[0]) - s.startAngle);
    const dEnd = wrapPi(Math.atan2(end[1] - s.center[1], end[0] - s.center[0]) - (s.startAngle + s.sweep));
    const startAngle = s.startAngle + dStart;
    const sweep = s.sweep + (dEnd - dStart);
    if (!(sweep * s.sweep > 0 && Math.abs(sweep) * r > linTol)) fail('the draft closes an arc before the top (steeper than the profile allows)');
    if (Math.abs(sweep) >= 2 * Math.PI - 1e-9) fail('the draft causes an arc to self-intersect before the top');
    return { ...s, start, end, radius: r, startAngle, sweep, length: Math.abs(sweep) * r };
  });

  return { top, seams, hasNonTangent };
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

function pointToSegmentDist2D(p: XY, s: DraftProfileSegment): number {
  if (s.kind === 'line') {
    const dx = s.end[0] - s.start[0], dy = s.end[1] - s.start[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - s.start[0]) * dx + (p[1] - s.start[1]) * dy) / l2)) : 0;
    return Math.hypot(p[0] - (s.start[0] + t * dx), p[1] - (s.start[1] + t * dy));
  }
  const dx = p[0] - s.center[0], dy = p[1] - s.center[1], d = Math.hypot(dx, dy);
  if (d > 1e-12 && pointOnArcAngle(Math.atan2(dy, dx), s)) return Math.abs(d - s.radius);
  return Math.min(Math.hypot(p[0] - s.start[0], p[1] - s.start[1]), Math.hypot(p[0] - s.end[0], p[1] - s.end[1]));
}

function sampleSegment2D(s: DraftProfileSegment, maxStep = Math.PI / 36): XY[] {
  if (s.kind === 'line') return [s.start];
  const steps = Math.max(4, Math.ceil(Math.abs(s.sweep) / maxStep));
  const out: XY[] = [];
  for (let k = 0; k < steps; k++) {
    const a = s.startAngle + s.sweep * (k / steps);
    out.push(k === 0 ? s.start : [s.center[0] + s.radius * Math.cos(a), s.center[1] + s.radius * Math.sin(a)]);
  }
  return out;
}

function pointInLoop2D(p: XY, loop: readonly DraftProfileSegment[]): boolean {
  const ring = loop.flatMap(s => sampleSegment2D(s, Math.PI / 72));
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segmentToSegmentDist2D(a: DraftProfileSegment, b: DraftProfileSegment): number {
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
    // Exact circle-line intersections.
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
  // Both arcs.
  const arcA = a as Extract<ProfileSegment, { kind: 'arc' }>, arcB = b as Extract<ProfileSegment, { kind: 'arc' }>;
  const dx = arcB.center[0] - arcA.center[0], dy = arcB.center[1] - arcA.center[1], d = Math.hypot(dx, dy);
  if (d <= 1e-12) {
    // Concentric arcs: check whether angular ranges overlap.
    const sampleA = sampleSegment2D(arcA, Math.PI / 18);
    for (const p of sampleA) best = Math.min(best, pointToSegmentDist2D(p, arcB));
    return best;
  }
  const ex = dx / d, ey = dy / d;
  // Points along line of centers.
  for (const sgn of [1, -1]) {
    const pA: XY = [arcA.center[0] + sgn * arcA.radius * ex, arcA.center[1] + sgn * arcA.radius * ey];
    if (pointOnArcAngle(Math.atan2(pA[1] - arcA.center[1], pA[0] - arcA.center[0]), arcA)) best = Math.min(best, pointToSegmentDist2D(pA, arcB));
    const pB: XY = [arcB.center[0] + sgn * arcB.radius * ex, arcB.center[1] + sgn * arcB.radius * ey];
    if (pointOnArcAngle(Math.atan2(pB[1] - arcB.center[1], pB[0] - arcB.center[0]), arcB)) best = Math.min(best, pointToSegmentDist2D(pB, arcA));
  }
  // Exact circle-circle intersections.
  if (d <= arcA.radius + arcB.radius + 1e-12 && d >= Math.abs(arcA.radius - arcB.radius) - 1e-12) {
    const along = (arcA.radius * arcA.radius - arcB.radius * arcB.radius + d * d) / (2 * d);
    const h2 = Math.max(0, arcA.radius * arcA.radius - along * along), h = Math.sqrt(h2);
    for (const sgn of [1, -1]) {
      const ix = arcA.center[0] + along * ex - sgn * h * ey;
      const iy = arcA.center[1] + along * ey + sgn * h * ex;
      if (pointOnArcAngle(Math.atan2(iy - arcA.center[1], ix - arcA.center[0]), arcA)
        && pointOnArcAngle(Math.atan2(iy - arcB.center[1], ix - arcB.center[0]), arcB)) return 0;
    }
  }
  return best;
}

function loopDistance2D(a: readonly DraftProfileSegment[], b: readonly DraftProfileSegment[]): number {
  let best = Infinity;
  for (const sa of a) for (const sb of b) {
    best = Math.min(best, segmentToSegmentDist2D(sa, sb));
    if (best === 0) return 0;
  }
  return best;
}

function validateSectionRegion(outer: readonly DraftProfileSegment[], holes: readonly (readonly DraftProfileSegment[])[], tol: number, label: string): void {
  // Verify every loop is simple and encloses positive area via buildProfileLoop.
  try {
    buildProfileLoop(outer.map(segmentToInput), { maximumSegments: 1024 });
  } catch {
    fail(`the draft causes the outer profile to self-intersect or collapse at the ${label}`);
  }
  for (const hole of holes) {
    try {
      buildProfileLoop(hole.map(segmentToInput), { maximumSegments: 1024 });
    } catch {
      fail(`the draft causes a hole to self-intersect or collapse at the ${label}`);
    }
    if (!(loopDistance2D(outer, hole) > tol)) {
      fail(`the draft causes a hole to reach or cross the outer wall at the ${label}`);
    }
    if (!pointInLoop2D(hole[0].start, outer)) {
      fail(`the draft pushes a hole outside the outer wall at the ${label}`);
    }
  }
  for (let i = 0; i < holes.length; i++) {
    for (let j = i + 1; j < holes.length; j++) {
      if (!(loopDistance2D(holes[i], holes[j]) > tol)) {
        fail(`the draft causes two holes to touch or cross at the ${label}`);
      }
      if (pointInLoop2D(holes[i][0].start, holes[j]) || pointInLoop2D(holes[j][0].start, holes[i])) {
        fail(`the draft nests one hole inside another at the ${label}`);
      }
    }
  }
}

/** Build a non-degenerate rectangular bilinear plane surface covering `points` with outward normal `outward`. */
function nonDegeneratePlaneSurface(id: string, points: readonly Point[], outward: Point): Surface {
  const n = unit(outward);
  const uAxis = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
  const vAxis = cross(n, uAxis);
  const origin = points[0];
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const p of points) {
    const d = sub(p, origin), u = dot(d, uAxis), v = dot(d, vAxis);
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }
  const pad = Math.max(0.5, 0.25 * Math.max(uMax - uMin, vMax - vMin, 1));
  const at = (u: number, v: number): Point => add(origin, add(scale(uAxis, u), scale(vAxis, v)));
  return {
    kind: 'surface', id, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[at(uMin - pad, vMin - pad), at(uMin - pad, vMax + pad)], [at(uMax + pad, vMin - pad), at(uMax + pad, vMax + pad)]],
    weights: [[1, 1], [1, 1]],
  };
}

/**
 * When an inward-drafted straight-line polygon cleanly collapses at z1 into a single pyramid apex (m = 1) or
 * a zero-width hip-roof ridge (m = 2) without wall inversion, build the exact closed manifold solid directly.
 * Returns null if the top section does not cleanly collapse (either non-collapsed frustum or invalid overshoot).
 */
function tryCollapsedPolygonDraft(
  built: readonly DraftProfileSegment[],
  reversed: boolean,
  d: number,
  z0: number,
  z1: number,
  id: string,
  tag: string,
  sideTags: readonly string[] | undefined,
): Brep | null {
  if (!(d > 0) || built.length < 3 || !built.every(s => s.kind === 'line')) return null;
  const lines = built as readonly Extract<ProfileSegment, { kind: 'line' }>[];
  const n = lines.length;
  let scaleMM = Math.max(1, Math.abs(z0), Math.abs(z1), Math.abs(d));
  for (const s of lines) scaleMM = Math.max(scaleMM, Math.abs(s.start[0]), Math.abs(s.start[1]));
  const linTol = Math.max(1e-9, linearToleranceMM(scaleMM));
  const apexTol = Math.max(1e-5 * scaleMM, 100 * linTol);

  const leftOf = (s: Extract<ProfileSegment, { kind: 'line' }>): XY => [-(s.end[1] - s.start[1]) / s.length, (s.end[0] - s.start[0]) / s.length];
  const dirOf = (s: Extract<ProfileSegment, { kind: 'line' }>): XY => [(s.end[0] - s.start[0]) / s.length, (s.end[1] - s.start[1]) / s.length];
  const corners: XY[] = [];
  for (let i = 0; i < n; i++) {
    const a = lines[(i - 1 + n) % n], b = lines[i], v = b.start;
    const da = dirOf(a), db = dirOf(b), cr = da[0] * db[1] - da[1] * db[0];
    if (Math.abs(cr) <= 1e-9) {
      if (da[0] * db[0] + da[1] * db[1] <= 0) return null;
      const l = leftOf(b);
      corners.push([v[0] + l[0] * d, v[1] + l[1] * d]);
    } else {
      const la = leftOf(a), lb = leftOf(b);
      const pa: XY = [v[0] + la[0] * d, v[1] + la[1] * d], pb: XY = [v[0] + lb[0] * d, v[1] + lb[1] * d];
      const s = ((pb[0] - pa[0]) * db[1] - (pb[1] - pa[1]) * db[0]) / cr;
      corners.push([pa[0] + da[0] * s, pa[1] + da[1] * s]);
    }
  }

  // Must have at least one collapsed top edge, and zero inverted top edges.
  let collapsedCount = 0;
  for (let i = 0; i < n; i++) {
    const a = corners[i], b = corners[(i + 1) % n], s = lines[i];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segLen <= apexTol) {
      collapsedCount++;
    } else {
      const along = (b[0] - a[0]) * (s.end[0] - s.start[0]) + (b[1] - a[1]) * (s.end[1] - s.start[1]);
      if (!(along > 0)) return null; // Wall inverted past apex -> let normal path refuse!
    }
  }
  if (collapsedCount === 0) return null;

  // Cluster top corners within apexTol into unique top vertices.
  const clusterOf = new Array<number>(n).fill(-1);
  const clusters: XY[][] = [];
  for (let i = 0; i < n; i++) {
    const q = corners[i];
    let found = -1;
    for (let c = 0; c < clusters.length; c++) {
      const rep = clusters[c][0];
      if (Math.hypot(q[0] - rep[0], q[1] - rep[1]) <= apexTol) { found = c; break; }
    }
    if (found >= 0) { clusterOf[i] = found; clusters[found].push(q); }
    else { clusterOf[i] = clusters.length; clusters.push([q]); }
  }
  if (clusters.length !== 1 && clusters.length !== 2) return null;

  const topCenters: XY[] = clusters.map(pts => [
    pts.reduce((a, p) => a + p[0], 0) / pts.length,
    pts.reduce((a, p) => a + p[1], 0) / pts.length,
  ]);
  for (const tc of topCenters) {
    if (!pointInLoop2D(tc, lines)) return null;
  }
  if (clusters.length === 2 && !(Math.hypot(topCenters[1][0] - topCenters[0][0], topCenters[1][1] - topCenters[0][1]) > apexTol)) {
    return null;
  }
  // Verify every base wall's offset distance to its incident top vertex(es) equals d within apexTol (exact convergence).
  for (let i = 0; i < n; i++) {
    const s = lines[i], l = leftOf(s);
    for (const cIdx of [clusterOf[i], clusterOf[(i + 1) % n]]) {
      const tc = topCenters[cIdx];
      const distIn = (tc[0] - s.start[0]) * l[0] + (tc[1] - s.start[1]) * l[1];
      if (Math.abs(distIn - d) > apexTol) return null;
    }
  }
  // For hip-roof ridge (m = 2), require exactly 2 non-collapsed edges sharing the ridge in opposite directions.
  if (clusters.length === 2) {
    let fwd = 0, rev = 0;
    for (let i = 0; i < n; i++) {
      const c0 = clusterOf[i], c1 = clusterOf[(i + 1) % n];
      if (c0 === 0 && c1 === 1) fwd++;
      else if (c0 === 1 && c1 === 0) rev++;
    }
    if (fwd !== 1 || rev !== 1) return null;
  }

  const prefix = `${id}_`;
  const vertices: { id: string; point: Point }[] = [];
  for (let i = 0; i < n; i++) vertices.push({ id: `${prefix}b${i}`, point: [lines[i].start[0], lines[i].start[1], z0] });
  for (let c = 0; c < topCenters.length; c++) vertices.push({ id: `${prefix}t${c}`, point: [topCenters[c][0], topCenters[c][1], z1] });

  const edges: { id: string; curve: Curve; vertices: [string, string] }[] = [];
  const vPoint = new Map(vertices.map(v => [v.id, v.point]));
  const mkLineEdge = (eid: string, v0: string, v1: string) => {
    const p0 = vPoint.get(v0)!, p1 = vPoint.get(v1)!;
    edges.push({ id: eid, curve: { kind: 'curve', id: eid, degree: 1, knots: [0, 0, 1, 1], controlPoints: [p0, p1], weights: [1, 1] }, vertices: [v0, v1] });
  };
  for (let i = 0; i < n; i++) {
    mkLineEdge(`${prefix}be${i}`, `${prefix}b${i}`, `${prefix}b${(i + 1) % n}`);
    mkLineEdge(`${prefix}se${i}`, `${prefix}b${i}`, `${prefix}t${clusterOf[i]}`);
  }
  if (clusters.length === 2) {
    mkLineEdge(`${prefix}ridge`, `${prefix}t0`, `${prefix}t1`);
  }

  const curveOf = new Map(edges.map(e => [e.id, e.curve]));
  type Use = { edge: string; sense: 'forward' | 'reversed' };
  const orient = (uses: Use[], outward: Point) => dot(loopVectorArea(uses.map(u => ({ curve: curveOf.get(u.edge)!, sense: u.sense }))), outward) >= 0
    ? uses
    : [...uses].reverse().map(u => ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as Use['sense'] }));
  const senseFor = (surface: Surface, outward: Point): 'forward' | 'reversed' => dot(surfaceNormalAtCentre(surface), outward) >= 0 ? 'forward' : 'reversed';

  const authored = (i: number) => reversed ? n - 1 - i : i;
  const names = lines.map((_, i) => sideTags ? sideName(tag, authored(i), sideTags) : `${tag}.side${i}`);
  const faces: { id: string; name: string; surface: Surface; sense: 'forward' | 'reversed'; analytic?: AnalyticSurfaceDescriptor; loops: { kind: 'outer' | 'inner'; uses: Use[] }[] }[] = [];

  for (let i = 0; i < n; i++) {
    const s = lines[i], c0 = clusterOf[i], c1 = clusterOf[(i + 1) % n];
    const p0 = vPoint.get(`${prefix}b${i}`)!, p1 = vPoint.get(`${prefix}b${(i + 1) % n}`)!;
    const t0 = vPoint.get(`${prefix}t${c0}`)!, t1 = vPoint.get(`${prefix}t${c1}`)!;
    // Outward normal of the tilted planar wall: cross(base edge, slope edge), oriented along right of CCW base.
    const rawN = cross(sub(p1, p0), sub(t0, p0));
    const horizOut: Point = [(s.end[1] - s.start[1]) / s.length, -(s.end[0] - s.start[0]) / s.length, 0];
    const outward = unit(dot(rawN, horizOut) >= 0 ? rawN : scale(rawN, -1));
    const facePts = c0 === c1 ? [p0, p1, t0] : [p0, p1, t1, t0];
    const surface = nonDegeneratePlaneSurface(`${prefix}f${i}`, facePts, outward);
    const sense = senseFor(surface, outward);
    const rawUses: Use[] = c0 === c1
      ? [
          { edge: `${prefix}be${i}`, sense: 'forward' },
          { edge: `${prefix}se${(i + 1) % n}`, sense: 'forward' },
          { edge: `${prefix}se${i}`, sense: 'reversed' },
        ]
      : [
          { edge: `${prefix}be${i}`, sense: 'forward' },
          { edge: `${prefix}se${(i + 1) % n}`, sense: 'forward' },
          { edge: `${prefix}ridge`, sense: c0 === 0 ? 'reversed' : 'forward' },
          { edge: `${prefix}se${i}`, sense: 'reversed' },
        ];
    faces.push({
      id: `${prefix}f${i}`, name: names[i], surface, sense,
      analytic: analyticPlane(p0, outward),
      loops: [{ kind: 'outer', uses: orient(rawUses, outward) }],
    });
  }

  // Bottom cap face (no top cap face when collapsed to apex/ridge).
  const botPts = lines.map((_, i) => vPoint.get(`${prefix}b${i}`)!);
  const botOut: Point = [0, 0, -1];
  const botSurf = nonDegeneratePlaneSurface(`${id}_bottom`, botPts, botOut);
  faces.push({
    id: `${id}_bottom`, name: `${tag}.bottom`, surface: botSurf, sense: senseFor(botSurf, botOut),
    analytic: analyticPlane(botPts[0], botOut),
    loops: [{ kind: 'outer', uses: orient(lines.map((_, i) => ({ edge: `${prefix}be${i}`, sense: 'forward' as const })), botOut) }],
  });

  if (!vertices.every(v => withinModelingRange(v.point)) || !faces.every(f => f.surface.controlPoints.every(row => row.every(withinModelingRange)))) {
    fail('the drafted extrusion exceeds the ±10000 mm modeling coordinate range');
  }

  const brep = buildBrep({ source: { family: 'drafted-extrusion', id }, vertices, edges, bodies: [{ id: `${id}_body`, kind: 'solid', shells: [{ id: 's', closed: true, faces }] }] });
  const faceName = new Map(brep.faces.map(f => [f.id, f.name!])), loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const byEdge = new Map<string, string[]>(); for (const c of brep.coedges) byEdge.set(c.edge, [...(byEdge.get(c.edge) ?? []), faceName.get(loopFace.get(c.loop)!)!]);
  const base = (e: Brep['edges'][number]) => [...new Set(byEdge.get(e.id))].sort().join('|'), count = new Map<string, number>(), seen = new Map<string, number>();
  for (const e of brep.edges) count.set(base(e), (count.get(base(e)) ?? 0) + 1);
  const named: Brep = { ...brep, edges: brep.edges.map(e => { const b = base(e), k = (seen.get(b) ?? 0) + 1; seen.set(b, k); return { ...e, name: count.get(b)! > 1 ? `${b}#${k}` : b }; }) };
  const report = checkBrep(named, { strict: true });
  if (!report.valid) fail(`the drafted extrusion is invalid: ${report.issues[0]}`);
  return named;
}

export function draftedExtrusion(input: DraftedExtrusionInput): Brep {
  const { z0, z1, tag } = input, id = input.id ?? tag, theta = input.draft * Math.PI / 180;
  if (!(Math.abs(input.draft) < 89)) fail('the draft angle must be below 89°');
  if (!(z1 > z0)) fail('the extrusion needs a positive height');
  const holesInput = input.holes ?? [];
  const loop0 = buildProfileLoop(input.profile, { maximumSegments: 1024 });
  if (loop0.segments.some(s => s.kind === 'nurbs') || holesInput.some(h => Array.isArray(h) && h.some(seg => seg?.kind === 'nurbs'))) {
    return draftedNurbsExtrusion(input);
  }
  const built = loop0.segments as readonly DraftProfileSegment[];
  if (theta !== 0 && !holesInput.length && built.length === 2) {
    const names = built.map((_, i) => input.sideTags ? sideName(tag, loop0.reversed ? 1 - i : i, input.sideTags) : `${tag}.side${i}`);
    const halfDisk = draftHalfDisk(built, names, z0, z1, Math.tan(theta), id, tag, fail);
    if (halfDisk) return halfDisk;
    const segment = draftCardinalCircularSegment(built, names, z0, z1, Math.tan(theta), id, tag, fail);
    if (segment) return segment;
    const oblique = draftObliqueCircularSegment(built, names, z0, z1, Math.tan(theta), id, tag, fail);
    if (oblique) return oblique;
  }
  if (theta !== 0 && !holesInput.length && built.length === 3) {
    const names = built.map((_, i) => input.sideTags ? sideName(tag, loop0.reversed ? 2 - i : i, input.sideTags) : `${tag}.side${i}`);
    const sector = draftRadialSector(built, names, z0, z1, Math.tan(theta), id, tag, fail);
    if (sector) return sector;
  }

  const d = (z1 - z0) * Math.tan(theta);
  if (theta > 0 && !holesInput.length) {
    const collapsed = tryCollapsedPolygonDraft(built, loop0.reversed, d, z0, z1, id, tag, input.sideTags);
    if (collapsed) return collapsed;
  }
  const bottom = splitSingleCircle(built);
  // Preserve legacy dyadic refusal on 2-segment off-circle chords and 3-segment off-circle radial sectors when unholed.
  const allowNonTangentOuter = holesInput.length > 0 || (built.length >= 3 && !isRadialSectorProfile(built));
  const outerOffset = offsetLoop(bottom, d, z0, z1, allowNonTangentOuter);
  const top = outerOffset.top;

  const builtHoles = holesInput.map(h => buildProfileLoop(h, { maximumSegments: 1024 }));
  const holeLoops = builtHoles.map((hl, hi) => {
    if (hl.segments.some(s => s.kind === 'nurbs')) fail('drafted extrusion supports only line and circular arc hole segments');
    const hb = splitSingleCircle(hl.segments as readonly DraftProfileSegment[]);
    const ho = offsetLoop(hb, -d, z0, z1, true);
    return { built: hl, bottom: hb, top: ho.top, seams: ho.seams, hasNonTangent: ho.hasNonTangent, index: hi };
  });

  // Compute scale and validate top section & hole-outer / hole-hole clearances when needed.
  let maxCoord = Math.max(1, Math.abs(z0), Math.abs(z1));
  const trackLoop = (segs: readonly DraftProfileSegment[]) => {
    for (const s of segs) {
      maxCoord = Math.max(maxCoord, Math.abs(s.start[0]), Math.abs(s.start[1]));
      if (s.kind === 'arc') maxCoord = Math.max(maxCoord, Math.abs(s.center[0]) + s.radius, Math.abs(s.center[1]) + s.radius);
    }
  };
  trackLoop(bottom); trackLoop(top);
  for (const h of holeLoops) { trackLoop(h.bottom); trackLoop(h.top); }
  const sectionTol = Math.max(1e-7, linearToleranceMM(maxCoord));
  if (outerOffset.hasNonTangent || holeLoops.length > 0) {
    validateSectionRegion(bottom, holeLoops.map(h => h.bottom), sectionTol, 'bottom');
    validateSectionRegion(top, holeLoops.map(h => h.top), sectionTol, 'top');
  } else if (theta !== 0 && bottom.length >= 3) {
    // Even for pure-polygon or tangent single loops, catch self-intersection of the offset top loop.
    try {
      buildProfileLoop(top.map(segmentToInput), { maximumSegments: 1024 });
    } catch {
      fail('the draft causes the profile to self-intersect before the top');
    }
  }

  const vertices: { id: string; point: Point }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string] }[] = [];
  type Use = { edge: string; sense: 'forward' | 'reversed' };
  const faces: { id: string; name: string; surface: Surface; sense: 'forward' | 'reversed'; analytic?: AnalyticSurfaceDescriptor; loops: { kind: 'outer' | 'inner'; uses: Use[] }[] }[] = [];

  const emitLoopGeometry = (
    prefix: string,
    origBuilt: readonly ProfileSegment[],
    reversed: boolean,
    botSegs: readonly DraftProfileSegment[],
    topSegs: readonly DraftProfileSegment[],
    seams: readonly SeamKind[],
    isHole: boolean,
    nameBase: string,
    sideTags: readonly string[] | undefined,
  ) => {
    const n = botSegs.length;
    const vStart = vertices.length;
    for (let i = 0; i < n; i++) {
      vertices.push(
        { id: `${prefix}b${i}`, point: [botSegs[i].start[0], botSegs[i].start[1], z0] },
        { id: `${prefix}t${i}`, point: [topSegs[i].start[0], topSegs[i].start[1], z1] },
      );
    }
    const bc = botSegs.map((s, i) => segmentCurve(s, z0, `${prefix}be${i}`));
    const tc = topSegs.map((s, i) => segmentCurve(s, z1, `${prefix}te${i}`));
    for (let i = 0; i < n; i++) {
      edges.push({ id: `${prefix}be${i}`, curve: bc[i], vertices: [`${prefix}b${i}`, `${prefix}b${(i + 1) % n}`] });
      edges.push({ id: `${prefix}te${i}`, curve: tc[i], vertices: [`${prefix}t${i}`, `${prefix}t${(i + 1) % n}`] });
      const p = vertices[vStart + 2 * i].point, q = vertices[vStart + 2 * i + 1].point;
      const seam = seams[i];
      const curve: Curve = seam.kind === 'parabola'
        ? { kind: 'curve', id: `${prefix}se${i}`, degree: 2, knots: QUADRATIC, controlPoints: [p, seam.mid, q], weights: [1, 1, 1] }
        : { kind: 'curve', id: `${prefix}se${i}`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [p, q], weights: [1, 1] };
      edges.push({ id: `${prefix}se${i}`, curve, vertices: [`${prefix}b${i}`, `${prefix}t${i}`] });
    }
    return { n, bc, tc, origBuilt, reversed, botSegs, topSegs, seams, isHole, nameBase, sideTags, prefix };
  };

  const emittedOuter = emitLoopGeometry(`${id}_`, built, loop0.reversed, bottom, top, outerOffset.seams, false, tag, input.sideTags);
  const emittedHoles = holeLoops.map(h => emitLoopGeometry(
    `${id}_h${h.index}_`, h.built.segments, h.built.reversed, h.bottom, h.top, h.seams, true, `${tag}.hole${h.index}`, input.holeTags?.[h.index],
  ));

  // Ends exactly on their vertices (the arc's end computed from its angles differs in the last bits).
  const at = new Map(vertices.map(v => [v.id, v.point]));
  for (const e of edges) {
    const cp = e.curve.controlPoints as Point[];
    cp[0] = at.get(e.vertices[0])!;
    cp[cp.length - 1] = at.get(e.vertices[1])!;
  }
  const curveOf = new Map(edges.map(e => [e.id, e.curve]));
  const orient = (uses: Use[], outward: Point) => dot(loopVectorArea(uses.map(u => ({ curve: curveOf.get(u.edge)!, sense: u.sense }))), outward) >= 0 ? uses
    : [...uses].reverse().map(u => ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as Use['sense'] }));
  const senseFor = (surface: Surface, outward: Point): 'forward' | 'reversed' => dot(surfaceNormalAtCentre(surface), outward) >= 0 ? 'forward' : 'reversed';

  const emitSideFaces = (em: ReturnType<typeof emitLoopGeometry>) => {
    const { n, bc, tc, origBuilt, reversed, botSegs, topSegs, seams, isHole, nameBase, sideTags, prefix } = em;
    const authored = (i: number) => reversed ? origBuilt.length - 1 - i : i;
    const names = origBuilt.length > 1
      ? botSegs.map((_, i) => sideTags ? sideName(nameBase, authored(i), sideTags) : `${nameBase}.side${i}`)
      : [`${sideTags ? sideName(nameBase, 0, sideTags) : `${nameBase}.side0`}#1`, `${sideTags ? sideName(nameBase, 0, sideTags) : `${nameBase}.side0`}#2`];
    const outSign = isHole ? -1 : 1;
    const loopOffsetD = isHole ? -d : d;
    for (let i = 0; i < n; i++) {
      const s = botSegs[i], b = bc[i], t = tc[i];
      const tangent = s.kind === 'line'
        ? [(s.end[0] - s.start[0]) / s.length, (s.end[1] - s.start[1]) / s.length]
        : (() => { const a = s.startAngle + s.sweep / 2, k = Math.sign(s.sweep); return [-Math.sin(a) * k, Math.cos(a) * k]; })();
      // Outward points away from material: right of CCW for outer, left of CCW for hole.
      const outward: Point = [outSign * tangent[1], -outSign * tangent[0], 0];
      const seam0 = seams[i], seam1 = seams[(i + 1) % n];
      const hasParabola = seam0.kind === 'parabola' || seam1.kind === 'parabola';

      let surface: Surface;
      if (s.kind === 'line') {
        if (!hasParabola) {
          surface = {
            kind: 'surface', id: `${prefix}f${i}`, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
            controlPoints: [[b.controlPoints[0], t.controlPoints[0]], [b.controlPoints[1], t.controlPoints[1]]],
            weights: [[1, 1], [1, 1]],
          };
        } else {
          // Cover both ends and adjacent parabola midpoints so concave outward parabolas stay inside [0,1]^2.
          const tx = (s.end[0] - s.start[0]) / s.length, ty = (s.end[1] - s.start[1]) / s.length;
          const lx = -ty, ly = tx;
          const ox = s.start[0], oy = s.start[1];
          const uOf = (pt: Point) => (pt[0] - ox) * tx + (pt[1] - oy) * ty;
          const us = [uOf(b.controlPoints[0]), uOf(b.controlPoints[1]), uOf(t.controlPoints[0]), uOf(t.controlPoints[1])];
          if (seam0.kind === 'parabola') us.push(uOf(seam0.mid));
          if (seam1.kind === 'parabola') us.push(uOf(seam1.mid));
          const uMin = Math.min(...us), uMax = Math.max(...us);
          const p00: Point = [ox + uMin * tx, oy + uMin * ty, z0];
          const p01: Point = [ox + uMin * tx + loopOffsetD * lx, oy + uMin * ty + loopOffsetD * ly, z1];
          const p10: Point = [ox + uMax * tx, oy + uMax * ty, z0];
          const p11: Point = [ox + uMax * tx + loopOffsetD * lx, oy + uMax * ty + loopOffsetD * ly, z1];
          surface = {
            kind: 'surface', id: `${prefix}f${i}`, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
            controlPoints: [[p00, p01], [p10, p11]], weights: [[1, 1], [1, 1]],
          };
        }
      } else {
        const tArc = topSegs[i] as Extract<ProfileSegment, { kind: 'arc' }>;
        if (!hasParabola) {
          surface = {
            kind: 'surface', id: `${prefix}f${i}`, degreeU: b.degree, degreeV: 1, knotsU: b.knots, knotsV: [0, 0, 1, 1],
            controlPoints: b.controlPoints.map((p, k) => [p, t.controlPoints[k]]),
            weights: b.weights.map(w => [w, w]),
          };
        } else {
          // Exact right circular cone ruled at constant azimuth over the angular union of bottom and top arcs.
          let envStart: number, envSweep: number;
          if (s.sweep > 0) {
            const lo = Math.min(s.startAngle, tArc.startAngle);
            const hi = Math.max(s.startAngle + s.sweep, tArc.startAngle + tArc.sweep);
            envStart = lo; envSweep = hi - lo;
          } else {
            const hi = Math.max(s.startAngle, tArc.startAngle);
            const lo = Math.min(s.startAngle + s.sweep, tArc.startAngle + tArc.sweep);
            envStart = hi; envSweep = -(hi - lo);
          }
          if (!(Math.abs(envSweep) > 1e-12 && Math.abs(envSweep) < 2 * Math.PI - 1e-9)) {
            fail('the cone patch envelope cannot span the non-tangent arc');
          }
          const envEnd = envStart + envSweep;
          const unitArc = segmentCurve({
            kind: 'arc', center: [0, 0], radius: 1,
            start: [Math.cos(envStart), Math.sin(envStart)],
            end: [Math.cos(envEnd), Math.sin(envEnd)],
            startAngle: envStart, sweep: envSweep, length: Math.abs(envSweep),
          }, 0, `${prefix}cone_ref_${i}`);
          const [cx, cy] = s.center, r0 = s.radius, r1 = tArc.radius;
          surface = {
            kind: 'surface', id: `${prefix}f${i}`, degreeU: unitArc.degree, degreeV: 1, knotsU: unitArc.knots, knotsV: [0, 0, 1, 1],
            controlPoints: unitArc.controlPoints.map(([ux, uy]) => [
              [cx + ux * r0, cy + uy * r0, z0],
              [cx + ux * r1, cy + uy * r1, z1],
            ]),
            weights: unitArc.weights.map(w => [w, w]),
          };
        }
      }

      const uses = orient([
        { edge: `${prefix}be${i}`, sense: 'forward' },
        { edge: `${prefix}se${(i + 1) % n}`, sense: 'forward' },
        { edge: `${prefix}te${i}`, sense: 'reversed' },
        { edge: `${prefix}se${i}`, sense: 'reversed' },
      ], outward);
      const sense = senseFor(surface, outward);
      let analytic: AnalyticSurfaceDescriptor | undefined;
      if (s.kind === 'line') {
        analytic = planeDescriptorFromBilinear(surface, sense);
      } else if (s.kind === 'arc' && topSegs[i].kind === 'arc') {
        const tArc = topSegs[i] as Extract<ProfileSegment, { kind: 'arc' }>, r0 = s.radius, r1 = tArc.radius, dz = z1 - z0;
        const midAngle = s.startAngle + s.sweep / 2;
        const radialOut: 1 | -1 = Math.cos(midAngle) * outward[0] + Math.sin(midAngle) * outward[1] >= 0 ? 1 : -1;
        if (Math.abs(r1 - r0) <= 1e-12 * Math.max(1, r0, r1)) {
          analytic = analyticCylinder([s.center[0], s.center[1], z0], [0, 0, 1], r0, radialOut);
        } else {
          const halfAngle = Math.atan2(Math.abs(r1 - r0), dz);
          if (halfAngle > 0 && halfAngle < Math.PI / 2) {
            analytic = r1 > r0
              ? analyticCone([s.center[0], s.center[1], z0], [0, 0, 1], r0, halfAngle, radialOut)
              : analyticCone([s.center[0], s.center[1], z1], [0, 0, -1], r1, halfAngle, radialOut);
          }
        }
      }
      faces.push({ id: `${prefix}f${i}`, name: names[i], surface, sense, ...(analytic ? { analytic } : {}), loops: [{ kind: 'outer', uses }] });
    }
  };

  emitSideFaces(emittedOuter);
  for (const h of emittedHoles) emitSideFaces(h);

  for (const [z, which, edgeKind] of [[z0, 'bottom', 'be'], [z1, 'top', 'te']] as const) {
    const outerCurves = edgeKind === 'be' ? emittedOuter.bc : emittedOuter.tc;
    const allCurves = [
      ...outerCurves,
      ...emittedHoles.flatMap(h => edgeKind === 'be' ? h.bc : h.tc),
    ];
    const pts = allCurves.flatMap(c => c.controlPoints), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), pad = 1;
    const [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
    const surface: Surface = {
      kind: 'surface', id: `${id}_${which}`, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
      controlPoints: [[[x0, y0, z], [x0, y1, z]], [[x1, y0, z], [x1, y1, z]]], weights: [[1, 1], [1, 1]],
    };
    const outward: Point = [0, 0, which === 'top' ? 1 : -1];
    const inward: Point = [0, 0, which === 'top' ? -1 : 1];
    const outerUses = orient(outerCurves.map((_, i) => ({ edge: `${emittedOuter.prefix}${edgeKind}${i}`, sense: 'forward' as const })), outward);
    const innerLoops = emittedHoles.map(h => {
      const hCurves = edgeKind === 'be' ? h.bc : h.tc;
      return {
        kind: 'inner' as const,
        uses: orient(hCurves.map((_, i) => ({ edge: `${h.prefix}${edgeKind}${i}`, sense: 'forward' as const })), inward),
      };
    });
    faces.push({
      id: `${id}_${which}`, name: `${tag}.${which}`, surface, sense: senseFor(surface, outward),
      analytic: analyticPlane([x0, y0, z], outward),
      loops: [{ kind: 'outer', uses: outerUses }, ...innerLoops],
    });
  }

  if (!vertices.every(v => withinModelingRange(v.point))
    || !edges.every(e => e.curve.controlPoints.every(withinModelingRange))
    || (outerOffset.hasNonTangent || emittedHoles.length > 0) && !faces.every(f => f.surface.controlPoints.every(row => row.every(withinModelingRange)))) {
    fail('the drafted extrusion exceeds the ±10000 mm modeling coordinate range');
  }

  const brep = buildBrep({ source: { family: 'drafted-extrusion', id }, vertices, edges, bodies: [{ id: `${id}_body`, kind: 'solid', shells: [{ id: 's', closed: true, faces }] }] });
  // Edge names from their faces, as for any body.
  const faceName = new Map(brep.faces.map(f => [f.id, f.name!])), loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const byEdge = new Map<string, string[]>(); for (const c of brep.coedges) byEdge.set(c.edge, [...(byEdge.get(c.edge) ?? []), faceName.get(loopFace.get(c.loop)!)!]);
  const base = (e: Brep['edges'][number]) => [...new Set(byEdge.get(e.id))].sort().join('|'), count = new Map<string, number>(), seen = new Map<string, number>();
  for (const e of brep.edges) count.set(base(e), (count.get(base(e)) ?? 0) + 1);
  const named: Brep = { ...brep, edges: brep.edges.map(e => { const b = base(e), k = (seen.get(b) ?? 0) + 1; seen.set(b, k); return { ...e, name: count.get(b)! > 1 ? `${b}#${k}` : b }; }) };
  if (outerOffset.hasNonTangent || emittedHoles.length > 0) {
    const report = checkBrep(named, { strict: true });
    if (!report.valid) fail(`the drafted extrusion is invalid: ${report.issues[0]}`);
  }
  return named;
}
