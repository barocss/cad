// Permanent 7×9 Shape × Operation Matrix Gate for 2D Sketch Geometry & Robustness.
// Covers all 7 core 2D sketch shape kinds across all 9 core operations, plus regression
// guards for #5370 (clipboard Polygon.rules + beziers), #5366 (roundCorner NaN/zero-length/bounds),
// #5354 (shapeSnaps non-finite + Bézier midpoint), #5368 (sketchGraphMigration deepClone NaN),
// and #5349 (computeShapeBounds/shapeNode/rotate/flip/scaleFromBox/applyCornerSmoothingG2 guards).
import assert from 'node:assert/strict';
import test from 'node:test';

import { scalePolygonProportionally } from '../src/sketch/autoScale';
import { bezierPoint } from '../src/sketch/bezier';
import { rotateSketchShape } from '../src/sketch/circularPattern';
import { copySketchEntities, pasteSketchEntities } from '../src/sketch/clipboard';
import { chamferCorner, roundCorner } from '../src/sketch/corner';
import { applyCornerSmoothingG2 } from '../src/sketch/cornerSmoothingG2';
import { ellipseShape } from '../src/sketch/ellipse';
import { extendToNext, previewExtendToNext } from '../src/sketch/extend';
import { shapeNode } from '../src/sketch/loops';
import { mirrorSketchShapes } from '../src/sketch/mirror';
import { offsetShape, offsetShapes } from '../src/sketch/offset';
import { shapeSnaps } from '../src/sketch/osnap';
import { arcOf } from '../src/sketch/profile';
import { pickShapeAt, pickSketch } from '../src/sketch/select';
import {
  computeShapeBounds,
  flipShapeAcrossAxis,
  rectangleToPolygon,
  rotateShapeAround,
  scaleShapeFromBox,
  slotToEditablePolygon,
} from '../src/sketch/shapeBounds2d';
import { migrateLegacySketchToGraph } from '../src/sketch/sketchGraphMigration';
import { joinOpen, splitAt, trimAt } from '../src/sketch/trim';
import type { SketchShape } from '../src/sketch/types';

type P2 = [number, number];
type Polygon = Extract<SketchShape, { kind: 'polygon' }>;

const idProj = (u: number, v: number): P2 => [u, v];

// ---- Canonical 7 Core 2D Sketch Shape Fixtures -------------------------------------------------------

function makeRectangle(): Extract<SketchShape, { kind: 'rectangle' }> {
  return { kind: 'rectangle', a: [0, 0], b: [40, 24] };
}

function makeCircle(): Extract<SketchShape, { kind: 'circle' }> {
  return { kind: 'circle', c: [0, 0], r: 15 };
}

function makeEllipse(): Polygon {
  return ellipseShape({ center: [0, 0], rx: 24, ry: 12, angle: 0 });
}

function makeSlot(): Extract<SketchShape, { kind: 'slot' }> {
  return { kind: 'slot', a: [0, 0], b: [30, 0], r: 8 };
}

function makeTwoVertexArcLoop(): Polygon {
  // Lens / 2-vertex closed curved loop (points.length === 2 && hasBulge).
  return {
    kind: 'polygon',
    points: [[0, 0], [20, 0]],
    bulges: [0.6, 0.6],
    closed: true,
  };
}

function makeCubicBezierPolygon(): Polygon {
  // Closed 4-vertex polygon: bottom edge (0→1) is a cubic Bézier bowed downward (y < 0);
  // edges 1→2, 2→3, 3→0 are straight lines with a right-angle corner at vertex 2 and vertex 3.
  return {
    kind: 'polygon',
    points: [[0, 0], [30, 0], [30, 20], [0, 20]],
    bulges: [0, 0, 0, 0],
    beziers: [{ cp1: [0, -15], cp2: [30, -15] }, null, null, null],
    closed: true,
  };
}

function makeOpenArcLinePath(): Polygon {
  // Open path: straight segment (0,0)→(20,0) followed by a circular arc (20,0)→(40,0) bulging downward.
  return {
    kind: 'polygon',
    points: [[0, 0], [20, 0], [40, 0]],
    bulges: [0, 0.6, 0],
    closed: false,
  };
}

function assertAllCoordsFinite(shape: SketchShape, label: string): void {
  const checkPt = (p: readonly [number, number], ctx: string) => {
    assert.ok(Number.isFinite(p[0]) && Number.isFinite(p[1]), `${label} ${ctx} must be finite, got [${p[0]}, ${p[1]}]`);
  };
  switch (shape.kind) {
    case 'rectangle':
      checkPt(shape.a, 'a');
      checkPt(shape.b, 'b');
      break;
    case 'circle':
      checkPt(shape.c, 'c');
      assert.ok(Number.isFinite(shape.r) && shape.r > 0, `${label} r must be finite > 0`);
      break;
    case 'slot':
      checkPt(shape.a, 'a');
      checkPt(shape.b, 'b');
      assert.ok(Number.isFinite(shape.r) && shape.r > 0, `${label} r must be finite > 0`);
      break;
    case 'polygon':
      shape.points.forEach((p, idx) => checkPt(p, `points[${idx}]`));
      shape.bulges?.forEach((b, idx) => assert.ok(Number.isFinite(b), `${label} bulges[${idx}] must be finite`));
      shape.beziers?.forEach((bz, idx) => {
        if (bz) {
          checkPt(bz.cp1, `beziers[${idx}].cp1`);
          checkPt(bz.cp2, `beziers[${idx}].cp2`);
        }
      });
      break;
    case 'bezier':
      shape.poles.forEach((p, idx) => checkPt(p, `poles[${idx}]`));
      break;
    default:
      break;
  }
}

// ---- Op 1: pickSketch / pickShapeAt (7/7 shape kinds) ------------------------------------------------

test('Matrix Op 1 [pickSketch]: all 7 shape kinds hit curves accurately and reject empty chord interior', () => {
  // 1. Rectangle (both pickShapeAt and polygon pickSketch)
  const rect = makeRectangle();
  assert.equal(pickShapeAt([rect], idProj, 20, 0, 2), 0);
  const rectPoly = rectangleToPolygon(rect);
  assert.deepEqual(pickSketch(rectPoly, idProj, 20, 0, [], 2, 2), { kind: 'edge', i: 0 });
  assert.equal(pickSketch(rectPoly, idProj, 20, 12, [], 2, 2), null);

  // 2. Circle (pickShapeAt + pickSketch done circle rim at (-15, 0), clear of rectPoly's edges)
  const circle = makeCircle();
  assert.equal(pickShapeAt([circle], idProj, 15, 0, 2), 0);
  assert.deepEqual(pickSketch(rectPoly, idProj, -15, 0, [circle], 2, 2), { kind: 'circle', i: 0, done: true });

  // 3. Ellipse (curve hit at top apex (0, 12); center (0, 0) misses outline edge)
  const ellipse = makeEllipse();
  const ellipseHit = pickSketch(ellipse, idProj, 0, 12, [], 1, 2);
  assert.ok(ellipseHit && (ellipseHit.kind === 'edge' || ellipseHit.kind === 'point'));
  assert.equal(pickSketch(ellipse, idProj, 0, 0, [], 2, 2), null);

  // 4. Slot (pickShapeAt + polygon pickSketch on right semicircular endcap at x = 38, y = 0; chord at x = 30, y = 0 misses)
  const slot = makeSlot();
  assert.equal(pickShapeAt([slot], idProj, 38, 0, 2), 0);
  const slotPoly = slotToEditablePolygon(slot);
  assert.deepEqual(pickSketch(slotPoly, idProj, 38, 0, [], 2, 2), { kind: 'edge', i: 1 });
  assert.equal(pickSketch(slotPoly, idProj, 30, 0, [], 2, 2), null);

  // 5. 2-Vertex Curved Arc Loop (curve hit on lower arc apex; straight chord midpoint (10, 0) misses)
  const lens = makeTwoVertexArcLoop();
  // Segment 0 runs (0,0)→(20,0) with bulge +0.6 => sagitta = 10 * 0.6 = 6 downward => apex at (10, -6)
  assert.deepEqual(pickSketch(lens, idProj, 10, -6, [], 2, 2), { kind: 'edge', i: 0 });
  assert.equal(pickSketch(lens, idProj, 10, 0, [], 2, 2), null);

  // 6. Cubic Bézier Polygon (hits B(0.5) = [15, -11.25], misses straight chord midpoint [15, 0])
  const bezPoly = makeCubicBezierPolygon();
  const midBez = bezierPoint([bezPoly.points[0], bezPoly.beziers![0]!.cp1, bezPoly.beziers![0]!.cp2, bezPoly.points[1]], 0.5);
  assert.deepEqual(pickSketch(bezPoly, idProj, midBez[0], midBez[1], [], 2, 2), { kind: 'edge', i: 0 });
  assert.equal(pickSketch(bezPoly, idProj, 15, 0, [], 2, 2), null);

  // 7. Open Arc/Line Path (hits straight edge 0 at (10, 0), hits arc edge 1 at apex (30, -6), misses arc chord (30, 0))
  const openPath = makeOpenArcLinePath();
  assert.deepEqual(pickSketch(openPath, idProj, 10, 0, [], 2, 2), { kind: 'edge', i: 0 });
  assert.deepEqual(pickSketch(openPath, idProj, 30, -6, [], 2, 2), { kind: 'edge', i: 1 });
  assert.equal(pickSketch(openPath, idProj, 30, 0, [], 2, 2), null);
});

// ---- Op 2: offsetShape / offsetShapes (7/7 shape kinds) ----------------------------------------------

test('Matrix Op 2 [offsetShape]: outward, inward, oversized inward refusal, and analytic preservation across all 7 shapes', () => {
  // 1. Rectangle
  const rect = makeRectangle();
  const rectOut = offsetShape(rect, 3);
  assert.ok('shape' in rectOut && rectOut.shape.kind === 'rectangle');
  const rectIn = offsetShape(rect, -3);
  assert.ok('shape' in rectIn && rectIn.shape.kind === 'rectangle');
  assert.ok('error' in offsetShape(rect, -20), 'oversized inward rectangle offset must refuse');

  // 2. Circle
  const circle = makeCircle();
  const circOut = offsetShape(circle, 5);
  assert.ok('shape' in circOut && circOut.shape.kind === 'circle' && circOut.shape.r === 20);
  const circIn = offsetShape(circle, -5);
  assert.ok('shape' in circIn && circIn.shape.kind === 'circle' && circIn.shape.r === 10);
  assert.ok('error' in offsetShape(circle, -15), 'inward offset >= radius must refuse');

  // 3. Ellipse
  const ellipse = makeEllipse();
  const ellOut = offsetShape(ellipse, 2);
  assert.ok('shape' in ellOut && ellOut.shape.kind === 'polygon' && ellOut.shape.bulges?.some(b => Math.abs(b) > 1e-6));
  const ellIn = offsetShape(ellipse, -1);
  assert.ok('shape' in ellIn && ellIn.shape.kind === 'polygon');
  assert.ok('error' in offsetShape(ellipse, -20), 'oversized inward ellipse offset must refuse');

  // 4. Slot
  const slot = makeSlot();
  const slotOut = offsetShape(slot, 3);
  assert.ok('shape' in slotOut && slotOut.shape.kind === 'slot' && slotOut.shape.r === 11);
  const slotIn = offsetShape(slot, -3);
  assert.ok('shape' in slotIn && slotIn.shape.kind === 'slot' && slotIn.shape.r === 5);
  assert.ok('error' in offsetShape(slot, -8), 'inward offset >= slot radius must refuse');

  // 5. 2-Vertex Curved Arc Loop
  const lens = makeTwoVertexArcLoop();
  const lensOut = offsetShape(lens, 2);
  assert.ok('shape' in lensOut && lensOut.shape.kind === 'polygon' && lensOut.shape.closed);
  assert.ok(lensOut.shape.bulges?.some(b => Math.abs(b) > 1e-6), '2-vertex arc loop offset must preserve analytic arcs');
  const lensIn = offsetShape(lens, -2);
  assert.ok('shape' in lensIn && lensIn.shape.kind === 'polygon' && lensIn.shape.closed);
  assert.ok('error' in offsetShape(lens, -50), 'oversized inward 2-vertex arc loop offset must refuse');

  // 6. Cubic Bézier Polygon
  const bezPoly = makeCubicBezierPolygon();
  const bezOut = offsetShape(bezPoly, 2);
  assert.ok('shape' in bezOut && bezOut.shape.kind === 'polygon' && bezOut.shape.closed);
  assert.ok(bezOut.shape.beziers?.some(Boolean), 'cubic Bézier polygon offset must preserve analytic Bézier segments');
  const bezIn = offsetShape(bezPoly, -2);
  assert.ok('shape' in bezIn && bezIn.shape.kind === 'polygon' && bezIn.shape.closed);
  assert.ok('error' in offsetShape(bezPoly, -30), 'oversized inward Bézier polygon offset must refuse');

  // 7. Open Arc/Line Path (via offsetShapes, which supports open chains; offsetShape refuses open)
  const openPath = makeOpenArcLinePath();
  assert.ok('error' in offsetShape(openPath, 2), 'closed-only offsetShape refuses open path');
  const openOut = offsetShapes(openPath, { distance: 2, side: 'out' });
  assert.ok(openOut.ok && openOut.shapes.length === 1 && openOut.shapes[0].kind === 'polygon' && !openOut.shapes[0].closed);
  assert.ok(openOut.shapes[0].bulges?.some(b => Math.abs(b) > 1e-6), 'open arc/line offset must preserve analytic arc');
  const openIn = offsetShapes(openPath, { distance: 2, side: 'in' });
  assert.ok(openIn.ok && openIn.shapes.length === 1);
});

// ---- Op 3: trimAt (7/7 shape kinds) ------------------------------------------------------------------

test('Matrix Op 3 [trimAt]: trims all 7 shapes cleanly while preserving untouched bulges and Polygon.beziers', () => {
  const vCut = (x: number): Polygon => ({ kind: 'polygon', points: [[x, -40], [x, 40]], closed: false });
  const hCut = (y: number): Polygon => ({ kind: 'polygon', points: [[-40, y], [40, y]], closed: false });

  // 1. Rectangle trimmed along top edge between two vertical cutters
  const rectTrim = trimAt([makeRectangle(), vCut(10), vCut(30)], [20, 24], 2);
  assert.ok(rectTrim !== null && rectTrim.shapes.length > 0);

  // 2. Circle trimmed on top half by horizontal cutter y = 0
  const circTrim = trimAt([makeCircle(), hCut(0)], [0, 15], 2);
  assert.ok(circTrim !== null);
  const trimmedCirc = circTrim.shapes.find(s => s.kind === 'polygon' && (s.bulges ?? []).some(b => Math.abs(b) > 1e-6));
  assert.ok(trimmedCirc, 'trimmed circle must remain an analytic arc');

  // 3. Ellipse trimmed on top arc between two vertical cutters
  const ellTrim = trimAt([makeEllipse(), vCut(-10), vCut(10)], [0, 12], 2);
  assert.ok(ellTrim !== null);
  assert.ok(ellTrim.shapes.some(s => s.kind === 'polygon' && (s.bulges ?? []).some(b => Math.abs(b) > 1e-6)));

  // 4. Slot trimmed on top straight edge between vertical cutters; endcap arcs remain analytic
  const slotTrim = trimAt([makeSlot(), vCut(10), vCut(20)], [15, 8], 2);
  assert.ok(slotTrim !== null);
  assert.ok(slotTrim.shapes.some(s => s.kind === 'polygon' && (s.bulges ?? []).some(b => Math.abs(b) > 1e-6)));

  // 5. 2-Vertex Curved Arc Loop trimmed on upper arc while lower arc bulge is preserved
  const lensTrim = trimAt([makeTwoVertexArcLoop(), vCut(5), vCut(15)], [10, 6], 2);
  assert.ok(lensTrim !== null);
  assert.ok(lensTrim.shapes.some(s => s.kind === 'polygon' && (s.bulges ?? []).some(b => Math.abs(b) > 1e-6)));

  // 6. Cubic Bézier Polygon: trim top straight edge; bottom cubic Bézier edge MUST survive intact
  const bezPoly = makeCubicBezierPolygon();
  const bezTrim = trimAt([bezPoly, vCut(10), vCut(20)], [15, 20], 2);
  assert.ok(bezTrim !== null);
  const survivingBez = bezTrim.shapes.find(s => s.kind === 'polygon' && s.beziers?.some(Boolean));
  assert.ok(survivingBez && survivingBez.kind === 'polygon', 'trimAt must preserve untouched Polygon.beziers');

  // 7. Open Arc/Line Path: trim straight segment left of vertical cutter; arc bulge MUST survive intact
  const openTrim = trimAt([makeOpenArcLinePath(), vCut(10)], [5, 0], 2);
  assert.ok(openTrim !== null);
  const survivingOpen = openTrim.shapes.find(s => s.kind === 'polygon' && (s.bulges ?? []).some(b => Math.abs(b) > 1e-6));
  assert.ok(survivingOpen, 'trimAt on open path must preserve untouched arc bulge');
});

// ---- Op 4: splitAt (7/7 shape kinds) -----------------------------------------------------------------

test('Matrix Op 4 [splitAt]: splits all 7 shapes preserving untouched bulges and De Casteljau Bézier sub-curves', () => {
  // 1. Rectangle split on bottom edge
  const rectSplit = splitAt([makeRectangle()], [20, 0], 2);
  assert.ok(rectSplit !== null && rectSplit.shapes[0].kind === 'polygon' && rectSplit.shapes[0].points.length === 5);

  // 2. Circle split at (15, 0) becomes 2-vertex closed analytic arc loop
  const circSplit = splitAt([makeCircle()], [15, 0], 2);
  assert.ok(circSplit !== null && circSplit.shapes[0].kind === 'polygon' && circSplit.shapes[0].bulges?.some(b => Math.abs(b) > 1e-6));

  // 3. Ellipse split midway along a segment (away from fit vertices) preserves analytic bulges
  const ellForSplit = makeEllipse();
  const ellMidSeg = arcOf(ellForSplit.points[0], ellForSplit.points[1], ellForSplit.bulges![0]);
  const ellMidAngle = ellMidSeg.start + ellMidSeg.sweep * 0.5;
  const ellMidPt: P2 = [ellMidSeg.center[0] + ellMidSeg.radius * Math.cos(ellMidAngle), ellMidSeg.center[1] + ellMidSeg.radius * Math.sin(ellMidAngle)];
  const ellSplit = splitAt([ellForSplit], ellMidPt, 2);
  assert.ok('shapes' in ellSplit && ellSplit.shapes[0].kind === 'polygon' && ellSplit.shapes[0].bulges?.some(b => Math.abs(b) > 1e-6));

  // 4. Slot split on top straight edge preserves semicircular endcap bulges
  const slotSplit = splitAt([makeSlot()], [15, 8], 2);
  assert.ok(slotSplit !== null && slotSplit.shapes[0].kind === 'polygon' && slotSplit.shapes[0].bulges?.filter(b => Math.abs(b) > 0.5).length === 2);

  // 5. 2-Vertex Curved Arc Loop split on lower arc apex (10, -6) splits into 3 vertices with analytic bulges
  const lensSplit = splitAt([makeTwoVertexArcLoop()], [10, -6], 2);
  assert.ok(lensSplit !== null && lensSplit.shapes[0].kind === 'polygon' && lensSplit.shapes[0].points.length === 3);
  assert.equal(lensSplit.shapes[0].bulges?.filter(b => Math.abs(b) > 1e-6).length, 3);

  // 6. Cubic Bézier Polygon split at B(0.5) yields two exact De Casteljau cubic Bézier sub-curves
  const bezPoly = makeCubicBezierPolygon();
  const midBez = bezierPoint([bezPoly.points[0], bezPoly.beziers![0]!.cp1, bezPoly.beziers![0]!.cp2, bezPoly.points[1]], 0.5);
  const bezSplit = splitAt([bezPoly], midBez, 2);
  assert.ok(bezSplit !== null && bezSplit.shapes[0].kind === 'polygon');
  assert.equal(bezSplit.shapes[0].points.length, 5);
  assert.equal(bezSplit.shapes[0].beziers?.filter(Boolean).length, 2, 'De Casteljau split must produce 2 cubic Bézier segments');

  // 7. Open Arc/Line Path split on straight edge preserves untouched arc bulge
  const openSplit = splitAt([makeOpenArcLinePath()], [10, 0], 2);
  assert.ok(openSplit !== null && openSplit.shapes[0].kind === 'polygon' && openSplit.shapes[0].points.length === 4);
  assert.ok(openSplit.shapes[0].bulges?.some(b => Math.abs(b - 0.6) < 1e-6), 'untouched arc bulge must remain 0.6');
});

// ---- Op 5: roundCorner (7/7 shape kinds + #5366 guards) ----------------------------------------------

test('Matrix Op 5 [roundCorner]: rounds valid corners, preserves untouched bulges/beziers, and refuses invalid inputs (#5366)', () => {
  // 1. Rectangle (promoted to polygon)
  const rectRounded = roundCorner(rectangleToPolygon(makeRectangle()), 0, 4);
  assert.ok('shape' in rectRounded && rectRounded.shape.points.length === 5);
  assertAllCoordsFinite(rectRounded.shape, 'rectRounded');

  // 2. Circle (primitive — not a Polygon; 4-arc promoted circle has no straight corners)
  const circlePoly: Polygon = { kind: 'polygon', points: [[15, 0], [0, 15], [-15, 0], [0, -15]], bulges: [Math.tan(Math.PI / 8), Math.tan(Math.PI / 8), Math.tan(Math.PI / 8), Math.tan(Math.PI / 8)], closed: true };
  assert.ok('error' in roundCorner(circlePoly, 0, 2), 'arc-arc unpinned circle corner refuses cleanly');

  // 3. Ellipse (192 tangent arcs — refuses cleanly without throwing)
  assert.ok('error' in roundCorner(makeEllipse(), 0, 2));

  // 4. Slot (promoted polygon: tangent line-arc joints refuse cleanly without NaN)
  assert.ok('error' in roundCorner(slotToEditablePolygon(makeSlot()), 0, 2));

  // 5. 2-Vertex Curved Arc Loop (arc-arc corner refuses cleanly without throwing)
  assert.ok('error' in roundCorner(makeTwoVertexArcLoop(), 0, 2));

  // 6. Cubic Bézier Polygon: straight corner (index 2) rounds AND preserves beziers[0]; Bézier-adjacent corners (0, 1) refuse
  const bezPoly = makeCubicBezierPolygon();
  const bezRounded = roundCorner(bezPoly, 2, 4);
  assert.ok('shape' in bezRounded, 'straight corner opposite Bézier edge must round cleanly');
  assert.ok(bezRounded.shape.beziers?.[0], 'roundCorner must preserve untouched Polygon.beziers[0]');
  assert.ok('error' in roundCorner(bezPoly, 0, 4), 'Bézier-adjacent corner 0 must refuse');
  assert.ok('error' in roundCorner(bezPoly, 1, 4), 'Bézier-adjacent corner 1 must refuse');

  // 7. Open Arc/Line Path: endpoints refuse; interior straight corner on open path rounds & preserves untouched arc bulge
  const openWithStraightCorner: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [20, 0], [20, 20], [40, 20]],
    bulges: [0, 0, 0.5, 0],
    closed: false,
  };
  assert.ok('error' in roundCorner(openWithStraightCorner, 0, 3), 'open endpoint 0 must refuse');
  assert.ok('error' in roundCorner(openWithStraightCorner, 3, 3), 'open endpoint n-1 must refuse');
  const openRounded = roundCorner(openWithStraightCorner, 1, 3);
  assert.ok('shape' in openRounded && openRounded.shape.bulges?.some(b => Math.abs(b - 0.5) < 1e-6));

  // Regression #5366: non-finite coords, non-finite radius, zero-length adjacent edge, out-of-bounds/non-integer index
  const sq: Polygon = { kind: 'polygon', points: [[0, 0], [100, 0], [100, 100], [0, 100]], closed: true };
  assert.ok('error' in roundCorner({ ...sq, points: [[0, 0], [NaN, 0], [100, 100], [0, 100]] }, 1, 5));
  assert.ok('error' in roundCorner({ ...sq, points: [[0, 0], [Infinity, 0], [100, 100], [0, 100]] }, 1, 5));
  assert.ok('error' in roundCorner({ ...sq, points: [[0, 0], [0, 0], [100, 0], [100, 100]] }, 1, 5));
  assert.ok('error' in roundCorner({ ...sq, bulges: [NaN, 0, 0, 0] }, 1, 5), 'NaN adjacent bulge must refuse cleanly');
  assert.ok('error' in roundCorner({ ...sq, bulges: [0, 0, Infinity, 0] }, 1, 5), 'Infinity bulge anywhere on outline must refuse cleanly');
  assert.ok('error' in roundCorner(sq, 1, NaN));
  assert.ok('error' in roundCorner(sq, 1, Infinity));
  assert.ok('error' in roundCorner(sq, 99, 5));
  assert.ok('error' in roundCorner(sq, -1, 5));
  assert.ok('error' in roundCorner(sq, 1.5, 5));
});

// ---- Op 6: chamferCorner (7/7 shape kinds) -----------------------------------------------------------

test('Matrix Op 6 [chamferCorner]: chamfers straight corners, preserves untouched bulges/beziers, and refuses curved/open corners', () => {
  // 1. Rectangle (promoted to polygon)
  const rectChamfered = chamferCorner(rectangleToPolygon(makeRectangle()), 0, 4);
  assert.ok('shape' in rectChamfered && rectChamfered.shape.points.length === 5);
  assertAllCoordsFinite(rectChamfered.shape, 'rectChamfered');

  // 2. Circle (4-arc polygon refuses cleanly)
  const circlePoly: Polygon = { kind: 'polygon', points: [[15, 0], [0, 15], [-15, 0], [0, -15]], bulges: [Math.tan(Math.PI / 8), Math.tan(Math.PI / 8), Math.tan(Math.PI / 8), Math.tan(Math.PI / 8)], closed: true };
  assert.ok('error' in chamferCorner(circlePoly, 0, 2));

  // 3. Ellipse (refuses cleanly)
  assert.ok('error' in chamferCorner(makeEllipse(), 0, 2));

  // 4. Slot (promoted polygon: line-arc corners refuse cleanly)
  assert.ok('error' in chamferCorner(slotToEditablePolygon(makeSlot()), 0, 2));

  // 5. 2-Vertex Curved Arc Loop (refuses cleanly)
  assert.ok('error' in chamferCorner(makeTwoVertexArcLoop(), 0, 2));

  // 6. Cubic Bézier Polygon: straight corner (index 2) chamfers & preserves beziers[0]; Bézier-adjacent corners refuse
  const bezPoly = makeCubicBezierPolygon();
  const bezChamfered = chamferCorner(bezPoly, 2, 4);
  assert.ok('shape' in bezChamfered, 'straight corner opposite Bézier edge must chamfer cleanly');
  assert.ok(bezChamfered.shape.beziers?.[0], 'chamferCorner must preserve untouched Polygon.beziers[0]');
  assert.ok('error' in chamferCorner(bezPoly, 0, 4));
  assert.ok('error' in chamferCorner(bezPoly, 1, 4));

  // 7. Open Arc/Line Path (open outline refuses cleanly)
  assert.ok('error' in chamferCorner(makeOpenArcLinePath(), 1, 3));
});

// ---- Op 7: joinOpen (7/7 shape kinds) ----------------------------------------------------------------

test('Matrix Op 7 [joinOpen]: preserves closed primitives and joins open chains with bulges & reversed Polygon.beziers', () => {
  // 1-4. Closed primitives (Rectangle, Circle, Ellipse, Slot) pass through joinOpen untouched
  const closedSet: SketchShape[] = [makeRectangle(), makeCircle(), makeEllipse(), makeSlot()];
  const joinedClosed = joinOpen(closedSet);
  assert.equal(joinedClosed.length, 4);
  assert.equal(joinedClosed[0].kind, 'rectangle');
  assert.equal(joinedClosed[1].kind, 'circle');
  assert.equal(joinedClosed[2].kind, 'polygon');
  assert.equal(joinedClosed[3].kind, 'slot');

  // 5. Two open circular arcs sharing endpoints join into a closed 2-Vertex Curved Arc Loop
  const arcA: Polygon = { kind: 'polygon', points: [[0, 0], [20, 0]], bulges: [0.6, 0], closed: false };
  const arcB: Polygon = { kind: 'polygon', points: [[0, 0], [20, 0]], bulges: [-0.6, 0], closed: false };
  const joinedLens = joinOpen([arcA, arcB]);
  assert.equal(joinedLens.length, 1);
  assert.ok(joinedLens[0].kind === 'polygon' && joinedLens[0].closed && joinedLens[0].points.length === 2);
  assert.ok(joinedLens[0].bulges?.every(b => Math.abs(b - 0.6) < 1e-6), 'reversed arc bulge sign must flip cleanly');

  // 6. Open Cubic Bézier chain + reversed open straight chain join into closed Cubic Bézier Polygon
  const bezOpenA: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [30, 0]],
    bulges: [0, 0],
    beziers: [{ cp1: [5, -12], cp2: [25, -12] }, null],
    closed: false,
  };
  // Reversed orientation: starts at (0,0) and ends at (30,0) via (0,20)→(30,20), so joinOpen must reverse one chain
  const bezOpenB: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [0, 20], [30, 20], [30, 0]],
    closed: false,
  };
  const joinedBez = joinOpen([bezOpenA, bezOpenB]);
  assert.equal(joinedBez.length, 1);
  assert.ok(joinedBez[0].kind === 'polygon' && joinedBez[0].closed);
  assert.ok(joinedBez[0].beziers?.some(Boolean), 'joinOpen must preserve Polygon.beziers');

  // Also test reversing the Bézier chain itself (cp1 and cp2 must swap!)
  const revBezRes = joinOpen([bezOpenB, bezOpenA]);
  assert.equal(revBezRes.length, 1);
  assert.ok(revBezRes[0].kind === 'polygon' && revBezRes[0].closed);
  const revBezSeg = revBezRes[0].beziers?.find(Boolean);
  assert.ok(revBezSeg, 'joinOpen must preserve reversed Polygon.beziers');
  assert.deepEqual(revBezSeg.cp1, [25, -12], 'reversing a cubic Bézier must swap cp1 and cp2');
  assert.deepEqual(revBezSeg.cp2, [5, -12], 'reversing a cubic Bézier must swap cp1 and cp2');

  // 7. Open Arc/Line Path joined with an adjacent open line segment preserves its arc bulge
  const openExt: Polygon = { kind: 'polygon', points: [[40, 0], [40, 15]], closed: false };
  const joinedOpen = joinOpen([makeOpenArcLinePath(), openExt]);
  assert.equal(joinedOpen.length, 1);
  assert.ok(joinedOpen[0].kind === 'polygon' && !joinedOpen[0].closed && joinedOpen[0].points.length === 4);
  assert.ok(joinedOpen[0].bulges?.some(b => Math.abs(b - 0.6) < 1e-6));
});

// ---- Op 8: copySketchEntities / pasteSketchEntities (7/7 shape kinds + #5370) ------------------------

test('Matrix Op 8 [clipboard]: copy/paste preserves all 7 shapes, bulges, Polygon.beziers, and Polygon.rules (#5370)', () => {
  const allSeven: SketchShape[] = [
    makeRectangle(),
    makeCircle(),
    makeEllipse(),
    makeSlot(),
    makeTwoVertexArcLoop(),
    makeCubicBezierPolygon(),
    makeOpenArcLinePath(),
  ];

  const offset: P2 = [100, -50];
  const clip = copySketchEntities(allSeven);
  const { shapes: merged, pastedIndices } = pasteSketchEntities(allSeven, clip, { offset });
  assert.equal(pastedIndices.length, 7);

  // Verify every pasted shape translated accurately and preserved analytic fields
  const [pRect, pCirc, pEll, pSlot, pLens, pBez, pOpen] = pastedIndices.map(i => merged[i]);
  assert.ok(pRect.kind === 'rectangle' && pRect.a[0] === 100 && pRect.a[1] === -50);
  assert.ok(pCirc.kind === 'circle' && pCirc.c[0] === 100 && pCirc.c[1] === -50 && pCirc.r === 15);
  assert.ok(pEll.kind === 'polygon' && pEll.bulges?.some(b => Math.abs(b) > 1e-6) && pEll.ellipse?.center[0] === 100 && pEll.ellipse?.center[1] === -50);
  assert.ok(pSlot.kind === 'slot' && pSlot.a[0] === 100 && pSlot.b[0] === 130 && pSlot.r === 8);
  assert.ok(pLens.kind === 'polygon' && pLens.points.length === 2 && pLens.closed && pLens.bulges?.[0] === 0.6);
  assert.ok(pBez.kind === 'polygon' && pBez.beziers?.[0]);
  assert.deepEqual(pBez.beziers[0].cp1, [100, -65], 'clipboard must translate Polygon.beziers cp1');
  assert.deepEqual(pBez.beziers[0].cp2, [130, -65], 'clipboard must translate Polygon.beziers cp2');
  assert.ok(pOpen.kind === 'polygon' && !pOpen.closed && pOpen.bulges?.[1] === 0.6);

  // Regression #5370: copySketchEntities / pasteSketchEntities preserve Polygon.rules and translate fix.at
  const ruledPoly: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [50, 0], [50, 30], [0, 30]],
    closed: true,
    rules: [
      { kind: 'parallel', a: 0, b: 2 },
      { kind: 'perpendicular', a: 0, b: 1 },
      { kind: 'fix', point: 0, at: [0, 0] },
    ],
  };
  const ruleClip = copySketchEntities([ruledPoly], [0]);
  const pastedRuled = pasteSketchEntities([ruledPoly], ruleClip, { offset: [100, 25] }).shapes[1];
  assert.ok(pastedRuled.kind === 'polygon' && pastedRuled.rules?.length === 3, 'Polygon.rules must be preserved on copy/paste (#5370)');
  assert.deepEqual(pastedRuled.rules[0], { kind: 'parallel', a: 0, b: 2 });
  assert.deepEqual(pastedRuled.rules[1], { kind: 'perpendicular', a: 0, b: 1 });
  assert.deepEqual(pastedRuled.rules[2], { kind: 'fix', point: 0, at: [100, 25] }, 'fix rule target must translate by paste offset');
  // Ensure source rules were not mutated
  assert.deepEqual(ruledPoly.rules![2], { kind: 'fix', point: 0, at: [0, 0] });
});

// ---- Op 9: Non-finite (NaN/Infinity) guards + Bézier midpoint snap (#5354, #5368, #5349) -------------

test('Matrix Op 9 [non-finite guards]: shapeSnaps (#5354), sketchGraphMigration (#5368), and bounds/node/transform/G2 (#5349)', () => {
  // #5354 Part 1: shapeSnaps never emits non-finite coordinates across all shape kinds
  const badSnapsInputs = [
    { kind: 'rectangle' as const, a: [NaN, 0] as P2, b: [10, Infinity] as P2 },
    { kind: 'circle' as const, c: [NaN, 5] as P2, r: Infinity },
    { kind: 'slot' as const, a: [0, NaN] as P2, b: [10, 0] as P2, r: 3 },
    { kind: 'text' as const, at: [NaN, Infinity] as P2 },
    { kind: 'polygon' as const, points: [[0, 0], [Infinity, 0], [NaN, 5]] as P2[], closed: true },
  ];
  for (const input of badSnapsInputs) {
    const snaps = shapeSnaps(input);
    for (const pt of snaps) {
      assert.ok(Number.isFinite(pt.at[0]) && Number.isFinite(pt.at[1]), `non-finite snap leaked for ${input.kind}`);
    }
  }

  // #5354 Part 2: Cubic Bézier midpoint snap evaluates B(0.5) = [5, 7.5], not chord midpoint [5, 0]
  const bezSnapPoly: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [10, 0]],
    closed: false,
    beziers: [{ cp1: [0, 10], cp2: [10, 10] }, null],
  };
  const midSnap = shapeSnaps(bezSnapPoly).find(p => p.kind === 'mid');
  assert.ok(midSnap, 'Bézier polygon segment must emit a mid snap');
  assert.ok(Math.abs(midSnap.at[0] - 5) < 1e-9 && Math.abs(midSnap.at[1] - 7.5) < 1e-9, `expected [5, 7.5], got ${JSON.stringify(midSnap.at)}`);

  // #5368: migrateLegacySketchToGraph rejects NaN/Infinity coordinates cleanly with MIGRATION_INVALID_INPUT
  const badMigPoly: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [NaN, 0], [50, 30], [0, 30]],
    closed: true,
  };
  const migRes = migrateLegacySketchToGraph(badMigPoly);
  assert.equal(migRes.ok, false);
  assert.equal(migRes.migrated, null);
  assert.equal(migRes.diagnostic?.code, 'MIGRATION_INVALID_INPUT');

  const infMigCircle: SketchShape = { kind: 'circle', c: [Infinity, 0], r: 10 };
  const migCircRes = migrateLegacySketchToGraph(infMigCircle);
  assert.equal(migCircRes.ok, false);
  assert.equal(migCircRes.diagnostic?.code, 'MIGRATION_INVALID_INPUT');

  // #5349: NaN/Infinity guards across computeShapeBounds, shapeNode, rotateSketchShape, flipShapeAcrossAxis, scaleShapeFromBox, applyCornerSmoothingG2
  assert.equal(computeShapeBounds({ kind: 'circle', c: [NaN, 0], r: 5 }), null);
  assert.equal(computeShapeBounds({ kind: 'rectangle', a: [0, 0], b: [Infinity, 10] }), null);
  assert.equal(computeShapeBounds({ kind: 'polygon', points: [[0, 0], [NaN, 0], [10, 10]], closed: true }), null);

  assert.equal(shapeNode({ kind: 'circle', c: [NaN, 0], r: 10 }), null);
  assert.equal(shapeNode({ kind: 'rectangle', a: [NaN, 0], b: [20, 10] }), null);
  assert.equal(shapeNode({ kind: 'slot', a: [0, 0], b: [10, 0], r: Infinity }), null);
  assert.equal(shapeNode({ kind: 'polygon', points: [[0, 0], [NaN, 0], [10, 10]], closed: true }), null);

  const validCircle: SketchShape = { kind: 'circle', c: [10, 0], r: 5 };
  assert.deepEqual(rotateSketchShape(validCircle, [0, 0], NaN), validCircle);
  assert.deepEqual(rotateSketchShape(validCircle, [Infinity, 0], Math.PI / 2), validCircle);
  assert.deepEqual(flipShapeAcrossAxis(validCircle, 'horizontal', [NaN, 0]), validCircle);
  assert.deepEqual(
    scaleShapeFromBox(
      validCircle,
      { minX: 0, minY: 0, maxX: 20, maxY: 10, cx: 10, cy: 5, width: 20, height: 10 },
      { minX: NaN, minY: 0, maxX: 20, maxY: 10, cx: NaN, cy: 5, width: NaN, height: 10 },
    ),
    validCircle,
  );

  const validRectPoly: Polygon = { kind: 'polygon', points: [[0, 0], [20, 0], [20, 10], [0, 10]], closed: true };
  const smoothNan = applyCornerSmoothingG2(validRectPoly, 0, NaN);
  assert.equal(smoothNan.ok, false, 'applyCornerSmoothingG2 must reject NaN smoothingPercent');
  const smoothInf = applyCornerSmoothingG2(validRectPoly, 2, Infinity);
  assert.equal(smoothInf.ok, false, 'applyCornerSmoothingG2 must reject Infinity smoothingPercent');

  // Sanity: arcOf check on 2-vertex curved loop confirms finite positive radius
  const lensArc = arcOf([0, 0], [20, 0], 0.6);
  assert.ok(Number.isFinite(lensArc.radius) && lensArc.radius > 0);
});

// ---- Wave 5B Regressions: #5382, #5377, #5380, #5379 -------------------------------------------------

test('Regression #5382: rotateShapeAround(90°/270°) swaps hv.h/hv.v and flipShapeAcrossAxis horizontal uses 180-angle', () => {
  const rectPoly: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
    closed: true,
    hv: { h: [0, 2], v: [1, 3] },
    rules: [
      { kind: 'dx', a: 0, b: 1, value: 20 },
      { kind: 'dy', a: 1, b: 2, value: 10 },
      { kind: 'fix', point: 1, at: [20, 0] },
    ],
  };

  // 90° and 270° (and -90°): horizontal edges become vertical and vice versa
  const r90 = rotateShapeAround(rectPoly, [0, 0], 90) as Polygon;
  assert.deepEqual(r90.hv, { h: [1, 3], v: [0, 2] });
  assert.deepEqual(r90.rules, [
    { kind: 'dy', a: 0, b: 1, value: 20 },
    { kind: 'dx', a: 1, b: 2, value: 10 },
    { kind: 'fix', point: 1, at: [0, 20] },
  ]);

  const r270 = rotateShapeAround(rectPoly, [0, 0], 270) as Polygon;
  assert.deepEqual(r270.hv, { h: [1, 3], v: [0, 2] });

  const rNeg90 = rotateShapeAround(rectPoly, [0, 0], -90) as Polygon;
  assert.deepEqual(rNeg90.hv, { h: [1, 3], v: [0, 2] });

  // 180°: horizontal stays horizontal, vertical stays vertical (and cloned, not aliased)
  const r180 = rotateShapeAround(rectPoly, [0, 0], 180) as Polygon;
  assert.deepEqual(r180.hv, { h: [0, 2], v: [1, 3] });
  assert.notEqual(r180.hv?.h, rectPoly.hv?.h);

  // 45° oblique: hv and axis-aligned dx/dy dropped, fix.at rotated
  const r45 = rotateShapeAround(rectPoly, [0, 0], 45) as Polygon;
  assert.equal(r45.hv, undefined);
  assert.equal(r45.rules?.length, 1);
  assert.equal(r45.rules?.[0].kind, 'fix');

  // Horizontal flip (across vertical line x = cx): ellipse angle -> 180 - angle
  const ellipsePoly: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [10, 0], [10, 5], [0, 5]],
    closed: true,
    ellipse: { center: [5, 2.5], rx: 5, ry: 2.5, angle: 30 },
  };
  const flippedH = flipShapeAcrossAxis(ellipsePoly, 'horizontal', [0, 0]) as Polygon;
  assert.equal(flippedH.ellipse?.angle, 150);
  assert.deepEqual(flippedH.ellipse?.center, [-5, 2.5]);

  // Vertical flip (across horizontal line y = cy): ellipse angle -> -angle
  const flippedV = flipShapeAcrossAxis(ellipsePoly, 'vertical', [0, 0]) as Polygon;
  assert.equal(flippedV.ellipse?.angle, -30);
  assert.deepEqual(flippedV.ellipse?.center, [5, -2.5]);
});

test('Regression #5377: scalePolygonProportionally scales Polygon.beziers control points alongside vertices', () => {
  const poly: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
    closed: true,
    bulges: [0, 0, 0, 0],
    beziers: [{ cp1: [6, 12], cp2: [14, 12] }, null, null, null],
  };

  const scaled = scalePolygonProportionally(poly, [0, 0], 2);
  assert.deepEqual(scaled.points, [[0, 0], [40, 0], [40, 20], [0, 20]]);
  assert.deepEqual(scaled.beziers, [{ cp1: [12, 24], cp2: [28, 24] }, null, null, null]);
  // Source beziers must not be mutated
  assert.deepEqual(poly.beziers?.[0], { cp1: [6, 12], cp2: [14, 12] });

  // Non-origin anchor scaling
  const scaledAroundCenter = scalePolygonProportionally(poly, [10, 5], 0.5);
  assert.deepEqual(scaledAroundCenter.beziers?.[0], { cp1: [8, 8.5], cp2: [12, 8.5] });

  // Non-finite Bézier control point falls back cleanly without propagating NaN
  const badPoly: Polygon = {
    ...poly,
    beziers: [{ cp1: [NaN, 12], cp2: [14, 12] }, null, null, null],
  };
  assert.equal(scalePolygonProportionally(badPoly, [0, 0], 2), badPoly);
});

test('Regression #5380: rotateSketchShape preserves Polygon constraints, swaps hv on 90°/270°, and rotates fix.at', () => {
  const poly: Polygon = {
    kind: 'polygon',
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
    closed: true,
    bulges: [0, 0, 0.25, 0],
    lengths: { 0: 20, 1: 10 },
    radii: { 2: 15 },
    tangents: [2],
    equalRadii: [[2, 2]],
    concentric: [[2, 2]],
    hv: { h: [0, 2], v: [1, 3] },
    rules: [
      { kind: 'parallel', a: 0, b: 2 },
      { kind: 'perpendicular', a: 0, b: 1 },
      { kind: 'equal', a: 1, b: 3 },
      { kind: 'distance', a: 0, b: 2, value: Math.hypot(20, 10) },
      { kind: 'angle', a: 0, b: 1, value: 90 },
      { kind: 'dx', a: 0, b: 1, value: 20 },
      { kind: 'fix', point: 1, at: [20, 0] },
    ],
  };

  // 90° CCW rotation
  const r90 = rotateSketchShape(poly, [0, 0], Math.PI / 2) as Polygon;
  assert.deepEqual(r90.lengths, { 0: 20, 1: 10 });
  assert.deepEqual(r90.radii, { 2: 15 });
  assert.deepEqual(r90.tangents, [2]);
  assert.deepEqual(r90.equalRadii, [[2, 2]]);
  assert.deepEqual(r90.concentric, [[2, 2]]);
  assert.deepEqual(r90.hv, { h: [1, 3], v: [0, 2] });
  assert.deepEqual(r90.rules, [
    { kind: 'parallel', a: 0, b: 2 },
    { kind: 'perpendicular', a: 0, b: 1 },
    { kind: 'equal', a: 1, b: 3 },
    { kind: 'distance', a: 0, b: 2, value: Math.hypot(20, 10) },
    { kind: 'angle', a: 0, b: 1, value: 90 },
    { kind: 'dy', a: 0, b: 1, value: 20 },
    { kind: 'fix', point: 1, at: [0, 20] },
  ]);

  // 180° rotation keeps hv unswapped
  const r180 = rotateSketchShape(poly, [0, 0], Math.PI) as Polygon;
  assert.deepEqual(r180.hv, { h: [0, 2], v: [1, 3] });

  // 45° oblique rotation drops hv & dx, preserves rotation-invariant constraints & rotates fix.at
  const r45 = rotateSketchShape(poly, [0, 0], Math.PI / 4) as Polygon;
  assert.equal(r45.hv, undefined);
  assert.deepEqual(r45.lengths, { 0: 20, 1: 10 });
  assert.deepEqual(r45.radii, { 2: 15 });
  assert.deepEqual(r45.tangents, [2]);
  assert.deepEqual(r45.equalRadii, [[2, 2]]);
  assert.deepEqual(r45.concentric, [[2, 2]]);
  assert.equal(r45.rules?.some(r => r.kind === 'dx' || r.kind === 'dy'), false);
  assert.equal(r45.rules?.length, 6);
  const fix45 = r45.rules?.find(r => r.kind === 'fix');
  assert.ok(fix45 && fix45.kind === 'fix');
  assert.ok(Math.abs(fix45.at[0] - 20 * Math.SQRT1_2) < 1e-9 && Math.abs(fix45.at[1] - 20 * Math.SQRT1_2) < 1e-9);
});

test('Regression #5379: mirrorSketchShapes preserves Polygon.rules and reflects fix.at across mirror axis', () => {
  const poly: Polygon = {
    kind: 'polygon',
    points: [[10, 0], [30, 0], [30, 10], [10, 10]],
    closed: true,
    hv: { h: [0], v: [1] },
    lengths: { 0: 20, 1: 10 },
    equalRadii: [[2, 2]],
    rules: [
      { kind: 'parallel', a: 0, b: 2 },
      { kind: 'perpendicular', a: 0, b: 1 },
      { kind: 'equal', a: 1, b: 3 },
      { kind: 'distance', a: 0, b: 2, value: Math.hypot(20, 10) },
      { kind: 'angle', a: 0, b: 1, value: 90 },
      { kind: 'symmetric', a: 0, b: 1, line: 3 },
      { kind: 'dx', a: 0, b: 1, value: 20 },
      { kind: 'fix', point: 0, at: [10, 0] },
    ],
  };

  // Vertical mirror axis x = 0: preserves hv, dx, geometric rules, and reflects fix.at [10,0] -> [-10,0]
  const verticalRes = mirrorSketchShapes([poly], { axis: { a: [0, 0], b: [0, 10] }, copy: true });
  assert.ok(!('error' in verticalRes));
  const mirroredV = verticalRes.shapes[1] as Polygon;
  assert.deepEqual(mirroredV.hv, { h: [0], v: [1] });
  assert.deepEqual(mirroredV.lengths, { 0: 20, 1: 10 });
  assert.deepEqual(mirroredV.equalRadii, [[2, 2]]);
  assert.deepEqual(mirroredV.rules, [
    { kind: 'parallel', a: 0, b: 2 },
    { kind: 'perpendicular', a: 0, b: 1 },
    { kind: 'equal', a: 1, b: 3 },
    { kind: 'distance', a: 0, b: 2, value: Math.hypot(20, 10) },
    { kind: 'angle', a: 0, b: 1, value: 90 },
    { kind: 'symmetric', a: 0, b: 1, line: 3 },
    { kind: 'dx', a: 0, b: 1, value: 20 },
    { kind: 'fix', point: 0, at: [-10, 0] },
  ]);
  // Source rule must remain untouched
  assert.deepEqual(poly.rules?.[7], { kind: 'fix', point: 0, at: [10, 0] });

  // 45° diagonal mirror axis y = x: swaps hv and dx -> dy, reflects fix.at [10,0] -> [0,10]
  const diagRes = mirrorSketchShapes([poly], { axis: { a: [0, 0], b: [10, 10] }, copy: true });
  assert.ok(!('error' in diagRes));
  const mirroredD = diagRes.shapes[1] as Polygon;
  assert.deepEqual(mirroredD.hv, { h: [1], v: [0] });
  assert.ok(mirroredD.rules?.some(r => r.kind === 'dy' && r.a === 0 && r.b === 1 && r.value === 20));
  const fixD = mirroredD.rules?.find(r => r.kind === 'fix');
  assert.ok(fixD && fixD.kind === 'fix' && Math.abs(fixD.at[0]) < 1e-9 && Math.abs(fixD.at[1] - 10) < 1e-9);

  // Oblique mirror axis: drops hv & dx, preserves geometric rules & reflects fix.at
  const obliqueRes = mirrorSketchShapes([poly], { axis: { a: [0, 0], b: [10, 3] }, copy: true });
  assert.ok(!('error' in obliqueRes));
  const mirroredO = obliqueRes.shapes[1] as Polygon;
  assert.equal(mirroredO.hv, undefined);
  assert.equal(mirroredO.rules?.some(r => r.kind === 'dx' || r.kind === 'dy'), false);
  assert.equal(mirroredO.rules?.length, 7);
});

test('Regression #5407: extendToNext refuses extending a cubic Bézier end directly and preserves Polygon.beziers on adjacent edges', () => {
  // 1. Direct repro C1-03-re: single-segment open cubic Bézier must be refused, never flattened to a chord.
  const bezOnly: Polygon = {
    kind: 'polygon',
    points: [[0, 5], [10, 5]],
    closed: false,
    beziers: [{ cp1: [3, 9], cp2: [7, 9] }],
  };
  const wall: Polygon = { kind: 'polygon', points: [[25, 0], [25, 20]], closed: false };
  const refused = extendToNext([bezOnly, wall], { shapeIndex: 0, end: 'end', tolerance: 2 });
  assert.ok('error' in refused, 'extending a cubic Bézier segment directly must return an error');
  assert.match(refused.error, /Bézier/i);
  assert.equal(previewExtendToNext([bezOnly, wall], 0, 'end', 2), null);

  // 2. Multi-segment open polygon: segment 0 is cubic Bézier, segment 1 is straight line.
  // Extending the straight end must extend to wall AND preserve beziers[0] verbatim.
  const mixed: Polygon = {
    kind: 'polygon',
    points: [[0, 5], [10, 5], [15, 5]],
    bulges: [0, 0, 0],
    beziers: [{ cp1: [3, 9], cp2: [7, 9] }, null, null],
    closed: false,
  };
  const extended = extendToNext([mixed, wall], { shapeIndex: 0, end: 'end', tolerance: 2 });
  assert.ok(!('error' in extended), `expected straight end extension to succeed: ${'error' in extended ? extended.error : ''}`);
  assert.deepEqual(extended.extendedEnds, ['end']);
  const outPoly = extended.shapes[0] as Polygon;
  assert.equal(outPoly.kind, 'polygon');
  assert.deepEqual(outPoly.points[2], [25, 5]);
  assert.deepEqual(outPoly.beziers?.[0], { cp1: [3, 9], cp2: [7, 9] });
  assertAllCoordsFinite(outPoly, 'extendToNext mixed bezier+line');

  // 3. end: 'both' on mixed polygon extends the straight end while skipping the Bézier start and preserving beziers[0].
  const bothRes = extendToNext([mixed, wall], { shapeIndex: 0, end: 'both', tolerance: 2 });
  assert.ok(!('error' in bothRes));
  assert.deepEqual(bothRes.extendedEnds, ['end']);
  assert.deepEqual((bothRes.shapes[0] as Polygon).beziers?.[0], { cp1: [3, 9], cp2: [7, 9] });

  // 4. Coincident endpoint with another straight shape at lower index must still refuse Bézier end on shapeIndex=1.
  const sharedWall: Polygon = { kind: 'polygon', points: [[0, 5], [0, 20]], closed: false };
  const topWall: Polygon = { kind: 'polygon', points: [[-5, 25], [25, 25]], closed: false };
  const refusedCoincident = extendToNext([sharedWall, bezOnly, topWall], { shapeIndex: 1, end: 'start', tolerance: 2 });
  assert.ok('error' in refusedCoincident, 'coincident endpoint on another shape must not bypass Bézier refusal');
  assert.match(refusedCoincident.error, /Bézier/i);
});
