import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, type BrepProjection, type ProjectedCurve } from '@barocss/cad';
import {
  buildDrawingDxfDocument,
  clipCurveToAxisSlab,
  clipCurveToRegion,
  clipSegmentToDisk,
  clipSegmentToRect,
  createAlignedSectionView,
  createAuxiliaryView,
  detectSilhouetteExtrema,
  encodePng,
  generateSectionHatchSegments,
  inspectionMeshesFromBreps,
  projectFourViews,
  renderInspectionSheet,
  renderPdf,
  renderVisualDiff,
  resolveSheetSizeMm,
  sampleClosedSpline2D,
  type DrawingSheetInput,
} from '../src/index.js';

function makeBoxBreps() {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  });
  return part.outputs.map(o => o.brep);
}

const POISON_ARCS: readonly ProjectedCurve[] = [
  { kind: 'arc', center: [0, 0], u: [10, 0], v: [0, 10], t0: 0, t1: Number.POSITIVE_INFINITY },
  { kind: 'arc', center: [0, 0], u: [10, 0], v: [0, 0], t0: 0, t1: 1e9 },
  { kind: 'arc', center: [Number.NaN, 0], u: [10, 0], v: [0, 10], t0: 0, t1: Math.PI },
  { kind: 'line', a: [Number.NaN, 0], b: [10, 10] },
  { kind: 'polyline', points: [[0, 0], [Number.POSITIVE_INFINITY, 5]] },
];

test('projection sweep: detail & break-view clippers reject unbounded/non-finite curves and bad bounds', () => {
  const t0 = performance.now();
  const circleRegion = { shape: 'circle' as const, center: [0, 0] as const, radius: 15 };
  const rectRegion = { shape: 'rect' as const, center: [0, 0] as const, width: 20, height: 20 };

  for (const curve of POISON_ARCS) {
    assert.throws(() => clipCurveToRegion(curve, circleRegion));
    assert.throws(() => clipCurveToRegion(curve, rectRegion));
    assert.throws(() => clipCurveToAxisSlab(curve, 0, -10, 10, 0));
  }

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -5]) {
    assert.throws(() => clipSegmentToDisk([0, 0], [10, 0], [0, 0], bad));
    assert.throws(() => clipSegmentToRect([0, 0], [10, 0], [0, 0], bad, 10));
    assert.throws(() => clipSegmentToRect([0, 0], [10, 0], [0, 0], 10, bad));
  }
  assert.throws(() => clipSegmentToDisk([Number.NaN, 0], [10, 0], [0, 0], 10));
  assert.throws(() => clipSegmentToRect([0, Number.POSITIVE_INFINITY], [10, 0], [0, 0], 10, 10));

  const validLine: ProjectedCurve = { kind: 'line', a: [0, 0], b: [10, 0] };
  assert.throws(() => clipCurveToAxisSlab(validLine, 0, Number.NaN, 10, 0));
  assert.throws(() => clipCurveToAxisSlab(validLine, 0, 0, Number.NaN, 0));
  assert.throws(() => clipCurveToAxisSlab(validLine, 0, 0, 10, Number.NaN));
  assert.throws(() => clipCurveToAxisSlab(validLine, 0, 0, 10, Number.POSITIVE_INFINITY));
  // Half-open slab (-Infinity..5) remains supported
  assert.equal(clipCurveToAxisSlab(validLine, 0, Number.NEGATIVE_INFINITY, 5, 0).length, 1);

  assert.ok(performance.now() - t0 < 500);
});

test('projection sweep: sheet-layout prototype safety, hatch guards, and O(1) silhouette extrema', () => {
  const t0 = performance.now();

  for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
    assert.throws(
      () => resolveSheetSizeMm(protoKey as never),
      /SHEET_SIZE_UNKNOWN|Unknown sheet size/i,
    );
  }

  const square: readonly (readonly [number, number])[] = [[0, 0], [20, 0], [20, 20], [0, 20]];
  // Prototype keys fall back cleanly to steel preset rather than returning Object.prototype methods
  const protoHatch = generateSectionHatchSegments([square], { material: 'toString' as never });
  assert.ok(protoHatch.length > 0);
  for (const seg of protoHatch) {
    assert.ok(Number.isFinite(seg.a[0]) && Number.isFinite(seg.a[1]));
    assert.ok(Number.isFinite(seg.b[0]) && Number.isFinite(seg.b[1]));
  }

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => generateSectionHatchSegments([square], { angleDeg: bad }));
    assert.throws(() => generateSectionHatchSegments([square], { spacingMm: bad }));
  }
  assert.throws(() => generateSectionHatchSegments([square], { spacingMm: 0 }));
  assert.throws(() => generateSectionHatchSegments([square], { spacingMm: -2 }));
  assert.throws(() => generateSectionHatchSegments([[[0, 0], [Number.NaN, 0], [10, 10]]]));

  // Silhouette extrema rejects huge/non-finite arcs and stays O(1) on valid multi-turn arcs
  for (const curve of POISON_ARCS.filter(c => c.kind === 'arc')) {
    const fakeProj: BrepProjection = {
      edges: [{ name: 'e1', kind: 'circle', pieces: [{ visible: true, curve }] }],
      min: [-20, -20],
      max: [20, 20],
      view: { toward: [0, 0, 1], up: [0, 1, 0] },
    };
    assert.throws(() => detectSilhouetteExtrema(fakeProj));
  }
  const multiTurnProj: BrepProjection = {
    edges: [{
      name: 'coil',
      kind: 'circle',
      pieces: [{ visible: true, curve: { kind: 'arc', center: [0, 0], u: [10, 0], v: [0, 10], t0: 0, t1: 40 * Math.PI } }],
    }],
    min: [-10, -10],
    max: [10, 10],
    view: { toward: [0, 0, 1], up: [0, 1, 0] },
  };
  const extrema = detectSilhouetteExtrema(multiTurnProj);
  assert.ok(extrema !== null);
  assert.ok(Math.abs(extrema.top.point[1] - 10) < 1e-6);
  assert.ok(Math.abs(extrema.bottom.point[1] + 10) < 1e-6);

  assert.ok(performance.now() - t0 < 500);
});

test('projection sweep: DXF and PDF reject unbounded arcs and non-finite hatch parameters without hanging', () => {
  const breps = makeBoxBreps();
  const baseDoc = projectFourViews(breps);
  const badSheet: DrawingSheetInput = {
    projection: baseDoc,
    sectionHatches: [
      {
        viewId: baseDoc.views[0].id,
        loops: [[[0, 0], [10, 0], [10, 10], [0, 10]]],
        angleDeg: Number.NaN,
      },
    ],
  };
  assert.throws(() => buildDrawingDxfDocument(badSheet));
  assert.throws(() => buildDrawingDxfDocument({
    projection: baseDoc,
    sectionHatches: [
      {
        viewId: baseDoc.views[0].id,
        loops: [[[0, 0], [10, 0], [10, 10], [0, 10]]],
        spacingMm: -1,
      },
    ],
  }));
  assert.throws(() => buildDrawingDxfDocument({
    projection: baseDoc,
    sectionHatches: [
      {
        viewId: baseDoc.views[0].id,
        loops: [[[Number.NaN, 0], [10, 0], [10, 10]]],
      },
    ],
  }));

  // Poisoned arc injected into a projection document is rejected cleanly by both DXF and PDF
  const poisonedView = {
    ...baseDoc.views[0],
    projection: {
      ...baseDoc.views[0].projection,
      edges: [
        {
          name: 'bad_arc',
          kind: 'circle' as const,
          pieces: [{ visible: true, curve: POISON_ARCS[0] }],
        },
      ],
    },
  };
  const poisonedDoc = { ...baseDoc, views: [poisonedView] };
  assert.throws(() => buildDrawingDxfDocument(poisonedDoc));
  assert.throws(() => renderPdf(poisonedDoc));
});

test('projection sweep: section-views, diff, inspect, and encodePng reject non-finite/out-of-range options', async () => {
  const breps = makeBoxBreps();

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -2]) {
    assert.throws(() => sampleClosedSpline2D([[0, 0], [10, 0], [5, 10]], bad));
  }
  const hugePoints = Array.from({ length: 4097 }, (_, i): [number, number] => [Math.cos(i), Math.sin(i)]);
  assert.throws(() => sampleClosedSpline2D(hugePoints));

  assert.throws(() => createAuxiliaryView(breps, { planeNormal: [Number.POSITIVE_INFINITY, 0, 0] }));
  assert.throws(() => createAuxiliaryView(breps, { planeNormal: [1, 0, 0], planeOrigin: [Number.NaN, 0, 0] }));
  assert.throws(() => createAlignedSectionView(breps, { pivot: [0, 0], armA: [Number.POSITIVE_INFINITY, 0], armB: [0, 10] }));
  assert.throws(() => createAlignedSectionView(breps, { pivot: [Number.NaN, 0], armA: [10, 0], armB: [0, 10] }));

  for (const badSeg of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 300, 1.5]) {
    await assert.rejects(() => renderVisualDiff(breps, breps, { segmentsPerQuarter: badSeg }));
  }
  for (const badTol of [Number.NaN, Number.POSITIVE_INFINITY, -0.1]) {
    await assert.rejects(() => renderVisualDiff(breps, breps, { depthTolerance: badTol }));
  }

  const meshes = inspectionMeshesFromBreps(breps, 8);
  for (const badSeg of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 300]) {
    await assert.rejects(() => renderInspectionSheet(meshes, breps, { segmentsPerQuarter: badSeg }));
  }
  for (const badPx of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    await assert.rejects(() => renderInspectionSheet(meshes, breps, { labelMinPixels: badPx }));
    await assert.rejects(() => renderInspectionSheet(meshes, breps, { edgeLabelMinPixels: badPx }));
  }

  const buf = new Uint8ClampedArray(16);
  await assert.rejects(() => encodePng(buf, Number.NaN, 2));
  await assert.rejects(() => encodePng(buf, Number.POSITIVE_INFINITY, 2));
  await assert.rejects(() => encodePng(buf, -2, 2));
  await assert.rejects(() => encodePng(buf, 0, 2));
  await assert.rejects(() => encodePng(buf, 3, 2));
});
