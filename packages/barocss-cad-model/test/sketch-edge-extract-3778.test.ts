import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCurve, type Curve } from '@barocss/cad';
import { withNode } from '../src/doc/graph';
import { emptyDoc, type ModelNode, type SketchNode, type StudioDoc, type ThinExtrudeCurveInput } from '../src/doc/types';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot, toPartDocument } from '../src/engine/part';
import { isRefusal } from '../src/engine/refusal';
import { extractSketchEdgeChain, sketchEdgeCount, sketchEdgeSelectionMidpoint } from '../src/engine/sketchEdgeExtract';
import { bindSketchLengthNode } from '../src/sketch/driven';

function lineCurve(a: [number, number], b: [number, number]): ThinExtrudeCurveInput {
  return {
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[a[0], a[1], 0], [b[0], b[1], 0]],
    weights: [1, 1],
  };
}

function quadBezierCurve(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  w1 = 1,
): ThinExtrudeCurveInput {
  return {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[p0[0], p0[1], 0], [p1[0], p1[1], 0], [p2[0], p2[1], 0]],
    weights: [1, w1, 1],
  };
}

function toNumericCurve(c: ThinExtrudeCurveInput): Curve {
  return {
    kind: 'curve',
    id: 'test_c',
    degree: c.degree,
    knots: c.knots,
    controlPoints: c.controlPoints.map(p => [Number(p[0]), Number(p[1]), Number(p[2])]),
    weights: c.weights,
  };
}

function totalFaceArea(ev: ReturnType<typeof evaluateDoc>, bodyIdx = 0): number {
  assert.equal(ev.ok, true, `evaluation failed: ${!ev.ok ? JSON.stringify(ev.error) : ''}`);
  if (!ev.ok) return 0;
  return ev.bodies[bodyIdx].mesh.faces.reduce((sum, f) => sum + (f.area ?? 0), 0);
}

function makeDrivenBracketSource(): ModelNode {
  return {
    kind: 'sketch',
    profile: 'loop',
    id: 'n0',
    segments: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [60, 0] },
      { kind: 'line', start: [60, 20] },
      { kind: 'line', start: [20.5, 20] },
      { kind: 'arc', start: [20.5, 37.5], center: [17.5, 37.5], direction: 'ccw' },
      { kind: 'line', start: [17.5, 40.5] },
      { kind: 'line', start: [0, 40.5] },
    ],
    outline: {
      points: [[0, 0], [60, 0], [60, 20], [20.5, 20], [20.5, 37.5], [17.5, 40.5], [0, 40.5]],
      bulges: [0, 0, 0, 0, Math.tan(Math.PI / 8), 0, 0],
      lengths: { 0: 60, 1: 20 },
      radii: { 4: 3 },
      tangents: [4, 5],
      hv: { h: [0, 2, 5], v: [1, 3, 6] },
    },
    sideTags: { outer: ['e1', 'e2', 'e3', 'e4', 'e12', 'e5', 'e6'] },
  };
}

test('#3778-1: profile curve rejects disconnected subsets and T-junctions with CHAIN_TOL = 1e-4', () => {
  const squareCurves: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: true,
    curves: [
      lineCurve([0, 0], [40, 0]),
      lineCurve([40, 0], [40, 20]),
      lineCurve([40, 20], [0, 20]),
      lineCurve([0, 20], [0, 0]),
    ],
  };
  assert.equal(sketchEdgeCount(squareCurves), 4);

  // Opposite disconnected edges [0, 2] MUST refuse
  assert.throws(
    () => extractSketchEdgeChain(squareCurves, [0, 2]),
    err => isRefusal(err, 'VALUE') && /single connected chain/.test(err.message),
  );

  // Gap slightly above CHAIN_TOL (2e-4 > 1e-4) MUST refuse
  const gapped: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: false,
    curves: [
      lineCurve([0, 0], [20, 0]),
      lineCurve([20.0002, 0], [20.0002, 10]),
    ],
  };
  assert.throws(
    () => extractSketchEdgeChain(gapped, [0, 1]),
    err => isRefusal(err, 'VALUE') && /single connected chain/.test(err.message),
  );

  // Gap within CHAIN_TOL (5e-5 <= 1e-4) succeeds
  const withinTol: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: false,
    curves: [
      lineCurve([0, 0], [20, 0]),
      lineCurve([20.00005, 0], [20.00005, 10]),
    ],
  };
  const ok = extractSketchEdgeChain(withinTol, [0, 1]);
  assert.equal(ok.edgeCount, 2);
  assert.deepEqual(ok.orderedIndices, [0, 1]);

  // 3-curve Y-junction sharing origin (0, 0) cannot form a single chain
  const yJunction: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: false,
    curves: [
      lineCurve([0, 0], [10, 0]),
      lineCurve([0, 0], [0, 10]),
      lineCurve([0, 0], [-10, 0]),
    ],
  };
  assert.throws(
    () => extractSketchEdgeChain(yJunction, [0, 1, 2]),
    err => isRefusal(err, 'VALUE') && /single connected chain/.test(err.message),
  );
});

test('#3778-2: profile curve orders wrap-around/reverse subsets and exactly reverses non-uniform rational NURBS curves', () => {
  // Curve 0: (0, 0) -> (20, 0)
  // Curve 1 (non-uniform rational quadratic, authored BACKWARDS (30, 15) -> (20, 0)!):
  //   knots = [2, 2, 2, 3.25, 5, 5, 5], controlPoints = [(30,15), (28,4), (24,1), (20,0)], weights = [1, 1.4, 0.7, 1]
  const c0 = lineCurve([0, 0], [20, 0]);
  const c1Reversed: ThinExtrudeCurveInput = {
    degree: 2,
    knots: [2, 2, 2, 3.25, 5, 5, 5],
    controlPoints: [[30, 15, 0], [28, 4, 0], [24, 1, 0], [20, 0, 0]],
    weights: [1, 1.4, 0.7, 1],
  };
  const c2 = lineCurve([30, 15], [0, 15]);
  const c3 = lineCurve([0, 15], [0, 0]);

  const sk: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: true,
    curves: [c0, c1Reversed, c2, c3],
  };

  // Selecting [0, 1] must reverse c1Reversed so it runs (20, 0) -> (30, 15) with exact mirrored knots & weights!
  const ex01 = extractSketchEdgeChain(sk, [0, 1]);
  assert.equal(ex01.kind, 'open-sketch');
  assert.deepEqual(ex01.orderedIndices, [0, 1]);
  assert.equal(ex01.sketch.profile, 'curve');
  assert.equal(ex01.sketch.closed, false);
  const revC1 = ex01.sketch.curves[1];
  assert.deepEqual(revC1.controlPoints, [[20, 0, 0], [24, 1, 0], [28, 4, 0], [30, 15, 0]]);
  assert.deepEqual(revC1.weights, [1, 0.7, 1.4, 1]);
  assert.deepEqual(revC1.knots, [2, 2, 2, 3.75, 5, 5, 5]);

  // Verify exact geometric reparameterization C_rev(u) === C_orig(uMin + uMax - u) across domain [2, 5]
  const origNum = toNumericCurve(c1Reversed);
  const revNum = toNumericCurve(revC1);
  for (const frac of [0, 0.1, 0.25, 0.4, 0.6, 0.85, 1]) {
    const u = 2 + 3 * frac;
    const pRev = evaluateCurve(revNum, u);
    const pOrig = evaluateCurve(origNum, 7 - u);
    assert.ok(Math.hypot(pRev[0] - pOrig[0], pRev[1] - pOrig[1]) < 1e-11, `reparam mismatch at u=${u}`);
  }

  // Wrap-around [0, 3] must reorder to contiguous [3, 0] ((0,15)->(0,0)->(20,0))
  const exWrap = extractSketchEdgeChain(sk, [0, 3]);
  assert.deepEqual(exWrap.orderedIndices, [3, 0]);
  assert.equal(exWrap.sketch.profile, 'curve');
  assert.equal(exWrap.sketch.closed, false);

  // Reverse input order [3, 2] must reorder to [2, 3]
  const exRevOrder = extractSketchEdgeChain(sk, [3, 2]);
  assert.deepEqual(exRevOrder.orderedIndices, [2, 3]);

  // End-to-end surface-extrude & thin-extrude on wrap-around [0, 3] (lengths 15 + 20 = 35, dist = 10 -> area = 350 mm^2)
  const doc: StudioDoc = withNode(emptyDoc(), sk);
  const surfDoc = withNode(doc, {
    kind: 'surface-extrude',
    version: 1,
    sketch: 0,
    edgeIndices: [0, 3],
    distance: 10,
  });
  const surfEv = evaluateDoc(surfDoc, 0);
  assert.equal(surfEv.ok, true, `curve wrap surface-extrude failed: ${!surfEv.ok ? JSON.stringify(surfEv.error) : ''}`);
  assert.ok(Math.abs(totalFaceArea(surfEv) - 350) < 0.5, `expected area 350, got ${totalFaceArea(surfEv)}`);

  const thinDoc = withNode(doc, {
    kind: 'thin-extrude',
    sketch: 0,
    edgeIndices: [0, 3],
    wallThickness: 2,
    wallSide: 'symmetric',
    endCap: 'miter',
    extent: 'blind',
    height: 10,
  });
  const thinEv = evaluateDoc(thinDoc, 1);
  assert.equal(thinEv.ok, true, `curve wrap thin-extrude failed: ${!thinEv.ok ? JSON.stringify(thinEv.error) : ''}`);
  const thinSnap = partSnapshot(thinDoc);
  assert.equal(checkBrep(thinSnap.outputs[0].brep, { strict: true }).valid, true);
});

test('#3778-3: profile curve detects geometric closed loops even on closed:false sketches (subset, 2-curve lens, single closed curve)', () => {
  // 1. Subset [0, 1, 2] of a closed:false 4-curve sketch forms a closed triangle
  const openWithLoop: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: false,
    curves: [
      lineCurve([0, 0], [20, 0]),
      lineCurve([20, 0], [10, 15]),
      lineCurve([10, 15], [0, 0]),
      lineCurve([20, 0], [35, 0]),
    ],
  };
  const tri = extractSketchEdgeChain(openWithLoop, [2, 0, 1]);
  assert.equal(tri.kind, 'open-sketch');
  assert.equal(tri.sketch.profile, 'curve');
  assert.equal(tri.sketch.closed, true, 'geometrically closed subset of closed:false sketch must set closed: true');

  // 2. 2-curve closed lens (2-vertex curved loop) on closed:false sketch
  const twoCurveLens: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: false,
    curves: [
      quadBezierCurve([0, 0], [10, 8], [20, 0], Math.SQRT1_2),
      quadBezierCurve([0, 0], [10, -8], [20, 0], Math.SQRT1_2), // authored same direction -> must reverse!
    ],
  };
  const lens = extractSketchEdgeChain(twoCurveLens, [0, 1]);
  assert.equal(lens.sketch.profile, 'curve');
  assert.equal(lens.sketch.closed, true, '2-curve curved loop must be detected as geometrically closed');
  assert.deepEqual(lens.sketch.curves[1].controlPoints[0], [20, 0, 0]);
  assert.deepEqual(lens.sketch.curves[1].controlPoints[2], [0, 0, 0]);

  // 3. Single closed NURBS curve on closed:false sketch
  const singleClosed: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: false,
    curves: [{
      degree: 2,
      knots: [0, 0, 0, 0.5, 1, 1, 1],
      controlPoints: [[0, 0, 0], [10, 10, 0], [20, 0, 0], [0, 0, 0]],
      weights: [1, 1, 1, 1],
    }],
  };
  const one = extractSketchEdgeChain(singleClosed, [0]);
  assert.equal(one.sketch.profile, 'curve');
  assert.equal(one.sketch.closed, true);

  // 4. Full closed source curve sketch returns kind: 'full-sketch'
  const fullClosed: SketchNode = {
    kind: 'sketch',
    profile: 'curve',
    closed: true,
    curves: [
      lineCurve([0, 0], [10, 0]),
      lineCurve([10, 0], [10, 10]),
      lineCurve([10, 10], [0, 10]),
      lineCurve([0, 10], [0, 0]),
    ],
  };
  const full = extractSketchEdgeChain(fullClosed, [3, 0, 1, 2]);
  assert.equal(full.kind, 'full-sketch');
  assert.equal(full.sketch.profile, 'curve');
  assert.equal(full.sketch.closed, true);
  assert.deepEqual(full.orderedIndices, [3, 0, 1, 2]);
});

test('#3778-4: driven-sketch resolves 2D constraints via resolveDrivenSketch and achieves full-sketch parity without bogus _edges helper', () => {
  const driven = bindSketchLengthNode(makeDrivenBracketSource(), 'e1', 'Length', { Length: 64 });
  assert.equal(driven.kind, 'driven-sketch');
  assert.equal(driven.seed.outline.lengths![0], 60);

  // 1. Single edge [0] (the Length-driven bottom edge) with Length = 80 MUST use solved coordinates (80 mm, NOT seed 60 mm)!
  const single = extractSketchEdgeChain(driven, [0], { Length: 80 });
  assert.equal(single.kind, 'open-sketch');
  assert.equal(single.sketch.profile, 'loop');
  assert.equal(single.sketch.closed, false);
  const startPt = single.sketch.segments[0].start;
  const endPt = single.sketch.end!;
  const edgeLen = Math.hypot(Number(endPt[0]) - Number(startPt[0]), Number(endPt[1]) - Number(startPt[1]));
  assert.ok(Math.abs(edgeLen - 80) < 1e-6, `expected solved edge length 80 mm, got ${edgeLen}`);

  const mid = sketchEdgeSelectionMidpoint(driven, [0], { Length: 80 });
  assert.ok(Math.abs(mid[0] - 40) < 1e-6 && Math.abs(mid[1]) < 1e-6, `expected midpoint [40, 0], got ${JSON.stringify(mid)}`);

  // End-to-end surface-extrude of edge [0] on driven-sketch with Length = 80, distance = 10 -> exact area 800 mm^2 (NOT 600!)
  const baseDoc: StudioDoc = {
    ...withNode(emptyDoc(), driven),
    parameters: { Length: 80 },
  };
  const singleSurfDoc = withNode(baseDoc, {
    kind: 'surface-extrude',
    version: 1,
    sketch: 0,
    edgeIndices: [0],
    distance: 10,
  });
  const singleSurfEv = evaluateDoc(singleSurfDoc, 0);
  assert.equal(singleSurfEv.ok, true);
  const singleSurfArea = totalFaceArea(singleSurfEv);
  assert.ok(Math.abs(singleSurfArea - 800) < 0.5, `expected solved area 800 mm^2 (not seed 600), got ${singleSurfArea}`);

  // End-to-end thin-extrude of edge [0] on driven-sketch with Length = 80, wallThickness = 2, height = 10, miter cap -> exact volume 1600 mm^3
  const singleThinDoc = withNode(baseDoc, {
    kind: 'thin-extrude',
    sketch: 0,
    edgeIndices: [0],
    wallThickness: 2,
    wallSide: 'symmetric',
    endCap: 'miter',
    extent: 'blind',
    height: 10,
  });
  const singleThinEv = evaluateDoc(singleThinDoc, 1);
  assert.equal(singleThinEv.ok, true);
  assert.ok(singleThinEv.ok && Math.abs(singleThinEv.bodies[0].volume! - 1600) < 1, `expected volume 1600 mm^3, got ${singleThinEv.ok ? singleThinEv.bodies[0].volume : 'err'}`);
  assert.equal(checkBrep(partSnapshot(singleThinDoc).outputs[0].brep, { strict: true }).valid, true);

  // 2. Full edge selection on driven-sketch (in rotated order) MUST classify as kind: 'full-sketch'
  const allIndices = [6, 0, 1, 2, 3, 4, 5];
  const full = extractSketchEdgeChain(driven, allIndices, { Length: 80 });
  assert.equal(full.kind, 'full-sketch', `expected kind: 'full-sketch' for full driven-sketch selection, got ${full.kind}`);
  assert.equal(full.sketch.profile, 'loop');
  assert.equal(full.edgeCount, 7);
  assert.equal(full.sketch.outline?.lengths?.[0], 80);

  // Verify partOf() for full-edge surface-extrude & thin-extrude on driven-sketch emits NO bogus `_edges` helper sketch!
  const fullSurfDoc = withNode(baseDoc, {
    kind: 'surface-extrude',
    version: 1,
    sketch: 0,
    edgeIndices: allIndices,
    distance: 10,
  });
  const surfPart = toPartDocument(fullSurfDoc);
  assert.equal(
    surfPart.features.some(f => f.id.endsWith('_edges')),
    false,
    `full driven-sketch surface-extrude must NOT emit bogus _edges feature (got ${surfPart.features.map(f => f.id).join(', ')})`,
  );
  const fullSurfEv = evaluateDoc(fullSurfDoc, 2);
  assert.equal(fullSurfEv.ok, true);

  const fullThinDoc = withNode(baseDoc, {
    kind: 'thin-extrude',
    sketch: 0,
    edgeIndices: allIndices,
    wallThickness: 2,
    wallSide: 'one-side',
    extent: 'blind',
    height: 10,
  });
  const thinPart = toPartDocument(fullThinDoc);
  assert.equal(
    thinPart.features.some(f => f.id.endsWith('_edges')),
    false,
    `full driven-sketch thin-extrude must NOT emit bogus _edges feature (got ${thinPart.features.map(f => f.id).join(', ')})`,
  );
  const fullThinEv = evaluateDoc(fullThinDoc, 3);
  assert.equal(fullThinEv.ok, true);
  assert.equal(checkBrep(partSnapshot(fullThinDoc).outputs[0].brep, { strict: true }).valid, true);

  // 3. Missing or non-finite parameter on driven-sketch MUST refuse instead of silently falling back to raw seed
  assert.throws(
    () => extractSketchEdgeChain(driven, [0], {}),
    err => isRefusal(err, 'PARAMETER_UNKNOWN'),
  );
  assert.throws(
    () => extractSketchEdgeChain(driven, [0], { Length: Number.NaN }),
    err => isRefusal(err, 'VALUE'),
  );
});

test('#3778-5: malformed and non-finite profile curve inputs refuse cleanly with VALUE', () => {
  const badCurves: ThinExtrudeCurveInput[] = [
    { degree: 0, knots: [0, 1], controlPoints: [[0, 0, 0]], weights: [1] },
    { degree: 1, knots: [0, 0, 1], controlPoints: [[0, 0, 0], [10, 0, 0]], weights: [1, 1] },
    { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [10, 0, 0]], weights: [1, 0] },
    { degree: 1, knots: [0, 1, 0.5, 1], controlPoints: [[0, 0, 0], [10, 0, 0]], weights: [1, 1] },
    { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[Number.NaN, 0, 0], [10, 0, 0]], weights: [1, 1] },
  ];
  for (const c of badCurves) {
    const sk: SketchNode = { kind: 'sketch', profile: 'curve', closed: false, curves: [c] };
    assert.throws(
      () => extractSketchEdgeChain(sk, [0]),
      err => isRefusal(err, 'VALUE'),
    );
  }
});
