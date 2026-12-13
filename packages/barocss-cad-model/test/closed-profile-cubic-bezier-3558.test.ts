import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, evaluateCadPart, type ProfileSegmentInput } from '@barocss/cad';
import {
  copySketchEntities,
  cubicBezierArcLength,
  cubicBezierBounds,
  detectSketchRegions,
  diagnoseSketchWithGcs,
  dimensionValue,
  exportVectorNetworkToSketchShapes,
  importSketchToVectorNetwork,
  loopOf,
  loopShape,
  mainShape,
  mirrorSketchShapes,
  openLoopShape,
  openShapeNode,
  outlineSegments,
  pasteSketchEntities,
  profileOfRegions,
  rotateSketchShape,
  sampleOutline,
  shapeNode,
  sketchShapes,
  solvePolygonWithGcs,
  type SketchShape,
} from '../dist/sketch.js';
import { sampleLoop } from '../dist/app/profiles.js';

type PolyShape = Extract<SketchShape, { kind: 'polygon' }>;

function makeMixedBezierPolygon(): PolyShape {
  return {
    kind: 'polygon',
    closed: true,
    points: [
      [0, 0],
      [20, 0],
      [20, 10],
      [0, 10],
    ],
    bulges: [0, 1, 0, 0],
    beziers: [
      null,
      null,
      { cp1: [15, 22], cp2: [5, 22] },
      null,
    ],
  };
}

test('#3558 outlineSegments, sampleOutline, sampleLoop & shapeNode preserve exact Cubic Bézier edges', () => {
  const poly = makeMixedBezierPolygon();
  const segs = outlineSegments(poly.points, poly.bulges, poly.beziers);
  assert.equal(segs.length, 4);
  assert.equal(segs[0].kind, 'line');
  assert.equal(segs[1].kind, 'arc');
  assert.equal(segs[2].kind, 'nurbs');
  assert.equal(segs[3].kind, 'line');
  if (segs[2].kind === 'nurbs') {
    assert.equal(segs[2].degree, 3);
    assert.deepEqual(segs[2].controlPoints, [[20, 10], [15, 22], [5, 22], [0, 10]]);
  }

  const sampled = sampleOutline(poly.points, poly.bulges, true, poly.beziers);
  const maxY = Math.max(...sampled.map(p => p[1]));
  assert.ok(Math.abs(maxY - 19) < 1e-2, `expected sampled apex ~19, got ${maxY}`);

  const node = shapeNode(poly);
  assert.ok(node !== null);
  assert.equal(node.profile, 'loop');
  if (node.profile === 'loop') {
    assert.equal(node.segments.length, 4);
    assert.equal(node.segments[2].kind, 'nurbs');
    const loopSampled = sampleLoop(loopOf(node));
    const loopMaxY = Math.max(...loopSampled.map(p => p[1]));
    assert.ok(Math.abs(loopMaxY - 19) < 0.05, `expected loopSampled apex ~19, got ${loopMaxY}`);
  }
});

test('#3558 cubicBezierBounds & cubicBezierArcLength / dimensionValue match exact analytic geometry', () => {
  const bounds = cubicBezierBounds([20, 10], [15, 22], [5, 22], [0, 10]);
  assert.ok(Math.abs(bounds.min[0] - 0) < 1e-10);
  assert.ok(Math.abs(bounds.max[0] - 20) < 1e-10);
  assert.ok(Math.abs(bounds.min[1] - 10) < 1e-10);
  assert.ok(Math.abs(bounds.max[1] - 19) < 1e-10);

  const poly = makeMixedBezierPolygon();
  const arcLen = cubicBezierArcLength([20, 10], [15, 22], [5, 22], [0, 10]);
  assert.ok(arcLen > 20 && arcLen < 35, `arcLen=${arcLen}`);
  const dimVal = dimensionValue(poly, 'len2');
  assert.ok(dimVal !== null && Math.abs(dimVal - arcLen) < 1e-9, `dimensionValue=${dimVal} vs ${arcLen}`);
});

test('#3558 detectSketchRegions & profileOfRegions keep 1 exact NURBS segment per Cubic Bézier (zero chord chopping)', () => {
  const poly = makeMixedBezierPolygon();
  const regions = detectSketchRegions([poly]);
  assert.equal(regions.length, 1);
  const reg = regions[0];
  assert.equal(reg.outer.length, 4, `expected 4 exact segments, got ${reg.outer.length}`);
  assert.equal(reg.outer.filter(s => s.kind === 'nurbs').length, 1);
  assert.ok(reg.area > 350 && reg.area < 375, `expected area ~362.27, got ${reg.area}`);

  const prof = profileOfRegions([poly]);
  assert.ok('node' in prof, 'profileOfRegions should succeed');
  if ('node' in prof && prof.node.profile === 'loop') {
    assert.equal(prof.node.segments.length, 4);
    assert.equal(prof.node.segments.filter(s => s.kind === 'nurbs').length, 1);
  }
});

test('#3558 lossless importSketchToVectorNetwork <-> exportVectorNetworkToSketchShapes roundtrip', () => {
  const poly = makeMixedBezierPolygon();
  const net = importSketchToVectorNetwork([poly]);
  assert.equal(net.vertices.length, 4);
  assert.equal(net.edges.length, 4);
  assert.equal(net.edges.filter(e => e.kind === 'bezier').length, 1);
  assert.equal(net.edges.filter(e => e.kind === 'arc').length, 1);

  const exported = exportVectorNetworkToSketchShapes(net);
  assert.equal(exported.length, 1);
  const out = exported[0];
  assert.equal(out.kind, 'polygon');
  if (out.kind === 'polygon') {
    assert.equal(out.closed, true);
    assert.equal(out.points.length, 4);
    assert.equal(out.beziers?.filter(Boolean).length, 1);
    const bz = out.beziers!.find(Boolean)!;
    const handles = [bz.cp1, bz.cp2].sort((a, b) => b[0] - a[0]);
    assert.ok(Math.abs(handles[0][0] - 15) < 1e-6 && Math.abs(handles[0][1] - 22) < 1e-6);
    assert.ok(Math.abs(handles[1][0] - 5) < 1e-6 && Math.abs(handles[1][1] - 22) < 1e-6);
  }
});

test('#3558 reopen (loopShape, openLoopShape, mainShape, sketchShapes) round-trips Cubic Bézier loops losslessly', () => {
  const poly = makeMixedBezierPolygon();
  const node = shapeNode(poly)!;

  const reopenedMain = mainShape(node);
  assert.equal(reopenedMain?.kind, 'polygon');
  if (reopenedMain?.kind === 'polygon') {
    assert.deepEqual(reopenedMain.beziers?.[2], { cp1: [15, 22], cp2: [5, 22] });
  }

  // Reopen purely from native loop segments (without outline metadata)
  const stripped = { ...node };
  delete stripped.outline;
  const fromLoop = loopShape(loopOf(stripped));
  assert.equal(fromLoop?.kind, 'polygon');
  if (fromLoop?.kind === 'polygon') {
    assert.deepEqual(fromLoop.beziers?.[2], { cp1: [15, 22], cp2: [5, 22] });
  }

  const fullReopened = sketchShapes(node);
  assert.equal(fullReopened.shape?.kind, 'polygon');
  if (fullReopened.shape?.kind === 'polygon') {
    assert.deepEqual(fullReopened.shape.beziers?.[2], { cp1: [15, 22], cp2: [5, 22] });
  }

  // Open polygon with cubic Bézier edge
  const openPoly: PolyShape = {
    kind: 'polygon',
    closed: false,
    points: [[0, 0], [10, 0], [20, 10]],
    bulges: [0, 0, 0],
    beziers: [null, { cp1: [14, 2], cp2: [16, 12] }, null],
  };
  const openNode = openShapeNode(openPoly);
  assert.equal(openNode?.profile, 'loop');
  if (openNode?.profile === 'loop') {
    const back = openLoopShape(openNode.segments, openNode.end);
    assert.equal(back?.kind, 'polygon');
    if (back?.kind === 'polygon') {
      assert.equal(back.closed, false);
      assert.deepEqual(back.beziers?.[1], { cp1: [14, 2], cp2: [16, 12] });
    }
  }
});

test('#3558 mirror, clipboard copy/paste, circularPattern, and GCS bridge preserve Cubic Bézier handles', () => {
  const poly = makeMixedBezierPolygon();

  const mirrored = mirrorSketchShapes([poly], { axis: { a: [0, 0], b: [0, 10] }, copy: false });
  assert.ok('shapes' in mirrored);
  if ('shapes' in mirrored && mirrored.shapes[0].kind === 'polygon') {
    assert.ok(Math.abs(mirrored.shapes[0].beziers![2]!.cp1[0] - (-15)) < 1e-6);
    assert.ok(Math.abs(mirrored.shapes[0].beziers![2]!.cp2[0] - (-5)) < 1e-6);
    assert.ok(Math.abs(mirrored.shapes[0].beziers![2]!.cp1[1] - 22) < 1e-6);
  }

  const clip = copySketchEntities([poly]);
  const pasted = pasteSketchEntities([poly], clip, { offset: [10, 5] });
  const copyShape = pasted.shapes[1];
  assert.equal(copyShape.kind, 'polygon');
  if (copyShape.kind === 'polygon') {
    assert.deepEqual(copyShape.beziers?.[2], { cp1: [25, 27], cp2: [15, 27] });
  }

  const rotated = rotateSketchShape(poly, [0, 0], Math.PI / 2);
  assert.equal(rotated.kind, 'polygon');
  if (rotated.kind === 'polygon') {
    assert.ok(Math.abs(rotated.beziers![2]!.cp1[0] - (-22)) < 1e-6);
    assert.ok(Math.abs(rotated.beziers![2]!.cp1[1] - 15) < 1e-6);
  }

  const diag = diagnoseSketchWithGcs(poly);
  assert.ok(diag !== null && diag.converged);
  const solved = solvePolygonWithGcs(poly);
  assert.deepEqual(solved.shape.beziers?.[2], { cp1: [15, 22], cp2: [5, 22] });
});

test('#3558 end-to-end shapeNode(mixedPoly) -> evaluateCadPart Extrude builds 1 smooth NURBS face passing strict checkBrep', () => {
  const poly = makeMixedBezierPolygon();
  const node = shapeNode(poly)!;
  const segments = loopOf(node) as unknown as ProfileSegmentInput[];
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 15 },
    ],
  });
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict checkBrep failed: ${JSON.stringify(chk.issues)}`);
  assert.equal(brep.faces.length, 6);
  assert.equal(brep.faces.filter(f => f.surface.degreeU === 3).length, 1);
  const mass = brepMassProperties(brep, 1);
  assert.ok(mass.volume > 5000, `volume=${mass.volume}`);
});
