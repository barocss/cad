import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCornerSmoothingG2,
  applyAnalyticCornerFillet,
  applyVertexCornerRadius,
  arcOf,
  bulgeThrough,
  computeShapeBounds,
  computeVertexCornerHandles,
  createVectorNetwork,
  cubicBezierTightBounds,
  deleteAndHealNetworkVertices,
  evaluateCubicBezier2D,
  evaluateSketchBoolean2D,
  evaluateSketchShapesBoolean2D,
  fitCubicBezierSegments,
  fitCubicBezierToBiarcSegments,
  flipShapeAcrossAxis,
  hitTestSketchShape,
  inferredHV,
  insertMidPathVertexOnSegment,
  joinVectorNetworkSelection,
  outlineStrokeToClosedProfile,
  profileOf,
  promoteCircleToFourArcPolygon,
  rectangleToPolygon,
  rotateShapeAround,
  scaleShapeProportionally,
  scissorSwipeTrimVectorNetwork,
  simplifyPolylineRdp,
  sliceSketchShapes,
  slotToEditablePolygon,
  solveAnalyticCornerFillet,
  splitCubicBezierDeCasteljau,
  translateShape,
  translateVectorNetworkSegments,
  unitAwayTangentAtCorner,
  weldOpenEndpoints,
  type P2,
  type SketchShape,
  type VectorNetwork,
} from '../src/sketch';

type PolygonShape = Extract<SketchShape, { kind: 'polygon' }>;

function close(actual: number, expected: number, tol = 1e-6, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

// ---------------------------------------------------------------------------
// 1. analyticFillet.ts — Pac-Man 270° Line–Arc, Arc–Line, Arc–Arc & Line–Line
// ---------------------------------------------------------------------------

test('#3563 (1a): Pac-Man 270° major-arc Line–Arc & Arc–Line fillet achieves exact G1 tangency with zero cusps and zero bogus G1 handles', () => {
  // 270° CCW cut circle centered at (0,0), R=20:
  // v0 = (0,0) -> straight line to v1 = (R*cos(45°), R*sin(45°))
  // v1 -> 270° CCW arc (sweep = 3π/2, bulge = tan(3π/8) = 1 + sqrt(2)) to v2 = (R*cos(-45°), R*sin(-45°))
  // v2 -> straight line back to v0 = (0,0)
  const R = 20;
  const c45 = R * Math.SQRT1_2;
  const bulge270 = Math.tan((Math.PI * 1.5) / 4); // ~2.41421356
  const pacman: PolygonShape = {
    kind: 'polygon',
    points: [
      [0, 0],
      [c45, c45],
      [c45, -c45],
    ],
    bulges: [0, bulge270, 0],
    closed: true,
    pending: false,
  };

  // Test Line–Arc corner at v1 (idx = 1) with fillet radius r = 3 mm
  const r = 3;
  const res1 = applyAnalyticCornerFillet(pacman, 1, r);
  assert.equal(res1.ok, true, 'Pac-Man Line–Arc fillet must succeed');
  if (!res1.ok) return;

  const sol = res1.solution;
  // 1) Fillet arc has exact radius r = 3 mm
  const filletArc = arcOf(sol.pIn, sol.pOut, sol.filletBulge);
  close(filletArc.radius, r, 1e-5, 'fillet arc radius');
  close(Math.hypot(sol.pIn[0] - sol.center[0], sol.pIn[1] - sol.center[1]), r, 1e-5, '|pIn - Cf|');
  close(Math.hypot(sol.pOut[0] - sol.center[0], sol.pOut[1] - sol.center[1]), r, 1e-5, '|pOut - Cf|');

  // 2) pOut sits strictly on the original R=20 circle and remaining arc keeps exact center (0,0) & R=20
  close(Math.hypot(sol.pOut[0], sol.pOut[1]), R, 1e-5, 'pOut on original circle');
  const remArc = arcOf(sol.pOut, [c45, -c45], sol.remBulge2);
  close(remArc.center[0], 0, 1e-5, 'remaining arc cx');
  close(remArc.center[1], 0, 1e-5, 'remaining arc cy');
  close(remArc.radius, R, 1e-5, 'remaining arc radius');
  assert.ok(remArc.sweep > Math.PI && remArc.sweep < Math.PI * 1.5, 'remaining sweep must remain valid major arc < 270°');

  // 3) Exact G1 tangency at BOTH pIn (line -> fillet) and pOut (fillet -> major arc)
  const sh1 = res1.shape;
  // Vertices are now: [0]=origin, [1]=pIn, [2]=pOut, [3]=(c45, -c45)
  const uLineBack = unitAwayTangentAtCorner(sh1.points[0], sh1.points[1], sh1.bulges![0], 'end')!;
  const uFilletStart = unitAwayTangentAtCorner(sh1.points[1], sh1.points[2], sh1.bulges![1], 'start')!;
  close(uLineBack[0] * uFilletStart[0] + uLineBack[1] * uFilletStart[1], -1, 1e-5, 'G1 at pIn');

  const uFilletEnd = unitAwayTangentAtCorner(sh1.points[1], sh1.points[2], sh1.bulges![1], 'end')!;
  const uRemStart = unitAwayTangentAtCorner(sh1.points[2], sh1.points[3], sh1.bulges![2], 'start')!;
  close(uFilletEnd[0] * uRemStart[0] + uFilletEnd[1] * uRemStart[1], -1, 1e-5, 'G1 at pOut');

  // 4) computeVertexCornerHandles MUST skip the 2 new G1 tangent junctions (idx 1 & 2) and only offer sharp corners (0 & 3)
  const handles = computeVertexCornerHandles(sh1, [0, 1, 2, 3]);
  assert.deepEqual(
    handles.map(h => h.vertexIndex),
    [0, 3],
    'G1 tangent junctions must NOT spawn bogus corner handles',
  );

  // 5) Now fillet the symmetric Arc–Line corner (idx 3) too!
  const res2 = applyAnalyticCornerFillet(sh1, 3, r);
  assert.equal(res2.ok, true, 'Pac-Man Arc–Line fillet must succeed');
  if (!res2.ok) return;
  const finalArc = arcOf(res2.shape.points[2], res2.shape.points[3], res2.shape.bulges![2]);
  close(finalArc.radius, R, 1e-5, 'double-filleted Pac-Man remaining arc radius');
  close(Math.hypot(finalArc.center[0], finalArc.center[1]), 0, 1e-5, 'double-filleted Pac-Man remaining arc center');
});

test('#3563 (1b): Arc–Arc and Line–Line analytic corner fillets solve exact tangency', () => {
  // Lens formed by two circular arcs meeting at (0, 10) and (0, -10)
  // Right arc: (0,-10) -> (0,10) with bulge = 0.4; Left arc: (0,10) -> (0,-10) with bulge = 0.4
  const sol = solveAnalyticCornerFillet([0, -10], [0, 10], [0, -10], 0.4, 0.4, 2.0);
  assert.ok(sol !== null, 'Arc–Arc fillet must produce exact tangent solution');
  if (!sol) return;
  const fArc = arcOf(sol.pIn, sol.pOut, sol.filletBulge);
  close(fArc.radius, 2.0, 1e-5, 'Arc–Arc fillet radius');

  // Batch Line–Line fillet on a 40x20 rectangle
  const rectPoly = rectangleToPolygon({ kind: 'rectangle', a: [0, 0], b: [40, 20] });
  const rounded = applyVertexCornerRadius(rectPoly, [0, 1, 2, 3], 4);
  assert.equal(rounded.ok, true);
  if (!rounded.ok) return;
  assert.equal(rounded.shape.points.length, 8);
  const handles = computeVertexCornerHandles(rounded.shape, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(handles.length, 0, 'All 8 vertices of a fully rounded rect are G1 tangent -> 0 sharp corner handles');
});

// ---------------------------------------------------------------------------
// 2. cubicBezierMath.ts — De Casteljau, Tight Bounds, Biarc Fit & Schneider Fit
// ---------------------------------------------------------------------------

test('#3563 (2): De Casteljau split identity, derivative-root tight bounds, G1 biarcs, and Schneider curve fit', () => {
  const p0: P2 = [0, 0];
  const c1: P2 = [5, 30];
  const c2: P2 = [25, 30];
  const p3: P2 = [30, 0];

  // Exact De Casteljau subdivision identity (< 1e-12)
  for (const splitT of [0.23, 0.5, 0.79]) {
    const sub = splitCubicBezierDeCasteljau(p0, c1, c2, p3, splitT);
    const origAtSplit = evaluateCubicBezier2D(p0, c1, c2, p3, splitT);
    close(sub.point[0], origAtSplit[0], 1e-12);
    close(sub.point[1], origAtSplit[1], 1e-12);
    for (let k = 0; k <= 10; k++) {
      const u = k / 10;
      const lPt = evaluateCubicBezier2D(sub.left[0], sub.left[1], sub.left[2], sub.left[3], u);
      const oL = evaluateCubicBezier2D(p0, c1, c2, p3, u * splitT);
      close(lPt[0], oL[0], 1e-12);
      close(lPt[1], oL[1], 1e-12);
      const rPt = evaluateCubicBezier2D(sub.right[0], sub.right[1], sub.right[2], sub.right[3], u);
      const oR = evaluateCubicBezier2D(p0, c1, c2, p3, splitT + u * (1 - splitT));
      close(rPt[0], oR[0], 1e-12);
      close(rPt[1], oR[1], 1e-12);
    }
  }

  // Exact tight bounds: symmetric cubic arch with c1.y = c2.y = 30 has peak y(0.5) = 3/4 * 30 = 22.5
  const bb = cubicBezierTightBounds(p0, c1, c2, p3);
  close(bb.min[0], 0, 1e-12);
  close(bb.max[0], 30, 1e-12);
  close(bb.min[1], 0, 1e-12);
  close(bb.max[1], 22.5, 1e-12, 'tight cubic maxY strictly tighter than control-point hull 30');

  // Adaptive G1 biarc fitting:
  // 1) Quarter-circle cubic approximation (k = 4/3*(sqrt(2)-1)) fits in <= 4 circular arcs within 0.05 mm!
  const k = (4 / 3) * (Math.SQRT2 - 1);
  const qcBiarcs = fitCubicBezierToBiarcSegments([20, 0], [20, 20 * k], [20 * k, 20], [0, 20], 0.05);
  assert.ok(qcBiarcs.length >= 2 && qcBiarcs.length <= 4, `quarter-circle cubic must fit in <= 4 arcs, got ${qcBiarcs.length}`);
  for (const seg of qcBiarcs) {
    assert.ok(Math.abs(seg.bulge) > 1e-3, 'quarter-circle biarcs must have non-zero arc bulges');
    const a = arcOf(seg.start, seg.end, seg.bulge);
    close(a.radius, 20, 0.08, 'quarter-circle biarc radius');
  }
  // 2) Steep S-curve fits within exact maxDevMm <= 0.05 mm
  const sBiarcs = fitCubicBezierToBiarcSegments([0, 0], [10, 25], [20, -25], [30, 0], 0.05);
  assert.ok(sBiarcs.length >= 2 && sBiarcs.length <= 24, `expected bounded S-curve biarc chain, got ${sBiarcs.length}`);
  assert.ok(sBiarcs.some(s => Math.abs(s.bulge) > 1e-3), 'biarcs must use real circular arc bulges');
  close(sBiarcs[0].start[0], 0, 1e-9);
  close(sBiarcs[sBiarcs.length - 1].end[0], 30, 1e-9);

  // RDP simplification + Schneider cubic fitting with Newton-Raphson on a dense 80-point sine wave
  const denseWave: P2[] = [];
  for (let i = 0; i <= 80; i++) {
    const x = (i / 80) * 60;
    const y = Math.sin((i / 80) * Math.PI * 2) * 12;
    denseWave.push([x, y]);
  }
  const rdp = simplifyPolylineRdp(denseWave, 0.5);
  assert.ok(rdp.length < denseWave.length / 2, 'RDP must substantially reduce dense polyline');
  close(rdp[0][0], denseWave[0][0], 1e-9);
  close(rdp[rdp.length - 1][0], denseWave[denseWave.length - 1][0], 1e-9);

  const tolMm = 0.35;
  const fitted = fitCubicBezierSegments(denseWave, tolMm);
  assert.ok(fitted.length >= 2 && fitted.length <= 8, `expected compact Schneider fit, got ${fitted.length}`);
  // Measure exact max Hausdorff error from every raw point to the fitted cubic curves
  let maxErr = 0;
  for (const pt of denseWave) {
    let best = Infinity;
    for (const seg of fitted) {
      let prev = evaluateCubicBezier2D(seg.p0, seg.c1, seg.c2, seg.p3, 0);
      for (let k = 1; k <= 60; k++) {
        const cur = evaluateCubicBezier2D(seg.p0, seg.c1, seg.c2, seg.p3, k / 60);
        const dx = cur[0] - prev[0];
        const dy = cur[1] - prev[1];
        const len2 = dx * dx + dy * dy;
        const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((pt[0] - prev[0]) * dx + (pt[1] - prev[1]) * dy) / len2)) : 0;
        const d = Math.hypot(pt[0] - (prev[0] + dx * t), pt[1] - (prev[1] + dy * t));
        if (d < best) best = d;
        prev = cur;
      }
    }
    if (best > maxErr) maxErr = best;
  }
  assert.ok(maxErr <= tolMm, `Schneider fitted curve error ${maxErr} mm exceeded tolerance ${tolMm} mm`);
});

// ---------------------------------------------------------------------------
// 3. cornerSmoothingG2.ts — 20× Repeated Scrubs BBox Invariance (< 0.01 mm)
// ---------------------------------------------------------------------------

test('#3563 (3): G2 corner smoothing guarantees < 0.01 mm BBox drift across 20+ repeated scrubs and zero overshoot', () => {
  const rect: SketchShape = { kind: 'rectangle', a: [10, 5], b: [70, 45] }; // 60 x 40
  const baseBounds = computeShapeBounds(rect)!;

  let cur: SketchShape = rect;
  const schedule: readonly [number, number][] = [
    [6, 60], [8, 100], [10, 80], [4, 0], [12, 60],
    [3, 30], [9, 95], [5, 50], [11, 70], [6, 0],
    [7, 45], [10, 100], [2, 20], [8, 60], [12, 85],
    [4, 40], [9, 75], [6, 100], [5, 60], [8, 60],
    [0, 60], [8, 60],
  ];

  for (let step = 0; step < schedule.length; step++) {
    const [r, smooth] = schedule[step];
    const res = applyCornerSmoothingG2(cur, r, smooth);
    assert.equal(res.ok, true, `step ${step} (R=${r}, s=${smooth}%) must succeed`);
    if (!res.ok) return;
    cur = res.shape;

    const bb = computeShapeBounds(cur)!;
    // Strict convex-hull clamp -> 0.00 mm overshoot outside [10..70, 5..45]
    assert.ok(bb.minX >= baseBounds.minX - 1e-6, `step ${step} minX overshoot: ${bb.minX}`);
    assert.ok(bb.maxX <= baseBounds.maxX + 1e-6, `step ${step} maxX overshoot: ${bb.maxX}`);
    assert.ok(bb.minY >= baseBounds.minY - 1e-6, `step ${step} minY overshoot: ${bb.minY}`);
    assert.ok(bb.maxY <= baseBounds.maxY + 1e-6, `step ${step} maxY overshoot: ${bb.maxY}`);
    // Drift across 20+ repeated scrubs MUST be < 0.01 mm!
    assert.ok(Math.abs(bb.width - baseBounds.width) < 0.01, `step ${step} width drift: ${bb.width}`);
    assert.ok(Math.abs(bb.height - baseBounds.height) < 0.01, `step ${step} height drift: ${bb.height}`);
  }

  // Final G2 squircle must produce a valid closed CAD sketch profile
  const prof = profileOf([cur]);
  assert.ok(prof && !('error' in prof), 'G2 squircle must export as a valid closed sketch profile');
});

// ---------------------------------------------------------------------------
// 4. outlineStroke.ts — Exact Analytic Single Arc = 4 Vertices & 4 Arcs
// ---------------------------------------------------------------------------

test('#3563 (4): Exact analytic outlineStrokeToClosedProfile produces 4 vertices & 4 arcs for single open arc with zero faceting', () => {
  // 90° CCW quarter circle centered at (0,0), R = 20: (20,0) -> (0,20), bulge = tan(π/8)
  const b = Math.tan(Math.PI / 8);
  const openArc: PolygonShape = {
    kind: 'polygon',
    points: [[20, 0], [0, 20]],
    bulges: [b],
    closed: false,
    pending: false,
  };

  const res = outlineStrokeToClosedProfile(openArc, { thicknessMm: 4, cap: 'round', join: 'round' });
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(res.shape.closed, true);
  assert.equal(res.shape.points.length, 4, 'single open arc + round caps MUST produce exactly 4 vertices');
  assert.equal(res.shape.bulges?.length, 4, 'single open arc + round caps MUST produce exactly 4 bulges');
  close(res.shape.bulges![0], b, 1e-9, 'outer arc bulge');
  close(res.shape.bulges![1], 1, 1e-9, 'end round cap bulge');
  close(res.shape.bulges![2], -b, 1e-9, 'inner reversed arc bulge');
  close(res.shape.bulges![3], 1, 1e-9, 'start round cap bulge');

  // Verify exact concentric radii R + halfW = 22 and R - halfW = 18
  const outerArc = arcOf(res.shape.points[0], res.shape.points[1], res.shape.bulges![0]);
  const innerArc = arcOf(res.shape.points[2], res.shape.points[3], res.shape.bulges![2]);
  close(outerArc.center[0], 0, 1e-7);
  close(outerArc.center[1], 0, 1e-7);
  close(outerArc.radius, 22, 1e-7, 'outer concentric radius R + t/2');
  close(innerArc.center[0], 0, 1e-7);
  close(innerArc.center[1], 0, 1e-7);
  close(innerArc.radius, 18, 1e-7, 'inner concentric radius R - t/2');

  // Exact analytical area = 0.25 * π * (22^2 - 18^2) + π * 2^2 = 40π + 4π = 44π
  close(res.areaMm2, 44 * Math.PI, 1e-6, 'exact analytical outlined arc area');

  // Open Cubic Bézier outlines via smooth biarcs (preserving arc bulges, zero straight faceting)
  const openBez: SketchShape = {
    kind: 'bezier',
    poles: [[0, 0], [10, 20], [30, 20], [40, 0]],
  };
  const bezOut = outlineStrokeToClosedProfile(openBez, { thicknessMm: 3, cap: 'round', join: 'round' });
  assert.equal(bezOut.ok, true);
  if (!bezOut.ok) return;
  assert.ok((bezOut.shape.bulges ?? []).filter(v => Math.abs(v) > 1e-3).length >= 4, 'outlined Bézier must contain real arc bulges');
  assert.ok(bezOut.areaMm2 > 100);
});

// ---------------------------------------------------------------------------
// 5. shapeBounds2d.ts — Cardinal Arc BBox, Slot Promotion & Analytic Transforms
// ---------------------------------------------------------------------------

test('#3563 (5): Exact cardinal arc & Polygon.beziers BBox, slotToEditablePolygon, hitTest, and analytic transforms', () => {
  // 270° major arc centered at (0,0), R=20 from 45° CCW to 315° crosses 90° (0,20), 180° (-20,0), 270° (0,-20)
  const c45 = 20 * Math.SQRT1_2;
  const arc270: PolygonShape = {
    kind: 'polygon',
    points: [[c45, c45], [c45, -c45]],
    bulges: [Math.tan((Math.PI * 1.5) / 4)],
    closed: false,
  };
  const arcBox = computeShapeBounds(arc270)!;
  close(arcBox.minX, -20, 1e-9, 'cardinal west extremum');
  close(arcBox.maxX, c45, 1e-9, 'endpoint east extremum');
  close(arcBox.minY, -20, 1e-9, 'cardinal south extremum');
  close(arcBox.maxY, 20, 1e-9, 'cardinal north extremum');

  // Polygon with exact cubic Bézier edge
  const bezPoly: PolygonShape = {
    kind: 'polygon',
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
    bulges: [0, 0, 0, 0],
    beziers: [null, null, { cp1: [20, 22], cp2: [0, 22] }, null],
    closed: true,
  };
  const bezPolyBox = computeShapeBounds(bezPoly)!;
  // Peak of cubic y(t) with y0=10, y1=22, y2=22, y3=10 at t=0.5 is 10 + 0.75*(22-10) = 19
  close(bezPolyBox.maxY, 19, 1e-9, 'Polygon.beziers tight derivative-root maxY');

  // slotToEditablePolygon: exact 4 CCW vertices with bulges [0, 1, 0, 1]
  const slot: Extract<SketchShape, { kind: 'slot' }> = { kind: 'slot', a: [0, 0], b: [30, 0], r: 5 };
  const slotPoly = slotToEditablePolygon(slot);
  assert.equal(slotPoly.points.length, 4);
  assert.deepEqual(slotPoly.bulges, [0, 1, 0, 1]);
  assert.equal(slotPoly.closed, true);
  const slotBox = computeShapeBounds(slot)!;
  const slotPolyBox = computeShapeBounds(slotPoly)!;
  close(slotPolyBox.minX, slotBox.minX, 1e-9);
  close(slotPolyBox.maxX, slotBox.maxX, 1e-9);
  close(slotPolyBox.minY, slotBox.minY, 1e-9);
  close(slotPolyBox.maxY, slotBox.maxY, 1e-9);

  // promoteCircleToFourArcPolygon & hitTestSketchShape
  const circle: Extract<SketchShape, { kind: 'circle' }> = { kind: 'circle', c: [10, 10], r: 8 };
  const circle4 = promoteCircleToFourArcPolygon(circle);
  assert.equal(circle4.points.length, 4);
  const c4Box = computeShapeBounds(circle4)!;
  close(c4Box.width, 16, 1e-9);
  close(c4Box.height, 16, 1e-9);
  assert.equal(hitTestSketchShape([circle, slotPoly], [10, 10], 1), 0);
  assert.equal(hitTestSketchShape([circle, slotPoly], [33, 0], 1), 1);

  // Analytic translate / scaleProportionally / rotate / flip preserve parametric definitions
  const moved = translateShape(circle, 5, -3) as Extract<SketchShape, { kind: 'circle' }>;
  assert.deepEqual(moved.c, [15, 7]);
  const scaled = scaleShapeProportionally(slot, 2, [0, 0]) as Extract<SketchShape, { kind: 'slot' }>;
  assert.equal(scaled.kind, 'slot');
  close(scaled.r, 10, 1e-9);
  close(scaled.b[0], 60, 1e-9);
  const rotated = rotateShapeAround(slot, [0, 0], 90) as Extract<SketchShape, { kind: 'slot' }>;
  close(rotated.b[0], 0, 1e-9);
  close(rotated.b[1], 30, 1e-9);
  const flipped = flipShapeAcrossAxis(slotPoly, 'horizontal', [15, 0]) as PolygonShape;
  assert.deepEqual(flipped.bulges, [0, -1, 0, -1]);
});

// ---------------------------------------------------------------------------
// 6. vectorNetworkOps.ts — Topological Ops & < 0.05 mm² Boolean Sliver Filter
// ---------------------------------------------------------------------------

test('#3563 (6): VectorNetwork topological ops (insert, weld, join, heal-delete, translate, scissor trim & sliver-filtered 2D Boolean)', () => {
  // 1) insertMidPathVertexOnSegment on arc & bezier
  const curveNet: VectorNetwork = {
    vertices: [
      { id: 'v1', x: 10, y: 0 },
      { id: 'v2', x: 0, y: 10 },
      { id: 'v3', x: 30, y: 0 },
    ],
    edges: [
      { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'arc', bulge: Math.tan(Math.PI / 8) },
      { id: 'e2', startVertexId: 'v2', endVertexId: 'v3', kind: 'bezier', cp1: [10, 20], cp2: [20, 20] },
    ],
  };

  const splitArc = insertMidPathVertexOnSegment(curveNet, 'e1', 0.5);
  assert.equal(splitArc.ok, true);
  if (!splitArc.ok) return;
  close(Math.hypot(splitArc.point[0], splitArc.point[1]), 10, 1e-9, 'split point strictly on R=10 circle');

  const splitBez = insertMidPathVertexOnSegment(splitArc.network, 'e2', 0.4);
  assert.equal(splitBez.ok, true);
  if (!splitBez.ok) return;
  const expectedPt = evaluateCubicBezier2D([0, 10], [10, 20], [20, 20], [30, 0], 0.4);
  close(splitBez.point[0], expectedPt[0], 1e-9);
  close(splitBez.point[1], expectedPt[1], 1e-9);

  // 2) deleteAndHealNetworkVertices on co-circular split arc merges cleanly back into 1 exact single arc!
  const healedArc = deleteAndHealNetworkVertices(splitArc.network, [splitArc.insertedVertexId]);
  assert.equal(healedArc.ok, true);
  if (!healedArc.ok) return;
  const mergedArcEdge = healedArc.network.edges.find(e => e.id === healedArc.createdEdgeIds[0])!;
  assert.equal(mergedArcEdge.kind, 'arc', 'healing a co-circular arc vertex must restore a single exact arc');
  close(mergedArcEdge.bulge!, Math.tan(Math.PI / 8), 1e-6);

  // 3) weldOpenEndpoints & joinVectorNetworkSelection (G1 smooth join)
  const twoChains: VectorNetwork = {
    vertices: [
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: 10, y: 0 },
      { id: 'v3', x: 20, y: 10 },
      { id: 'v4', x: 30, y: 10 },
    ],
    edges: [
      { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
      { id: 'e2', startVertexId: 'v3', endVertexId: 'v4', kind: 'line' },
    ],
  };
  const joinedSmooth = joinVectorNetworkSelection(twoChains, { vertexIds: ['v2', 'v3'], smooth: true });
  assert.equal(joinedSmooth.ok, true);
  if (!joinedSmooth.ok) return;
  assert.equal(joinedSmooth.joinedKind, 'bezier');
  const bridge = joinedSmooth.network.edges.find(e => e.id === joinedSmooth.createdEdgeId)!;
  assert.equal(bridge.kind, 'bezier');
  // Outward tangent from v2 is (+1, 0), outward tangent from v3 is (-1, 0)
  assert.ok(bridge.cp1![0] > 10 && Math.abs(bridge.cp1![1] - 0) < 1e-9, 'G1 tangent leaving v2 along +x');
  assert.ok(bridge.cp2![0] < 20 && Math.abs(bridge.cp2![1] - 10) < 1e-9, 'G1 tangent leaving v3 along -x');

  const welded = weldOpenEndpoints(
    {
      vertices: [
        { id: 'v1', x: 0, y: 0 },
        { id: 'v2', x: 10, y: 0 },
        { id: 'v3', x: 10.2, y: 0 },
        { id: 'v4', x: 10, y: 10 },
      ],
      edges: [
        { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
        { id: 'e2', startVertexId: 'v3', endVertexId: 'v4', kind: 'line' },
      ],
    },
    'v3',
    'v2',
  );
  assert.equal(welded.ok, true);
  if (!welded.ok) return;
  assert.equal(welded.network.vertices.length, 3);

  // 4) translateVectorNetworkSegments (rigidly shifts segment endpoints & bezier controls)
  const translated = translateVectorNetworkSegments(joinedSmooth.network, [bridge.id], 0, 5);
  assert.equal(translated.ok, true);
  if (!translated.ok) return;
  const movedV2 = translated.network.vertices.find(v => v.id === 'v2')!;
  const movedBridge = translated.network.edges.find(e => e.id === bridge.id)!;
  close(movedV2.y, 5, 1e-9);
  close(movedBridge.cp1![1], 5, 1e-9);
  close(movedBridge.cp2![1], 15, 1e-9);

  // 5) scissorSwipeTrimVectorNetwork
  const boxNet = createVectorNetwork({
    vertices: [
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: 20, y: 0 },
      { id: 'v3', x: 20, y: 20 },
      { id: 'v4', x: 0, y: 20 },
    ],
    edges: [
      { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
      { id: 'e2', startVertexId: 'v2', endVertexId: 'v3', kind: 'line' },
      { id: 'e3', startVertexId: 'v3', endVertexId: 'v4', kind: 'line' },
      { id: 'e4', startVertexId: 'v4', endVertexId: 'v1', kind: 'line' },
    ],
  });
  const trimmed = scissorSwipeTrimVectorNetwork(boxNet, [[10, -5], [10, 25]]);
  assert.equal(trimmed.ok, true);
  if (!trimmed.ok) return;
  assert.deepEqual([...trimmed.trimmedEdgeIds].sort(), ['e1', 'e3']);
  assert.equal(trimmed.network.edges.length, 2);

  // 6) 2D Sketch Boolean < 0.05 mm² sliver filter
  const sq1: SketchShape = { kind: 'rectangle', a: [0, 0], b: [10, 10] };
  const tinyOverlapSq: SketchShape = { kind: 'rectangle', a: [9.996, 0], b: [20, 10] }; // overlap = 0.004 * 10 = 0.04 mm² < 0.05 mm²
  const sliverFiltered = evaluateSketchShapesBoolean2D([sq1, tinyOverlapSq], 'intersect');
  assert.equal(sliverFiltered.regions.length, 0, 'intersection sliver 0.04 mm² < 0.05 mm² must be filtered out');

  // Explicit minRegionAreaMm2 = 0 keeps the tiny overlap if requested
  const rawTiny = evaluateSketchBoolean2D(
    [
      { id: 'a', kind: 'shapes', shapes: [sq1] },
      { id: 'b', kind: 'shapes', shapes: [tinyOverlapSq] },
    ],
    'intersect',
    undefined,
    0,
  );
  assert.equal(rawTiny.regions.length, 1);
  close(rawTiny.area, 0.04, 1e-3);

  // Normal overlap (10 x 5 = 50 mm²) passes cleanly
  const normalSq: SketchShape = { kind: 'rectangle', a: [5, 0], b: [15, 10] };
  const normalInt = evaluateSketchShapesBoolean2D([sq1, normalSq], 'intersect');
  assert.equal(normalInt.regions.length, 1);
  close(normalInt.area, 50, 1e-2);
});

// ---------------------------------------------------------------------------
// 7. sliceSketchShapes — 1-Click Arc-Preserving 2D Slice (#142 / #3563)
// ---------------------------------------------------------------------------

test('#3563 (7): sliceSketchShapes splits a Slot with an open circular Arc into 2 exact arc-preserving Polygons (pruning outer tails) and 2 overlapping rects into 3 pieces', () => {
  // Vertical pill / Slot: centerline (0,-20) -> (0,20), R = 10 -> total width 20, height 60
  // Exact area = 40 * 20 + π * 10^2 = 800 + 100π ≈ 1114.159 mm²
  const pill: SketchShape = { kind: 'slot', a: [0, -20], b: [0, 20], r: 10 };
  const expectedPillArea = 40 * 20 + Math.PI * 100;

  // Open circular arc crossing completely through the pill horizontally with protruding tails at x = ±25
  const cutterArc: SketchShape = {
    kind: 'polygon',
    points: [[-25, 0], [25, 0]],
    bulges: [0.25], // smooth curved circular arc crossing x ∈ [-10, 10]
    closed: false,
    pending: false,
  };

  const sliced = sliceSketchShapes([pill, cutterArc]);
  assert.equal(sliced.ok, true, 'pill + crossing open arc must slice cleanly');
  if (!sliced.ok) return;

  assert.equal(sliced.shapes.length, 2, 'must split pill into exactly 2 independent closed Polygons');
  close(sliced.totalAreaMm2, expectedPillArea, 0.1, 'area(top) + area(bottom) == area(pill)');

  for (let i = 0; i < sliced.shapes.length; i++) {
    const piece = sliced.shapes[i];
    assert.equal(piece.closed, true);
    assert.ok(
      (piece.bulges ?? []).filter(b => Math.abs(b) > 1e-3).length >= 2,
      `piece ${i} must preserve exact circular arc bulges (semicircular endcap + curved cut)`,
    );
    // Outer tails at x = ±25 MUST be pruned cleanly (all vertices strictly within x ∈ [-10.01, 10.01])
    const bb = computeShapeBounds(piece)!;
    assert.ok(bb.minX >= -10.05 && bb.maxX <= 10.05, `piece ${i} outer tails must be pruned (got x=[${bb.minX}, ${bb.maxX}])`);
    // Each piece must be a valid extrudable closed CAD profile
    const prof = profileOf([piece]);
    assert.ok(prof && !('error' in prof), `piece ${i} must export cleanly via profileOf`);
  }

  // 2 overlapping rectangles -> 3 independent pieces (left-only, overlap, right-only)
  const rA: SketchShape = { kind: 'rectangle', a: [0, 0], b: [20, 20] };
  const rB: SketchShape = { kind: 'rectangle', a: [10, 0], b: [30, 20] };
  const slicedRects = sliceSketchShapes([rA, rB]);
  assert.equal(slicedRects.ok, true);
  if (!slicedRects.ok) return;
  assert.equal(slicedRects.shapes.length, 3, '2 overlapping rectangles must slice into 3 pieces');
  close(slicedRects.totalAreaMm2, 600, 1e-2, 'union area of 3 sliced pieces');
});

test('#5352 evaluateSketchShapesBoolean2D drops operands with NaN/non-finite Bézier control points or arc bulges instead of degrading to straight lines', () => {
  const rect = (x: number, y: number, w: number, h: number): SketchShape => ({
    kind: 'polygon',
    points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
    closed: true,
  });

  // 1) Corrupted 2-vertex cubic Bézier lens (cp1: [NaN, 5]) must be dropped, not degraded to a line
  const badBezierLens: SketchShape = {
    kind: 'polygon',
    points: [[0, 0], [10, 0]],
    closed: true,
    beziers: [
      { cp1: [Number.NaN, 5], cp2: [8, 5] },
      { cp1: [8, -5], cp2: [2, -5] },
    ],
  };
  const unionBez = evaluateSketchShapesBoolean2D([badBezierLens, rect(0, 0, 10, 10)], 'union');
  assert.equal(unionBez.regions.length, 1);
  close(unionBez.area, 100, 1e-3, 'union must only keep valid 10x10 rect (area=100), dropping corrupted Bézier lens');
  const intersectBez = evaluateSketchShapesBoolean2D([badBezierLens, rect(0, 0, 10, 10)], 'intersect');
  assert.equal(intersectBez.regions.length, 0);
  assert.equal(intersectBez.area, 0);

  // 2) Corrupted polygon with NaN / Infinity arc bulge must be dropped, not silently treated as 0 (straight line)
  for (const badBulge of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const badArcPoly: SketchShape = {
      kind: 'polygon',
      points: [[0, 0], [10, 0], [10, 10], [0, 10]],
      closed: true,
      bulges: [badBulge, 0, 0, 0],
    };
    const unionArc = evaluateSketchShapesBoolean2D([badArcPoly, rect(5, 5, 10, 10)], 'union');
    assert.equal(unionArc.regions.length, 1);
    close(unionArc.area, 100, 1e-3, `union must drop polygon with bulge=${String(badBulge)} and keep only valid 10x10 rect`);
  }

  // 3) Corrupted VectorNetwork arc edge with NaN bulge must not degrade to a straight line
  const badNet: VectorNetwork = {
    vertices: [
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: 10, y: 0 },
      { id: 'v3', x: 10, y: 10 },
      { id: 'v4', x: 0, y: 10 },
    ],
    edges: [
      { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'arc', bulge: Number.NaN },
      { id: 'e2', startVertexId: 'v2', endVertexId: 'v3', kind: 'line' },
      { id: 'e3', startVertexId: 'v3', endVertexId: 'v4', kind: 'line' },
      { id: 'e4', startVertexId: 'v4', endVertexId: 'v1', kind: 'line' },
    ],
  };
  const netUnion = evaluateSketchBoolean2D(
    [
      { id: 'bad', kind: 'network', network: badNet },
      { id: 'good', kind: 'shapes', shapes: [rect(5, 5, 10, 10)] },
    ],
    'union',
  );
  assert.equal(netUnion.regions.length, 1);
  close(netUnion.area, 100, 1e-3);
});

test('#5351 joinVectorNetworkSelection rejects non-finite endpoint vertex coordinates and weldTolMm', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const net: VectorNetwork = {
      vertices: [
        { id: 'v1', x: bad, y: 0 },
        { id: 'v2', x: 10, y: 0 },
        { id: 'v3', x: 20, y: 0 },
        { id: 'v4', x: 30, y: 0 },
      ],
      edges: [
        { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
        { id: 'e2', startVertexId: 'v3', endVertexId: 'v4', kind: 'line' },
      ],
    };

    const smoothRes = joinVectorNetworkSelection(net, { vertexIds: ['v1', 'v3'], smooth: true });
    assert.equal(smoothRes.ok, false, `expected refusal for smooth join with x=${String(bad)}`);
    if (!smoothRes.ok) assert.match(smoothRes.reason, /finite/i);

    const lineRes = joinVectorNetworkSelection(net, { vertexIds: ['v1', 'v3'], smooth: false });
    assert.equal(lineRes.ok, false, `expected refusal for line join with x=${String(bad)}`);
    if (!lineRes.ok) assert.match(lineRes.reason, /finite/i);
  }

  // Non-finite or negative weldTolMm must also be rejected
  const validNet: VectorNetwork = {
    vertices: [
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: 10, y: 0 },
      { id: 'v3', x: 20, y: 0 },
      { id: 'v4', x: 30, y: 0 },
    ],
    edges: [
      { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
      { id: 'e2', startVertexId: 'v3', endVertexId: 'v4', kind: 'line' },
    ],
  };
  for (const badTol of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    const tolRes = joinVectorNetworkSelection(validNet, { vertexIds: ['v1', 'v3'], weldTolMm: badTol });
    assert.equal(tolRes.ok, false);
  }
});

test('#5385 bulgeThrough, arcOf, and inferredHV guard NaN, Infinity, and zero-chord inputs', () => {
  assert.equal(bulgeThrough([0, 0], [10, 0], [Number.NaN, 5]), 0);
  assert.equal(bulgeThrough([0, 0], [10, 0], [5, Number.POSITIVE_INFINITY]), 0);
  assert.equal(bulgeThrough([5, 5], [5, 5], [6, 6]), 0);

  assert.throws(() => arcOf([0, 0], [10, 0], Number.NaN), RangeError);
  assert.throws(() => arcOf([0, 0], [10, 0], Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => arcOf([0, 0], [10, 0], 0), RangeError);
  assert.throws(() => arcOf([5, 5], [5, 5], 1), RangeError);
  assert.throws(() => arcOf([Number.NaN, 0], [10, 0], 0.5), RangeError);

  // NaN / Infinity bulge must skip H/V inference rather than classifying edge 0 as horizontal
  const hvNan = inferredHV([[0, 0], [10, 0], [10, 10], [0, 10]], [Number.NaN, 0, 0, 0]);
  assert.deepEqual(hvNan, { h: [2], v: [1, 3] });
  const hvInf = inferredHV([[0, 0], [10, 0], [10, 10], [0, 10]], [Number.POSITIVE_INFINITY, 0, 0, 0]);
  assert.deepEqual(hvInf, { h: [2], v: [1, 3] });
});

test('#5424 applyCornerSmoothingG2 refuses Polygon.beziers and non-finite vertices; cubicBezierMath guards NaN/Infinity', () => {
  const polyWithBezier: PolygonShape = {
    kind: 'polygon',
    points: [[0, 0], [40, 0], [40, 20], [0, 20]],
    beziers: [{ cp1: [10, 10], cp2: [30, 10] }, null, null, null],
    closed: true,
    pending: false,
  };
  for (const [r, smooth] of [[0, 0], [4, 0], [4, 60]] as const) {
    const res = applyCornerSmoothingG2(polyWithBezier, r, smooth);
    assert.equal(res.ok, false, `applyCornerSmoothingG2(r=${r}, s=${smooth}) must not silently strip Polygon.beziers`);
    if (!res.ok) assert.match(res.reason, /bézier/i);
  }

  const nanPoly: PolygonShape = {
    kind: 'polygon',
    points: [[Number.NaN, 0], [40, 0], [40, 20], [0, 20]],
    closed: true,
    pending: false,
  };
  const nanRes = applyCornerSmoothingG2(nanPoly, 4, 50);
  assert.equal(nanRes.ok, false);

  const nanRect: SketchShape = { kind: 'rectangle', a: [Number.NaN, 0], b: [40, 20] };
  assert.equal(applyCornerSmoothingG2(nanRect, 4, 50).ok, false);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => evaluateCubicBezier2D([0, 0], [1, 2], [3, 2], [4, 0], bad), RangeError);
    assert.throws(() => evaluateCubicBezier2D([bad, 0], [1, 2], [3, 2], [4, 0], 0.5), RangeError);
    assert.throws(() => splitCubicBezierDeCasteljau([0, 0], [1, 2], [3, 2], [4, 0], bad), RangeError);
    assert.throws(() => splitCubicBezierDeCasteljau([0, 0], [1, bad], [3, 2], [4, 0], 0.5), RangeError);
  }
});
