// Everyday Parametric Sketch Constraints: Symmetry, Midpoint, Pierce & G2 Curvature (#3493).
//
// Bridges high-level CAD sketch constraints onto `@barocss/cad`'s analytic-Jacobian 2D GCS solver:
// - `symmetry`: mirrors two points across a centerline axis,
// - `midpoint`: locks a point to the exact midpoint of a line segment,
// - `pierce`: computes the exact 3D-curve / SketchPlane piercing point (segment, polyline, or 3D circle)
//   and pins the target sketch point to it with explainable refusals for coplanar/parallel/non-hitting curves,
// - `g2-line-spline`, `g2-arc-spline`, `g2-spline-spline`: enforces G1 tangency + G2 equal curvature continuity.
import {
  solveGcs2D,
  type GcsConstraint2,
  type GcsSketch2,
  type GcsSolveOptions2,
  type GcsSolveResult2,
} from '@barocss/cad';
import { yAxisOf, type SketchPlane } from './plane';

export type Vec3 = readonly [number, number, number];
export type Vec2 = readonly [number, number];

export type PierceCurve3D =
  | { readonly kind: 'segment3d'; readonly a: Vec3; readonly b: Vec3 }
  | { readonly kind: 'polyline3d'; readonly points: readonly Vec3[]; readonly closed?: boolean }
  | { readonly kind: 'circle3d'; readonly center: Vec3; readonly normal: Vec3; readonly radius: number };

export interface PiercePointHit {
  /** Piercing point in active sketch-plane local `[u, v]` mm coordinates. */
  readonly local: readonly [number, number];
  /** Piercing point in 3D world `[x, y, z]` mm coordinates. */
  readonly world: readonly [number, number, number];
  /** Curve parameter (`[0, 1]` on a segment, or angle in radians on a 3D circle). */
  readonly parameter: number;
  /** Originating segment index for `polyline3d` curves. */
  readonly segmentIndex?: number;
}

export type PierceRefusalCode =
  | 'COPLANAR'
  | 'PARALLEL_NO_HIT'
  | 'NO_INTERSECTION'
  | 'INVALID_CURVE';

export type PierceEvaluationResult =
  | {
      readonly ok: true;
      readonly hits: readonly PiercePointHit[];
      readonly selected: PiercePointHit;
    }
  | {
      readonly ok: false;
      readonly code: PierceRefusalCode;
      readonly reason: string;
    };

export type EverydayConstraintSpec =
  | {
      readonly id: string;
      readonly kind: 'symmetry';
      readonly pointA: string;
      readonly pointB: string;
      readonly axisLineId: string;
    }
  | {
      readonly id: string;
      readonly kind: 'midpoint';
      readonly pointId: string;
      readonly lineId: string;
    }
  | {
      readonly id: string;
      readonly kind: 'pierce';
      readonly pointId: string;
      readonly curve: PierceCurve3D;
      readonly nearHint?: Vec2;
    }
  | {
      readonly id: string;
      readonly kind: 'g2-line-spline';
      readonly lineId: string;
      readonly splineId: string;
      readonly end: 'start' | 'end';
    }
  | {
      readonly id: string;
      readonly kind: 'g2-arc-spline';
      readonly arcId: string;
      readonly splineId: string;
      readonly end: 'start' | 'end';
      readonly sign?: 1 | -1;
    }
  | {
      readonly id: string;
      readonly kind: 'g2-spline-spline';
      readonly splineA: string;
      readonly endA: 'start' | 'end';
      readonly splineB: string;
      readonly endB: 'start' | 'end';
    };

export interface EverydayConstraintFailure {
  readonly constraintId: string;
  readonly code: PierceRefusalCode;
  readonly reason: string;
}

export type EverydayConstraintSolveResult =
  | {
      readonly ok: true;
      readonly solved: GcsSolveResult2;
      readonly pierceHits: Readonly<Record<string, PiercePointHit>>;
    }
  | {
      readonly ok: false;
      readonly failures: readonly EverydayConstraintFailure[];
      readonly reason: string;
    };

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(v: Vec3, s: number): [number, number, number] {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function cross3(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function len3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function cleanZero(v: number): number {
  return Math.abs(v) < 1e-13 ? 0 : v;
}

function worldToPlaneLocal2(plane: SketchPlane, world: Vec3): [number, number] {
  const yAxis = yAxisOf(plane);
  const d = sub3(world, plane.origin);
  return [cleanZero(dot3(d, plane.xAxis)), cleanZero(dot3(d, yAxis))];
}

function signedPlaneDistance(plane: SketchPlane, world: Vec3): number {
  return dot3(sub3(world, plane.origin), plane.normal);
}

function intersectSegmentWithPlane(
  plane: SketchPlane,
  a: Vec3,
  b: Vec3,
  tolerance: number,
  segmentIndex?: number,
): { readonly hit?: PiercePointHit; readonly status: 'hit' | 'coplanar' | 'parallel' | 'miss' } {
  const zA = signedPlaneDistance(plane, a);
  const zB = signedPlaneDistance(plane, b);
  const dz = zB - zA;

  if (Math.abs(zA) <= tolerance && Math.abs(zB) <= tolerance) {
    return { status: 'coplanar' };
  }
  if (Math.abs(dz) <= tolerance) {
    return { status: 'parallel' };
  }

  const tRaw = -zA / dz;
  if (tRaw < -tolerance || tRaw > 1 + tolerance) {
    return { status: 'miss' };
  }
  const t = Math.max(0, Math.min(1, tRaw));
  const world: [number, number, number] = [
    cleanZero(a[0] + (b[0] - a[0]) * t),
    cleanZero(a[1] + (b[1] - a[1]) * t),
    cleanZero(a[2] + (b[2] - a[2]) * t),
  ];
  return {
    status: 'hit',
    hit: {
      local: worldToPlaneLocal2(plane, world),
      world,
      parameter: t,
      ...(segmentIndex !== undefined ? { segmentIndex } : {}),
    },
  };
}

function intersectCircle3DWithPlane(
  plane: SketchPlane,
  center: Vec3,
  normal: Vec3,
  radius: number,
  tolerance: number,
): PierceEvaluationResult {
  const nLen = len3(normal);
  if (!(nLen > 1e-12) || !(radius > tolerance) || !Number.isFinite(radius)) {
    return {
      ok: false,
      code: 'INVALID_CURVE',
      reason: '3D circle must have a non-zero normal vector and positive finite radius.',
    };
  }
  const n1 = scale3(normal, 1 / nLen);
  const pLen = len3(plane.normal);
  if (!(pLen > 1e-12)) {
    return {
      ok: false,
      code: 'INVALID_CURVE',
      reason: 'Sketch plane normal is degenerate.',
    };
  }
  const n2 = scale3(plane.normal, 1 / pLen);
  const lineDir = cross3(n1, n2);
  const dirLen = len3(lineDir);

  if (dirLen <= 1e-9) {
    const dist = Math.abs(signedPlaneDistance(plane, center));
    if (dist <= tolerance) {
      return {
        ok: false,
        code: 'COPLANAR',
        reason: '3D circle lies coplanar with the sketch plane; use Project Entities instead of Pierce.',
      };
    }
    return {
      ok: false,
      code: 'PARALLEL_NO_HIT',
      reason: '3D circle plane is parallel to the sketch plane and does not pierce it.',
    };
  }

  const uDir = scale3(lineDir, 1 / dirLen);
  const d1 = dot3(n1, center);
  const d2 = dot3(n2, plane.origin);
  const n1DotN2 = dot3(n1, n2);
  const denom = 1 - n1DotN2 * n1DotN2;
  const c1 = (d1 - d2 * n1DotN2) / denom;
  const c2 = (d2 - d1 * n1DotN2) / denom;
  const linePoint = add3(scale3(n1, c1), scale3(n2, c2));

  const tProj = dot3(sub3(center, linePoint), uDir);
  const pClosest = add3(linePoint, scale3(uDir, tProj));
  const offset = sub3(pClosest, center);
  const distSq = dot3(offset, offset);
  const rSq = radius * radius;

  if (distSq > rSq + tolerance * Math.max(1, radius)) {
    return {
      ok: false,
      code: 'NO_INTERSECTION',
      reason: '3D circle does not intersect the active sketch plane.',
    };
  }

  const halfChord = Math.sqrt(Math.max(0, rSq - distSq));
  const refSeed: Vec3 = Math.abs(n1[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const refU = cross3(n1, refSeed);
  const refULen = len3(refU);
  const cU = scale3(refU, 1 / refULen);
  const cV = cross3(n1, cU);

  const candidates: [number, number, number][] =
    halfChord <= tolerance
      ? [pClosest]
      : [
          add3(pClosest, scale3(uDir, -halfChord)),
          add3(pClosest, scale3(uDir, halfChord)),
        ];

  const hits: PiercePointHit[] = candidates.map((w) => {
    const rel = sub3(w, center);
    const angle = Math.atan2(dot3(rel, cV), dot3(rel, cU));
    const world: [number, number, number] = [cleanZero(w[0]), cleanZero(w[1]), cleanZero(w[2])];
    return {
      local: worldToPlaneLocal2(plane, world),
      world,
      parameter: angle,
    };
  });

  return { ok: true, hits, selected: hits[0] };
}

function selectNearestPierceHit(
  hits: readonly PiercePointHit[],
  nearHint?: Vec2,
): PiercePointHit {
  if (!nearHint || hits.length <= 1) return hits[0];
  let best = hits[0];
  let bestDist = Math.hypot(best.local[0] - nearHint[0], best.local[1] - nearHint[1]);
  for (let i = 1; i < hits.length; i++) {
    const d = Math.hypot(hits[i].local[0] - nearHint[0], hits[i].local[1] - nearHint[1]);
    if (d < bestDist) {
      bestDist = d;
      best = hits[i];
    }
  }
  return best;
}

/**
 * Analytically computes all piercing point(s) where an external 3D segment, polyline,
 * or 3D circle pierces the active `SketchPlane`, returning local 2D `[u, v]` coordinates
 * and world 3D coordinates.
 */
export function computePiercePointsOnPlane(
  plane: SketchPlane,
  curve: PierceCurve3D,
  nearHint?: Vec2,
  tolerance = 1e-6,
): PierceEvaluationResult {
  if (curve.kind === 'segment3d') {
    const res = intersectSegmentWithPlane(plane, curve.a, curve.b, tolerance);
    if (res.status === 'hit' && res.hit) {
      return { ok: true, hits: [res.hit], selected: res.hit };
    }
    if (res.status === 'coplanar') {
      return {
        ok: false,
        code: 'COPLANAR',
        reason: '3D segment lies coplanar with the sketch plane; use Project Entities instead of Pierce.',
      };
    }
    if (res.status === 'parallel') {
      return {
        ok: false,
        code: 'PARALLEL_NO_HIT',
        reason: '3D segment is parallel to the sketch plane and never pierces it.',
      };
    }
    return {
      ok: false,
      code: 'NO_INTERSECTION',
      reason: '3D segment does not cross the active sketch plane within its endpoints.',
    };
  }

  if (curve.kind === 'polyline3d') {
    if (!curve.points || curve.points.length < 2) {
      return {
        ok: false,
        code: 'INVALID_CURVE',
        reason: '3D polyline requires at least 2 points.',
      };
    }
    const segCount = curve.closed ? curve.points.length : curve.points.length - 1;
    const hits: PiercePointHit[] = [];
    let coplanarCount = 0;
    for (let i = 0; i < segCount; i++) {
      const a = curve.points[i];
      const b = curve.points[(i + 1) % curve.points.length];
      const res = intersectSegmentWithPlane(plane, a, b, tolerance, i);
      if (res.status === 'coplanar') {
        coplanarCount++;
      } else if (res.status === 'hit' && res.hit) {
        const dup = hits.some(
          (h) => Math.hypot(h.local[0] - res.hit!.local[0], h.local[1] - res.hit!.local[1]) <= tolerance * 10,
        );
        if (!dup) hits.push(res.hit);
      }
    }
    if (hits.length === 0) {
      if (coplanarCount === segCount) {
        return {
          ok: false,
          code: 'COPLANAR',
          reason: '3D polyline lies completely on the sketch plane; use Project Entities instead of Pierce.',
        };
      }
      return {
        ok: false,
        code: 'NO_INTERSECTION',
        reason: '3D polyline does not pierce the active sketch plane.',
      };
    }
    return {
      ok: true,
      hits,
      selected: selectNearestPierceHit(hits, nearHint),
    };
  }

  const circleRes = intersectCircle3DWithPlane(
    plane,
    curve.center,
    curve.normal,
    curve.radius,
    tolerance,
  );
  if (!circleRes.ok) return circleRes;
  return {
    ok: true,
    hits: circleRes.hits,
    selected: selectNearestPierceHit(circleRes.hits, nearHint),
  };
}

/**
 * Exact signed curvature kappa at the `start` (t = 0) or `end` (t = 1)
 * of a 2D cubic Bezier spline defined by control points `[p0, p1, p2, p3]`.
 */
export function cubicBezierEndCurvature(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
  end: 'start' | 'end',
): number {
  if (end === 'start') {
    const d1x = p1[0] - p0[0];
    const d1y = p1[1] - p0[1];
    const d2x = p2[0] - p1[0];
    const d2y = p2[1] - p1[1];
    const l1 = Math.hypot(d1x, d1y);
    if (!(l1 > 1e-12)) return 0;
    return ((2 / 3) * (d1x * d2y - d1y * d2x)) / (l1 * l1 * l1);
  }
  const d1x = p3[0] - p2[0];
  const d1y = p3[1] - p2[1];
  const d2x = p2[0] - p1[0];
  const d2y = p2[1] - p1[1];
  const l1 = Math.hypot(d1x, d1y);
  if (!(l1 > 1e-12)) return 0;
  return ((2 / 3) * (d2x * d1y - d2y * d1x)) / (l1 * l1 * l1);
}

/**
 * Solves a 2D sketch augmented with high-level everyday constraints (`symmetry`, `midpoint`,
 * `pierce`, and `g2-*` curvature continuity) on `@barocss/cad`'s analytic-Jacobian GCS solver.
 */
export function solveEverydayConstraints(
  plane: SketchPlane,
  sketch: GcsSketch2,
  everydayConstraints: readonly EverydayConstraintSpec[],
  options: GcsSolveOptions2 = {},
): EverydayConstraintSolveResult {
  const compiled: GcsConstraint2[] = [...sketch.constraints];
  const pierceHits: Record<string, PiercePointHit> = {};
  const failures: EverydayConstraintFailure[] = [];

  for (const spec of everydayConstraints) {
    if (spec.kind === 'symmetry') {
      compiled.push({
        id: spec.id,
        kind: 'symmetric',
        pointA: spec.pointA,
        pointB: spec.pointB,
        axisLineId: spec.axisLineId,
      });
    } else if (spec.kind === 'midpoint') {
      compiled.push({
        id: spec.id,
        kind: 'midpoint',
        pointId: spec.pointId,
        lineId: spec.lineId,
      });
    } else if (spec.kind === 'pierce') {
      const pierceRes = computePiercePointsOnPlane(plane, spec.curve, spec.nearHint);
      if (!pierceRes.ok) {
        failures.push({
          constraintId: spec.id,
          code: pierceRes.code,
          reason: pierceRes.reason,
        });
      } else {
        pierceHits[spec.id] = pierceRes.selected;
        compiled.push({
          id: spec.id,
          kind: 'fixed',
          pointId: spec.pointId,
          x: pierceRes.selected.local[0],
          y: pierceRes.selected.local[1],
        });
      }
    } else if (spec.kind === 'g2-line-spline') {
      compiled.push({
        id: spec.id,
        kind: 'curvature-line-spline',
        lineId: spec.lineId,
        splineId: spec.splineId,
        end: spec.end,
      });
    } else if (spec.kind === 'g2-arc-spline') {
      compiled.push({
        id: spec.id,
        kind: 'curvature-arc-spline',
        arcId: spec.arcId,
        splineId: spec.splineId,
        end: spec.end,
        ...(spec.sign !== undefined ? { sign: spec.sign } : {}),
      });
    } else {
      compiled.push({
        id: spec.id,
        kind: 'curvature-spline-spline',
        splineA: spec.splineA,
        endA: spec.endA,
        splineB: spec.splineB,
        endB: spec.endB,
      });
    }
  }

  if (failures.length > 0) {
    return {
      ok: false,
      failures,
      reason: failures.map((f) => `${f.constraintId}: ${f.reason}`).join('; '),
    };
  }

  const solved = solveGcs2D({ ...sketch, constraints: compiled }, options);
  return {
    ok: true,
    solved,
    pierceHits,
  };
}
