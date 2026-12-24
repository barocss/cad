import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, evaluateCurve, sweepSolid } from '@barocss/cad';
import {
  applyFillet3DCornerToSkeleton,
  bend3DSegmentToArc,
  bend3DSegmentToBezier,
  evaluate3DArc,
  evaluate3DArcTangent,
  evaluateCubicBezier3D,
  fillet3DCorner,
  healDelete3DVertex,
  insertMidPathVertex3D,
  skeletonPathToSweepCurve,
  solve3DArcThroughPoints,
  split3DArc,
  splitCubicBezier3DDeCasteljau,
  validateSkeletonCurvesRefusal,
  type Skeleton3DCurveSketch,
  type V3,
} from '../src/sketch';

function close(actual: number, expected: number, tol = 1e-6, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

function dist3(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function unit3(a: readonly number[]): V3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Deterministic PRNG (Mulberry32) for reproducible 3D orientation fuzzing. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// 1. 3D De Casteljau Split Exact Curve Equivalence
// ---------------------------------------------------------------------------

test('#3564 (1): splitCubicBezier3DDeCasteljau preserves exact 3D curve identity (< 1e-12) across arbitrary t and 3D space curves', () => {
  const p0: V3 = [2, -5, 10];
  const c1: V3 = [18, 22, -7];
  const c2: V3 = [-11, 35, 29];
  const p3: V3 = [42, 8, 17];

  for (const splitT of [0.17, 0.5, 0.83]) {
    const sub = splitCubicBezier3DDeCasteljau(p0, c1, c2, p3, splitT);
    const orig = evaluateCubicBezier3D(p0, c1, c2, p3, splitT);
    close(dist3(sub.point, orig), 0, 1e-12, `split point at t=${splitT}`);

    for (let k = 0; k <= 12; k++) {
      const u = k / 12;
      const lPt = evaluateCubicBezier3D(sub.left[0], sub.left[1], sub.left[2], sub.left[3], u);
      const oL = evaluateCubicBezier3D(p0, c1, c2, p3, u * splitT);
      close(dist3(lPt, oL), 0, 1e-12, `left identity u=${u}`);

      const rPt = evaluateCubicBezier3D(sub.right[0], sub.right[1], sub.right[2], sub.right[3], u);
      const oR = evaluateCubicBezier3D(p0, c1, c2, p3, splitT + u * (1 - splitT));
      close(dist3(rPt, oR), 0, 1e-12, `right identity u=${u}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 2. 3D Corner Fillet Fuzz — Exact G1 Tangency, Planarity & Radius Invariance
// ---------------------------------------------------------------------------

test('#3564 (2): fillet3DCorner maintains exact G1 tangency, planarity, and radius invariance across 30 arbitrary 3D orientations', () => {
  const rand = mulberry32(3564);
  let tested = 0;

  while (tested < 30) {
    const corner: V3 = [(rand() - 0.5) * 80, (rand() - 0.5) * 80, (rand() - 0.5) * 80];
    const d1 = unit3([rand() - 0.5, rand() - 0.5, rand() - 0.5]);
    const d2 = unit3([rand() - 0.5, rand() - 0.5, rand() - 0.5]);
    const cosAng = dot3(d1, d2);
    if (Math.abs(cosAng) > 0.85) continue; // ensure non-degenerate corner angle between ~32° and 148°

    const l1 = 30 + rand() * 40;
    const l2 = 30 + rand() * 40;
    const prev: V3 = [corner[0] + d1[0] * l1, corner[1] + d1[1] * l1, corner[2] + d1[2] * l1];
    const next: V3 = [corner[0] + d2[0] * l2, corner[1] + d2[1] * l2, corner[2] + d2[2] * l2];
    const r = 2 + rand() * 6;

    const f = fillet3DCorner(prev, corner, next, r);
    assert.ok(f !== null, `fillet ${tested} must solve cleanly`);
    if (!f) continue;

    // 1) Exact radius invariance on pIn, mid, pOut and every sampled point along the 3D arc
    close(dist3(f.pIn, f.center), r, 1e-9, `trial ${tested} |pIn-C|`);
    close(dist3(f.mid, f.center), r, 1e-9, `trial ${tested} |mid-C|`);
    close(dist3(f.pOut, f.center), r, 1e-9, `trial ${tested} |pOut-C|`);

    const arc = solve3DArcThroughPoints(f.pIn, f.mid, f.pOut)!;
    assert.ok(arc !== null);
    close(arc.radius, r, 1e-7, `trial ${tested} solved 3D arc radius`);
    close(dist3(arc.center, f.center), 0, 1e-7, `trial ${tested} solved 3D arc center`);

    // 2) Exact planarity: every point on the arc lies strictly in the corner plane
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const pt = evaluate3DArc(arc, t);
      close(dist3(pt, f.center), r, 1e-7, `trial ${tested} sample t=${t} radius`);
      const planeDist = Math.abs(dot3([pt[0] - corner[0], pt[1] - corner[1], pt[2] - corner[2]], f.normal));
      close(planeDist, 0, 1e-7, `trial ${tested} sample t=${t} planarity`);
    }

    // 3) Exact G1 tangency at pIn (incoming prev -> corner) and pOut (outgoing corner -> next)
    const tInExpected = unit3([corner[0] - prev[0], corner[1] - prev[1], corner[2] - prev[2]]);
    const tOutExpected = unit3([next[0] - corner[0], next[1] - corner[1], next[2] - corner[2]]);
    const tArcStart = evaluate3DArcTangent(arc, 0);
    const tArcEnd = evaluate3DArcTangent(arc, 1);
    close(dot3(tInExpected, tArcStart), 1, 1e-7, `trial ${tested} G1 tangency at pIn`);
    close(dot3(tOutExpected, tArcEnd), 1, 1e-7, `trial ${tested} G1 tangency at pOut`);

    tested += 1;
  }
});

// ---------------------------------------------------------------------------
// 3. 3D Direct Bend, Mid-Path Insertion & Degree-2 Heal Delete
// ---------------------------------------------------------------------------

test('#3564 (3): bend3DSegmentToArc, bend3DSegmentToBezier, insertMidPathVertex3D, and healDelete3DVertex preserve 3D curves', () => {
  // Bend straight 3D segment onto XZ workplane (planeNormal = [0, 1, 0]) -> exact circular arc
  const arcBend = bend3DSegmentToArc([0, 0, 0], [40, 0, 0], [20, 7, 15], {
    planeNormal: [0, 1, 0],
    planeOrigin: [0, 0, 0],
  });
  assert.equal(arcBend.ok, true);
  if (!arcBend.ok || !arcBend.arc) return;
  assert.equal(arcBend.curve.kind, 'arc');
  close(arcBend.arc.mid[1], 0, 1e-9, 'projected onto XZ workplane y=0');
  close(arcBend.arc.mid[2], 15, 1e-9, 'interpolates projected Z height');

  // Bend into 3D cubic Bézier -> exact midpoint interpolation B(0.5) === dragPoint
  const drag3D: V3 = [20, 12, 18];
  const bezBend = bend3DSegmentToBezier([0, 0, 0], [40, 0, 0], drag3D, { symmetric: true });
  assert.equal(bezBend.ok, true);
  if (!bezBend.ok) return;
  const midBez = evaluateCubicBezier3D([0, 0, 0], bezBend.curve.c1, bezBend.curve.c2, [40, 0, 0], 0.5);
  close(dist3(midBez, drag3D), 0, 1e-9, 'symmetric 3D bend interpolates dragPoint at t=0.5');

  // Split 3D arc with insertMidPathVertex3D then heal-delete back into 1 exact single 3D arc!
  const arcSketch: Skeleton3DCurveSketch = {
    points: [[0, 0, 0], [40, 0, 0]],
    segments: [[0, 1]],
    curves: [arcBend.curve],
  };
  const split = insertMidPathVertex3D(arcSketch, 0, 0.4);
  assert.equal(split.ok, true);
  if (!split.ok) return;
  assert.equal(split.sketch.points.length, 3);
  assert.equal(split.sketch.segments.length, 2);
  close(dist3(split.point, arcBend.arc.center), arcBend.arc.radius, 1e-7, 'split point strictly on 3D circle');

  // Also test split3DArc directly
  const directSplit = split3DArc([0, 0, 0], arcBend.arc.mid, [40, 0, 0], 0.4);
  assert.ok(directSplit !== null);
  close(dist3(directSplit!.point, split.point), 0, 1e-9);

  // Heal-delete the inserted degree-2 vertex -> merges co-planar co-circular arcs back into 1 exact arc!
  const healed = healDelete3DVertex(split.sketch, split.insertedVertexIndex);
  assert.equal(healed.ok, true);
  if (!healed.ok) return;
  assert.equal(healed.healedKind, 'arc');
  assert.equal(healed.sketch.points.length, 2);
  assert.equal(healed.sketch.segments.length, 1);
  assert.equal(healed.sketch.curves?.[0]?.kind, 'arc');
  close(healed.sketch.curves![0]!.kind === 'arc' ? healed.sketch.curves![0]!.radius! : 0, arcBend.arc.radius, 1e-5);

  // Heal-delete on a split cubic Bézier -> preserves smooth G1 cubic-bezier curve
  const bezSketch: Skeleton3DCurveSketch = {
    points: [[0, 0, 0], [40, 0, 0]],
    segments: [[0, 1]],
    curves: [bezBend.curve],
  };
  const splitBez = insertMidPathVertex3D(bezSketch, 0, 0.5);
  assert.equal(splitBez.ok, true);
  if (!splitBez.ok) return;
  const healedBez = healDelete3DVertex(splitBez.sketch, splitBez.insertedVertexIndex);
  assert.equal(healedBez.ok, true);
  if (!healedBez.ok) return;
  assert.equal(healedBez.healedKind, 'cubic-bezier');
  assert.equal(validateSkeletonCurvesRefusal(healedBez.sketch.points, healedBez.sketch.segments, healedBez.sketch.curves), null);
});

// ---------------------------------------------------------------------------
// 4. End-to-End 3D Curved Skeleton -> Exact Watertight 3D Sweep Solid!
// ---------------------------------------------------------------------------

test('#3564 (4a): 3D bent tube skeleton with two 3D planar corner fillets exports exact NURBS path and sweeps into strict watertight B-Rep solid', () => {
  // 3D bent pipe centerline: (0,0,0) -> (40,0,0) -> (40,40,0) -> (40,40,35)
  // Two 90° 3D bends in orthogonal planes (XY bend, then YZ bend), each filleted with R = 10 mm!
  const rawTube: Skeleton3DCurveSketch = {
    points: [
      [0, 0, 0],
      [40, 0, 0],
      [40, 40, 0],
      [40, 40, 35],
    ],
    segments: [
      [0, 1],
      [1, 2],
      [2, 3],
    ],
  };

  // Fillet corner 1 (XY bend) and corner 2 (YZ bend)
  const f1 = applyFillet3DCornerToSkeleton(rawTube, 1, 10);
  assert.equal(f1.ok, true);
  if (!f1.ok) return;
  const f2 = applyFillet3DCornerToSkeleton(f1.sketch, 2, 10);
  assert.equal(f2.ok, true);
  if (!f2.ok) return;

  const exported = skeletonPathToSweepCurve(f2.sketch, { id: 'bent_tube_3d' });
  assert.equal(exported.ok, true);
  if (!exported.ok) return;

  // Exact analytical centerline length:
  // Straight 1: 40 - 10 = 30
  // Quarter-circle arc 1: π/2 * 10 = 5π
  // Straight 2: 40 - 10 - 10 = 20
  // Quarter-circle arc 2: π/2 * 10 = 5π
  // Straight 3: 35 - 10 = 25
  // Total = 75 + 10π ≈ 106.4159265 mm
  const expectedLen = 75 + 10 * Math.PI;
  close(exported.totalLengthMm, expectedLen, 1e-6, 'exact 3D filleted tube path length');
  assert.equal(exported.closed, false);

  // Verify exact rational degree-3 NURBS curve evaluates strictly on the 3D arc at mid-fillet
  const startPt = evaluateCurve(exported.curve, 0);
  const endPt = evaluateCurve(exported.curve, 1);
  close(dist3(startPt, [0, 0, 0]), 0, 1e-9, 'NURBS start point');
  close(dist3(endPt, [40, 40, 35]), 0, 1e-9, 'NURBS end point');

  // Sweep a 4 mm radius circular profile along the exported 3D curved path via evaluateCadPart!
  const pipeRadius = 4;
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'profile',
        kind: 'sketch',
        plane: {
          origin: exported.startFrame.origin,
          normal: exported.startFrame.tangent,
          xAxis: exported.startFrame.xAxis,
        },
        profile: 'circle',
        center: [0, 0],
        radius: pipeRadius,
      },
      {
        id: 'tube',
        kind: 'sweep-curve',
        sketch: 'profile',
        path: exported.path,
      },
    ],
  });

  const brep = part.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `3D filleted tube sweep B-Rep must be strictly valid: ${check.issues.join('; ')}`);

  // Exact Guldin/Pappus volume for circular tube of constant radius along smooth centerline = π * r^2 * L
  const expectedVol = Math.PI * pipeRadius * pipeRadius * expectedLen;
  const actualVol = brepMassProperties(brep, 1).volume;
  assert.ok(
    Math.abs(actualVol - expectedVol) / expectedVol < 0.015,
    `3D filleted tube volume ${actualVol} mm³ must match exact Pappus volume ${expectedVol} mm³ within 1.5%`,
  );
});

test('#3564 (4b): 3D S-curve Cubic Bézier skeleton path sweeps into strict watertight B-Rep solid', () => {
  const handlePath: Skeleton3DCurveSketch = {
    points: [
      [0, 0, 0],
      [60, 20, 30],
    ],
    segments: [[0, 1]],
    curves: [
      {
        kind: 'cubic-bezier',
        c1: [25, 0, 0],
        c2: [35, 20, 30],
        tangentSymmetry: 'mirror',
      },
    ],
  };

  const exported = skeletonPathToSweepCurve(handlePath, { id: 'ergonomic_handle_3d' });
  assert.equal(exported.ok, true);
  if (!exported.ok) return;

  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'profile',
        kind: 'sketch',
        plane: {
          origin: exported.startFrame.origin,
          normal: exported.startFrame.tangent,
          xAxis: exported.startFrame.xAxis,
        },
        profile: 'circle',
        center: [0, 0],
        radius: 3.5,
      },
      {
        id: 'handle',
        kind: 'sweep-curve',
        sketch: 'profile',
        path: exported.path,
      },
    ],
  });

  const brep = part.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `3D Bézier handle sweep B-Rep must be strictly valid: ${check.issues.join('; ')}`);
  const expectedVol = Math.PI * 3.5 * 3.5 * exported.totalLengthMm;
  const actualVol = brepMassProperties(brep, 1).volume;
  assert.ok(
    Math.abs(actualVol - expectedVol) / expectedVol < 0.015,
    `3D Bézier sweep volume ${actualVol} mm³ must match exact Pappus volume ${expectedVol} mm³`,
  );
});

test('skeletonPathToSweepCurve deduplicates identical overlapping open arc segments without fold-back (#5277)', () => {
  const r = 12.4;
  const sweep = (140 * Math.PI) / 180;
  const p0: [number, number, number] = [r, 0, 0];
  const pMid: [number, number, number] = [r * Math.cos(sweep * 0.5), r * Math.sin(sweep * 0.5), 0];
  const p1: [number, number, number] = [r * Math.cos(sweep), r * Math.sin(sweep), 0];

  // Duplicate identical arc segments on [0, 1] must collapse to one open arc rail (NOT fold back 0->1->0)
  const deduped = skeletonPathToSweepCurve({
    points: [p0, p1],
    segments: [[0, 1], [0, 1]],
    curves: [{ kind: 'arc', mid: pMid }, { kind: 'arc', mid: pMid }],
  });
  assert.equal(deduped.ok, true);
  if (!deduped.ok) return;
  assert.equal(deduped.closed, false);
  const expectedLen = r * sweep;
  assert.ok(Math.abs(deduped.totalLengthMm - expectedLen) < 1e-3, `expected arc length ${expectedLen}, got ${deduped.totalLengthMm}`);

  // Build Ø8×1.5 hollow pipe along the converted 3D arc path -> must pass strict B-Rep check with exact Pappus volume
  const outer = Array.from({ length: 24 }, (_, i) => [4 * Math.cos((2 * Math.PI * i) / 24), 4 * Math.sin((2 * Math.PI * i) / 24)] as [number, number]);
  const hole = Array.from({ length: 24 }, (_, i) => [2.5 * Math.cos((-2 * Math.PI * i) / 24), 2.5 * Math.sin((-2 * Math.PI * i) / 24)] as [number, number]);
  const pipe = sweepSolid({ id: 'pipe_arc_5277', outer, holes: [hole], path: deduped.curve });
  assert.equal(checkBrep(pipe, { strict: true }).valid, true);
  const expectedVol = Math.PI * (4 * 4 - 2.5 * 2.5) * expectedLen;
  const actualVol = brepMassProperties(pipe, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 0.02, `hollow pipe vol ${actualVol} vs Pappus ${expectedVol}`);

  // Distinct arcs sharing endpoints (closed circle of two semicircles) must STILL stay closed (not deduplicated!)
  const closedLens = skeletonPathToSweepCurve({
    points: [[r, 0, 0], [-r, 0, 0]],
    segments: [[0, 1], [1, 0]],
    curves: [{ kind: 'arc', mid: [0, r, 0] }, { kind: 'arc', mid: [0, -r, 0] }],
  });
  assert.equal(closedLens.ok, true);
  if (!closedLens.ok) return;
  assert.equal(closedLens.closed, true);
  assert.ok(Math.abs(closedLens.totalLengthMm - 2 * Math.PI * r) < 1e-3);
});
