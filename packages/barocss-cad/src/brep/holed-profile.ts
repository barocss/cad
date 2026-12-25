import { BrepError } from './brep-core.js';
import {
  curveTolerance,
  intersectSegments,
  locateInRegion,
  pointInPolygon,
  ringArea,
  segAt,
  segDistance,
  segStart,
  segmentsApart,
  type CurveSegment2,
  type XY,
} from './curved-arrangement.js';
import type { ProfileLoop, ProfileSegment } from './profile-loop-core.js';
import { evaluateNurbs2, nurbs2Domain, type NurbsCurve2 } from '../nurbs/curves/nurbs-subcurve-2d.js';
import { clamp } from '../core/vec3.js';

const INTERIOR_SAMPLES = [0.2, 0.5, 0.8] as const;

export function curveRingFromProfileSegments(segments: readonly ProfileSegment[]): CurveSegment2[] {
  return segments.map((s): CurveSegment2 => {
    if (s.kind === 'line') return { kind: 'line', a: s.start, b: s.end };
    if (s.kind === 'arc') return { kind: 'arc', c: s.center, r: s.radius, t0: s.startAngle, sweep: s.sweep };
    const nurbs: NurbsCurve2 = { degree: s.degree, knots: s.knots, controlPoints: s.controlPoints, weights: s.weights };
    const [t0, t1] = nurbs2Domain(nurbs);
    return { kind: 'curve', f: (u: number) => evaluateNurbs2(nurbs, u), t0, t1, nurbs };
  });
}

function ringsOverlapAtArc(a: CurveSegment2, b: CurveSegment2, tol: number): boolean {
  if (a.kind !== 'arc' || b.kind !== 'arc') return false;
  if (Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]) > tol || Math.abs(a.r - b.r) > tol) return false;
  for (const u of INTERIOR_SAMPLES) {
    if (segDistance(b, segAt(a, u)) <= tol || segDistance(a, segAt(b, u)) <= tol) return true;
  }
  return false;
}

/** Reject self-intersecting, folded-back, or zero-area 2D profile rings deterministically. */
export function validateSimpleCurveRing(ring: readonly CurveSegment2[], tol: number, context: string): void {
  const n = ring.length;
  if (n === 0 || !(Math.abs(ringArea(ring)) > tol * tol)) {
    throw new BrepError('GEOMETRY', `${context}: profile loop must enclose a nonzero area`);
  }
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    if (n >= 2) {
      const next = ring[(i + 1) % n];
      for (const u of INTERIOR_SAMPLES) {
        if (segDistance(next, segAt(a, u)) <= tol || segDistance(a, segAt(next, u)) <= tol) {
          throw new BrepError('GEOMETRY', `${context}: profile loop folds back or overlaps itself`);
        }
      }
      if (ringsOverlapAtArc(a, next, tol)) {
        throw new BrepError('GEOMETRY', `${context}: profile loop overlaps itself`);
      }
    }
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b = ring[j];
      if ((!segmentsApart(a, b, tol) && intersectSegments(a, b, tol, true).length > 0) || ringsOverlapAtArc(a, b, tol)) {
        throw new BrepError('GEOMETRY', `${context}: profile loop self-intersects`);
      }
    }
  }
}

export interface NestedProfileRegion {
  /** Index in `[outer, ...holes]` (`0` = main outer, `1..m` = `holes[idx - 1]`). */
  readonly outerIndex: number;
  readonly outer: CurveSegment2[];
  /** Indices in `[outer, ...holes]` of direct odd-depth child holes. */
  readonly holeIndices: readonly number[];
  readonly holes: readonly CurveSegment2[][];
  /** Even nesting depth (0 = outermost, 2 = island inside hole, 4 = ...). */
  readonly depth: number;
}

/**
 * Validate and classify an outer CCW profile loop and 0+ inner loops in 2D using even-odd nesting tree
 * classification (outer -> hole -> nested island -> island hole -> ...).
 */
export function classifyNestedProfileLoops(
  outer: ProfileLoop,
  holes: readonly ProfileLoop[],
  context: string,
): { readonly rings: CurveSegment2[][]; readonly regions: NestedProfileRegion[] } {
  const rings = [outer, ...holes].map(l => curveRingFromProfileSegments(l.segments));
  const tol = curveTolerance(rings);
  for (const ring of rings) validateSimpleCurveRing(ring, tol, context);
  for (let i = 0; i < rings.length; i++) {
    for (let j = i + 1; j < rings.length; j++) {
      if (rings[i].some(a => rings[j].some(b =>
        (!segmentsApart(a, b, tol) && intersectSegments(a, b, tol, true).length > 0) || ringsOverlapAtArc(a, b, tol)
      ))) {
        throw new BrepError(
          'GEOMETRY',
          i === 0
            ? `${context}: hole boundaries must not touch or cross the outer boundary`
            : `${context}: hole boundaries must not touch or cross each other`,
        );
      }
      if (i === 0) {
        for (const s of rings[j]) {
          for (const p of [segStart(s), segAt(s, 0.5)]) {
            if (locateInRegion(p, { outer: rings[0], holes: [] }, tol) !== 'in') {
              throw new BrepError('GEOMETRY', `${context}: holes must lie strictly inside the outer profile`);
            }
          }
        }
      }
    }
  }

  const areas = rings.map(r => Math.abs(ringArea(r)));
  const strictlyContains = (containerIdx: number, candidateIdx: number): boolean => {
    if (containerIdx === candidateIdx || !(areas[containerIdx] > areas[candidateIdx])) return false;
    const region = { outer: rings[containerIdx], holes: [] };
    const sampleSeg = rings[candidateIdx][0];
    return locateInRegion(segStart(sampleSeg), region, tol) === 'in'
      && locateInRegion(segAt(sampleSeg, 0.5), region, tol) === 'in';
  };

  const depth = new Array<number>(rings.length).fill(0);
  const parent = new Array<number>(rings.length).fill(-1);
  for (let i = 1; i < rings.length; i++) {
    let d = 0, bestParent = 0, bestArea = areas[0];
    for (let j = 0; j < rings.length; j++) {
      if (j === i || !strictlyContains(j, i)) continue;
      d++;
      if (areas[j] < bestArea) { bestArea = areas[j]; bestParent = j; }
    }
    depth[i] = d;
    parent[i] = bestParent;
  }

  const childHoles = new Map<number, number[]>();
  for (let i = 0; i < rings.length; i++) {
    if (depth[i] % 2 === 0) childHoles.set(i, []);
  }
  for (let i = 1; i < rings.length; i++) {
    if (depth[i] % 2 === 1) {
      const p = parent[i];
      const list = childHoles.get(p);
      if (list) list.push(i);
    }
  }

  const regions: NestedProfileRegion[] = [];
  for (const [outerIndex, holeIndices] of childHoles) {
    holeIndices.sort((a, b) => a - b);
    regions.push({
      outerIndex,
      outer: rings[outerIndex],
      holeIndices,
      holes: holeIndices.map(h => rings[h]),
      depth: depth[outerIndex],
    });
  }
  regions.sort((a, b) => a.depth - b.depth || a.outerIndex - b.outerIndex);
  return { rings, regions };
}

/** Validate an outer CCW profile loop and 0+ inner loops in 2D (simple, strictly contained, pairwise disjoint; nested islands admitted). */
export function validateProfileHoles2D(
  outer: ProfileLoop,
  holes: readonly ProfileLoop[],
  context: string,
): CurveSegment2[][] {
  return classifyNestedProfileLoops(outer, holes, context).rings;
}

function pointSegDistSq2D(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (!(l2 > 0)) return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0, 1);
  const qx = a[0] + t * dx - p[0], qy = a[1] + t * dy - p[1];
  return qx * qx + qy * qy;
}

function orient2D(a: XY, b: XY, c: XY): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentsCrossOrTouch2D(a0: XY, a1: XY, b0: XY, b1: XY, tolSq: number): boolean {
  const maxAx = a0[0] > a1[0] ? a0[0] : a1[0], minAx = a0[0] < a1[0] ? a0[0] : a1[0];
  const maxBx = b0[0] > b1[0] ? b0[0] : b1[0], minBx = b0[0] < b1[0] ? b0[0] : b1[0];
  const tol = Math.sqrt(tolSq);
  if (maxAx + tol < minBx || maxBx + tol < minAx) return false;
  const maxAy = a0[1] > a1[1] ? a0[1] : a1[1], minAy = a0[1] < a1[1] ? a0[1] : a1[1];
  const maxBy = b0[1] > b1[1] ? b0[1] : b1[1], minBy = b0[1] < b1[1] ? b0[1] : b1[1];
  if (maxAy + tol < minBy || maxBy + tol < minAy) return false;
  if (pointSegDistSq2D(a0, b0, b1) <= tolSq || pointSegDistSq2D(a1, b0, b1) <= tolSq
    || pointSegDistSq2D(b0, a0, a1) <= tolSq || pointSegDistSq2D(b1, a0, a1) <= tolSq) return true;
  const o1 = orient2D(a0, a1, b0), o2 = orient2D(a0, a1, b1);
  const o3 = orient2D(b0, b1, a0), o4 = orient2D(b0, b1, a1);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

function polygonSignedArea2D(poly: readonly XY[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum * 0.5;
}

/** Validate an intermediate horizontal loft slice polygon set (outer first CCW, holes expected CW or checked in orientation). */
export function validateLoftSlice2D(
  outerCCW: readonly XY[],
  holesCCW: readonly (readonly XY[])[],
  tol: number,
  context: string,
): void {
  const tolSq = tol * tol;
  const checkSimple = (poly: readonly XY[], label: string) => {
    const n = poly.length;
    if (n < 3 || !(polygonSignedArea2D(poly) > tolSq)) {
      throw new BrepError('GEOMETRY', `${context}: ${label} twists or collapses between sections`);
    }
    for (let i = 0; i < n; i++) {
      const a0 = poly[i], a1 = poly[(i + 1) % n], a2 = poly[(i + 2) % n];
      const dx1 = a1[0] - a0[0], dy1 = a1[1] - a0[1], l1 = Math.hypot(dx1, dy1);
      const dx2 = a2[0] - a1[0], dy2 = a2[1] - a1[1], l2 = Math.hypot(dx2, dy2);
      if (l1 > tol && l2 > tol && (dx1 * dx2 + dy1 * dy2) / (l1 * l2) < -1 + 1e-7) {
        throw new BrepError('GEOMETRY', `${context}: ${label} folds back between sections`);
      }
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (segmentsCrossOrTouch2D(a0, a1, poly[j], poly[(j + 1) % n], tolSq)) {
          throw new BrepError('GEOMETRY', `${context}: ${label} self-intersects between sections`);
        }
      }
    }
  };
  checkSimple(outerCCW, 'outer boundary');
  for (let h = 0; h < holesCCW.length; h++) checkSimple(holesCCW[h], `hole ${h}`);
  const rings = [outerCCW, ...holesCCW];
  for (let i = 0; i < rings.length; i++) {
    const ri = rings[i];
    for (let j = i + 1; j < rings.length; j++) {
      const rj = rings[j];
      for (let a = 0; a < ri.length; a++) {
        const a0 = ri[a], a1 = ri[(a + 1) % ri.length];
        for (let b = 0; b < rj.length; b++) {
          if (segmentsCrossOrTouch2D(a0, a1, rj[b], rj[(b + 1) % rj.length], tolSq)) {
            throw new BrepError(
              'GEOMETRY',
              i === 0
                ? `${context}: hole ${j - 1} touches or crosses the outer boundary between sections`
                : `${context}: holes intersect between sections`,
            );
          }
        }
      }
      if (i === 0) {
        if (!pointInPolygon(rj[0], ri)) {
          throw new BrepError('GEOMETRY', `${context}: hole ${j - 1} moves outside the outer boundary between sections`);
        }
      } else {
        if (pointInPolygon(rj[0], ri) || pointInPolygon(ri[0], rj)) {
          throw new BrepError('GEOMETRY', `${context}: holes nest between sections`);
        }
      }
    }
  }
}
