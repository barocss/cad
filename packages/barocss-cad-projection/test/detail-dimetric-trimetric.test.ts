import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart } from '@barocss/cad';
import {
  ORIENTATIONS,
  allViewsFor,
  clipCurveToRegion,
  clipProjectionToRegion,
  clipRingToRect,
  clipSegmentToDisk,
  clipSegmentToRect,
  createDetailView,
  detailRegionBounds,
  dimetricView,
  formatDetailScaleLabel,
  isExtendedViewId,
  projectBreps,
  projectFourViews,
  projectGeometry,
  renderSvg,
  trimetricView,
  viewProjectionMatrix,
  viewsFor,
} from '../src/index.js';

function makePlateBreps() {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'p', kind: 'extrude', sketch: 's', height: 8 },
      { id: 'h1', kind: 'hole', target: 'p', center: [24, 25], radius: 6 },
      { id: 'h2', kind: 'hole', target: 'h1', center: [56, 25], radius: 6 },
    ],
  }).outputs.map(o => o.brep);
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: readonly number[]) => Math.hypot(a[0], a[1], a[2]);
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

test('dimetricView & trimetricView produce orthonormal projection matrices with ISO 5456-3 and trimetric axis scales', () => {
  for (const o of ORIENTATIONS) {
    const dim = dimetricView(o);
    const dimM = viewProjectionMatrix(dim);
    assert.ok(near(norm(dimM.right), 1));
    assert.ok(near(norm(dimM.up), 1));
    assert.ok(near(norm(dimM.toward), 1));
    assert.ok(near(dot(dimM.right, dimM.up), 0));
    assert.ok(near(dot(dimM.right, dimM.toward), 0));
    assert.ok(near(dot(dimM.up, dimM.toward), 0));

    // World Z and primary horizontal axis are equal (1:1); receding horizontal axis is foreshortened 0.5:1.
    const [sx, sy, sz] = dimM.axisScales;
    const horizPrimary = o === 'y-' || o === 'y+' ? sx : sy;
    const horizReceding = o === 'y-' || o === 'y+' ? sy : sx;
    assert.ok(near(horizPrimary, sz, 1e-6), `expected primary=Z for ${o}: ${horizPrimary} vs ${sz}`);
    assert.ok(near(horizReceding / horizPrimary, 0.5, 1e-6), `expected 1:1:0.5 for ${o}: ${horizReceding / horizPrimary}`);

    // Verify ISO 5456-3 standard ~7.18° and ~41.41° axis projection angles.
    const primaryVec = o === 'y-' || o === 'y+' ? [1, 0, 0] : [0, 1, 0];
    const recedingVec = o === 'y-' || o === 'y+' ? [0, 1, 0] : [1, 0, 0];
    const angPrimaryDeg = Math.abs(Math.atan2(Math.abs(dot(primaryVec, dimM.up)), Math.abs(dot(primaryVec, dimM.right)))) * 180 / Math.PI;
    const angRecedingDeg = Math.abs(Math.atan2(Math.abs(dot(recedingVec, dimM.up)), Math.abs(dot(recedingVec, dimM.right)))) * 180 / Math.PI;
    assert.ok(Math.abs(angPrimaryDeg - 7.18075578) < 0.05, `primary angle=${angPrimaryDeg}`);
    assert.ok(Math.abs(angRecedingDeg - 41.4096221) < 0.05, `receding angle=${angRecedingDeg}`);

    const tri = trimetricView(o);
    const triM = viewProjectionMatrix(tri);
    assert.ok(near(norm(triM.right), 1));
    assert.ok(near(norm(triM.up), 1));
    assert.ok(near(norm(triM.toward), 1));
    assert.ok(near(dot(triM.right, triM.up), 0));
    const [tx, ty, tz] = triM.axisScales;
    assert.ok(Math.abs(tx - ty) > 0.05 && Math.abs(ty - tz) > 0.05 && Math.abs(tx - tz) > 0.05,
      `expected three distinct axis scales for ${o}: ${tx}, ${ty}, ${tz}`);

    const all = allViewsFor(o);
    assert.deepEqual(Object.keys(all), ['front', 'back', 'top', 'bottom', 'right', 'left', 'iso', 'dimetric', 'trimetric']);
    assert.equal(Object.keys(viewsFor(o)).length, 4);
  }
  assert.equal(isExtendedViewId('dimetric'), true);
  assert.equal(isExtendedViewId('trimetric'), true);
  assert.equal(isExtendedViewId('unknown'), false);
});

test('projectBreps and projectGeometry support dimetric and trimetric views', () => {
  const breps = makePlateBreps();
  const isoDoc = projectBreps(breps, { view: 'iso' });
  const dimDoc = projectBreps(breps, { view: 'dimetric' });
  const triDoc = projectBreps(breps, { view: 'trimetric' });

  assert.equal(dimDoc.views.length, 1);
  assert.equal(dimDoc.views[0].id, 'dimetric');
  assert.ok(dimDoc.views[0].projection.edges.length > 0);

  assert.equal(triDoc.views.length, 1);
  assert.equal(triDoc.views[0].id, 'trimetric');
  assert.ok(triDoc.views[0].projection.edges.length > 0);

  const isoSpan = isoDoc.views[0].projection.max[0] - isoDoc.views[0].projection.min[0];
  const dimSpan = dimDoc.views[0].projection.max[0] - dimDoc.views[0].projection.min[0];
  const triSpan = triDoc.views[0].projection.max[0] - triDoc.views[0].projection.min[0];
  assert.notEqual(Math.round(dimSpan * 1000), Math.round(isoSpan * 1000));
  assert.notEqual(Math.round(triSpan * 1000), Math.round(isoSpan * 1000));

  const geomDim = projectGeometry([{ kind: 'brep', id: 'plate', brep: breps[0] }], { view: 'dimetric' });
  assert.equal(geomDim.views[0].id, 'dimetric');
  assert.ok(geomDim.views[0].projection.edges.length > 0);
});

test('detail clipping primitives clip segments, arcs, and rings against disks and rectangles', () => {
  assert.deepEqual(clipSegmentToDisk([-10, 0], [10, 0], [0, 0], 5), [0.25, 0.75]);
  assert.equal(clipSegmentToDisk([-10, 6], [10, 6], [0, 0], 5), null);

  assert.deepEqual(clipSegmentToRect([0, 0], [40, 20], [20, 10], 20, 10), [0.25, 0.75]);
  assert.equal(clipSegmentToRect([0, 20], [40, 20], [20, 10], 20, 10), null);

  // Full circle of radius 10 centered at (0,0) clipped by square centered at (10,0) of width 10, height 10 (x in [5, 15], y in [-5, 5])
  // Intersection on x = 5 gives y = ±sqrt(75) (outside y in [-5, 5]), and on y = ±5 gives x = +sqrt(75) ≈ 8.66025 (inside x in [5, 15]).
  const arcs = clipCurveToRegion({
    kind: 'arc',
    center: [0, 0],
    u: [10, 0],
    v: [0, 10],
    t0: -Math.PI,
    t1: Math.PI,
  }, { shape: 'rect', center: [10, 0], width: 10, height: 10 });
  assert.equal(arcs.length, 1);
  assert.equal(arcs[0].kind, 'arc');
  if (arcs[0].kind === 'arc') {
    assert.ok(near(Math.abs(arcs[0].t1 - arcs[0].t0), Math.PI / 3, 1e-6), `expected π/3 arc inside rect, got ${arcs[0].t1 - arcs[0].t0}`);
  }

  const clippedCurves = clipCurveToRegion({
    kind: 'polyline',
    points: [[0, 0], [10, 0], [20, 10], [30, 10]],
  }, { shape: 'rect', center: [15, 5], width: 10, height: 10 });
  assert.equal(clippedCurves.length, 1);
  assert.equal(clippedCurves[0].kind, 'polyline');
  if (clippedCurves[0].kind === 'polyline') {
    assert.ok(near(clippedCurves[0].points[0][0], 10));
    assert.ok(near(clippedCurves[0].points[clippedCurves[0].points.length - 1][0], 20));
  }

  const clippedRing = clipRingToRect(
    [[0, 0], [20, 0], [20, 20], [0, 20]],
    [10, 10],
    10,
    8,
  );
  assert.equal(clippedRing.length, 4);
  const minX = Math.min(...clippedRing.map(p => p[0]));
  const maxX = Math.max(...clippedRing.map(p => p[0]));
  const minY = Math.min(...clippedRing.map(p => p[1]));
  const maxY = Math.max(...clippedRing.map(p => p[1]));
  assert.deepEqual([minX, maxX, minY, maxY], [5, 15, 6, 14]);
});

test('createDetailView and renderSvg output parent callout shapes, clipped HLR curves, and DETAIL <ID> (<scale>:1) labels', () => {
  const doc = projectFourViews(makePlateBreps());
  const top = doc.views[1];
  const circleArc = top.projection.edges.find(e => e.circle && e.pieces.some(p => p.visible && p.curve.kind === 'arc'))?.pieces.find(p => p.visible && p.curve.kind === 'arc')?.curve;
  assert.ok(circleArc && circleArc.kind === 'arc');
  const cx = circleArc.center[0], cy = circleArc.center[1];
  const farCircleArc = top.projection.edges.find(e => e.circle && Math.hypot(e.pieces[0]?.curve.kind === 'arc' ? e.pieces[0].curve.center[0] - cx : 0, e.pieces[0]?.curve.kind === 'arc' ? e.pieces[0].curve.center[1] - cy : 0) > 10)?.pieces.find(p => p.curve.kind === 'arc')?.curve;
  assert.ok(farCircleArc && farCircleArc.kind === 'arc');
  const rectSpec = { id: 'B', parentId: 'top', region: { shape: 'rect' as const, center: [cx, cy] as const, width: 18, height: 18 }, scale: 4 };
  const circSpec = { id: 'A', parentId: 'top', region: { shape: 'circle' as const, center: [farCircleArc.center[0], farCircleArc.center[1]] as const, radius: 10 }, scale: 2 };

  const detB = createDetailView(top, rectSpec);
  assert.equal(detB.label, 'DETAIL B (4:1)');
  assert.equal(formatDetailScaleLabel(2), '2:1');
  const bounds = detailRegionBounds(rectSpec.region);
  assert.deepEqual(bounds, { min: [cx - 9, cy - 9], max: [cx + 9, cy + 9] });
  assert.deepEqual(detB.projection.min, [cx - 9, cy - 9]);
  assert.deepEqual(detB.projection.max, [cx + 9, cy + 9]);
  assert.ok(detB.projection.edges.some(e => e.circle && Math.abs(e.circle.radius - 6) < 1e-6), 'hole circle inside rect detail survives');
  const farHolePresent = detB.projection.edges.some(e => e.pieces.some(p => p.curve.kind === 'arc' && Math.hypot(p.curve.center[0] - farCircleArc.center[0], p.curve.center[1] - farCircleArc.center[1]) < 1e-3));
  assert.equal(farHolePresent, false, 'other hole outside rect ROI must be clipped out');

  const empty = clipProjectionToRegion(top.projection, { shape: 'rect', center: [500, 500], width: 10, height: 10 });
  assert.equal(empty.edges.length, 0);

  const svg = renderSvg(doc, { details: [circSpec, rectSpec] });
  assert.ok(svg.includes('data-detail-callout="A"'));
  assert.ok(svg.includes('data-detail-callout="B"'));
  assert.ok(svg.includes('data-detail="A"'));
  assert.ok(svg.includes('data-detail="B"'));
  assert.ok(svg.includes('DETAIL A (2:1)'));
  assert.ok(svg.includes('DETAIL B (4:1)'));
  assert.ok(svg.includes('<clipPath id="detail-clip-A-0">'));
  assert.ok(svg.includes('<clipPath id="detail-clip-B-1">'));
  assert.ok(svg.includes('<circle '), 'circular detail border/callout ring');
  assert.ok(svg.includes('<rect '), 'rectangular detail border/callout rect');
});

test('detail labels keep their display text and resolve to distinct SVG clips', () => {
  const doc = projectFourViews(makePlateBreps());
  const labels = ['Detail A (top)', 'Detail A [top]'];
  const svg = renderSvg(doc, {
    details: labels.map(id => ({
      id,
      parentId: 'top',
      region: { shape: 'circle', center: [0, 0], radius: 10 },
      scale: 2,
    })),
  });
  const definitions = [...svg.matchAll(/<clipPath id="([^"]+)">/g)].map(match => match[1]);
  const references = [...svg.matchAll(/clip-path="url\(#([\w-]+)\)"/g)].map(match => match[1]);
  assert.equal(new Set(definitions).size, labels.length);
  assert.deepEqual(references, definitions);
  for (const label of labels) assert.ok(svg.includes('data-detail="' + label + '"'));
});
