import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCurve, type Curve } from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, ProjectionSceneError, renderSvg, renderPng, curvePoints, curveSvg, encodePng, type ProjectionItem } from '../src/index.js';
import { exactQuarterCircle, mixedFixture, rearLine, sheetSurface } from '../examples/mixed-fixture.js';
const top = { toward: [0, 0, 1], up: [0, 1, 0] } as const;
const dimensions = (bytes: Uint8Array) => { const view = new DataView(bytes.buffer, bytes.byteOffset); return [view.getUint32(16), view.getUint32(20)]; };

test('native, free curve, sampled spline, UV-trimmed sheet and indexed mesh share one scene', async () => {
  const items = mixedFixture(), before = JSON.stringify(items);
  const document = projectGeometry(items, { view: top });
  assert.equal(document.complete, true); assert.equal(document.partial, false);
  assert.equal(document.views.length, 1);
  for (const receipt of document.coverage) {
    if (receipt.id === 'hidden-source') { assert.equal(receipt.status, 'empty'); assert.equal(receipt.skipped, true); continue; }
    assert.equal(receipt.status, 'projected', receipt.id);
    assert.ok(receipt.views[0].edges > 0, receipt.id);
  }
  assert.ok(document.diagnostics.some(d => d.item === 'spline' || d.edge?.startsWith('spline/')));
  assert.ok(document.coverage.find(c => c.id === 'mesh')!.diagnostics.length > 0);
  const svg = renderSvg(document);
  assert.ok(!svg.includes('stroke-dasharray'));
  assert.match(renderSvg(document, { hiddenLines: true }), /stroke-dasharray/);
  assert.deepEqual(dimensions(await renderPng(document)), [500, 500]);
  const four = projectGeometryFourViews(items);
  assert.deepEqual(four.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
  assert.deepEqual(dimensions(await renderPng(four)), [1000, 1000]);
  assert.equal(JSON.stringify(items), before);
});

test('a trimmed surface hides a rear free curve outside its real UV hole', () => {
  const document = projectGeometry([
    { id: 'rear', kind: 'curve', curve: rearLine() },
    { id: 'sheet', kind: 'surface', surface: sheetSurface(), trims: [
      { keep: 'inside', uv: [[.1, .1], [.9, .1], [.9, .9], [.1, .9]] },
      { keep: 'outside', uv: [[.4, .4], [.6, .4], [.6, .6], [.4, .6]] },
    ] },
  ], { view: top });
  const edge = document.views[0].projection.edges.find(e => e.name === 'rear/curve');
  assert.ok(edge);
  for (const x of [-10, 0, 10]) assert.ok(edge.pieces.some(p => p.visible && curvePoints(p.curve).some((a, i, points) => i > 0 && x >= Math.min(a[0], points[i - 1][0]) - .02 && x <= Math.max(a[0], points[i - 1][0]) + .02)), `visible through opening or outside sheet at x=${x}`);
  for (const x of [-5, 5]) assert.ok(edge.pieces.some(p => !p.visible && curvePoints(p.curve).some((a, i, points) => i > 0 && x >= Math.min(a[0], points[i - 1][0]) - .02 && x <= Math.max(a[0], points[i - 1][0]) + .02)), `hidden behind trimmed sheet at x=${x}`);
});

test('trimmed recognized rational circular curves keep analytic interval endpoints', () => {
  const curve = exactQuarterCircle(), document = projectGeometry([{ id: 'arc', kind: 'curve', curve, interval: [.15, .8] }], { view: top });
  const pieces = document.views[0].projection.edges.find(e => e.name === 'arc/curve')!.pieces;
  assert.ok(pieces.length > 0); assert.ok(pieces.every(p => p.curve.kind === 'arc'));
  const sampled = pieces.flatMap(p => curvePoints(p.curve));
  for (const parameter of [.15, .8]) {
    const expected = evaluateCurve(curve, parameter);
    assert.ok(sampled.some(point => Math.hypot(point[0] - expected[0], point[1] - expected[1]) < 1e-8));
  }
  assert.match(renderSvg(document), / A 1 1 /);
});

test('edge-on free lines remain explicit pointlike projections and render a dot', async () => {
  const curve: Curve = { kind: 'curve', id: 'axis', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 10]], weights: [1, 1] };
  const document = projectGeometry([{ id: 'point', kind: 'curve', curve }], { view: top });
  assert.equal(document.coverage[0].status, 'projected');
  assert.equal(document.coverage[0].views[0].pointLike, true);
  assert.match(renderSvg(document), /stroke-linecap="round"/);
  const image = await renderPng(document, { width: 120, height: 120 });
  assert.notDeepEqual(image, await encodePng(new Uint8ClampedArray(120 * 120 * 4).fill(255), 120, 120));
});

test('strict scenes reject partial failures and report mode retains explicit incomplete coverage', () => {
  const items: ProjectionItem[] = [
    { id: 'good', kind: 'curve', curve: rearLine() },
    { id: 'broken', kind: 'mesh', positions: [0, 0, NaN], indices: [0, 1, 2], open: true },
    { id: 'hidden', kind: 'hidden' },
  ];
  assert.throws(() => projectGeometry(items), (error: unknown) => error instanceof ProjectionSceneError && error.coverage.some(c => c.id === 'broken' && c.status === 'failed') && error.document?.complete === false);
  const document = projectGeometry(items, { strict: false });
  assert.equal(document.complete, false); assert.equal(document.partial, true);
  assert.equal(document.coverage.find(c => c.id === 'good')!.status, 'projected');
  assert.equal(document.coverage.find(c => c.id === 'hidden')!.skipped, true);
  assert.ok(document.diagnostics.some(d => d.item === 'broken'));
  assert.throws(() => projectGeometry([{ id: 'a', kind: 'hidden' }, { id: 'a', kind: 'hidden' }]), /unique/);
  assert.throws(() => projectGeometry([{ id: 'bad-hidden', kind: 'curve', curve: rearLine(), hidden: 'false' } as unknown as ProjectionItem]), /boolean/);
  assert.throws(() => projectGeometry([{ id: 'good', kind: 'curve', curve: rearLine() }], { prefixes: ['other'] } as never), /identities/);
});

test('hidden-only and deliberately fully-trimmed scenes are legitimate explicit empty outputs', () => {
  const hidden = projectGeometry([{ id: 'source-with-no-visible-geometry', kind: 'hidden' }]);
  assert.equal(hidden.complete, true); assert.equal(hidden.coverage[0].skipped, true);
  const empty = projectGeometry([{ id: 'cut-away', kind: 'surface', surface: sheetSurface(), trims: [{ keep: 'outside', uv: [[0, 0], [1, 0], [1, 1], [0, 1]] }] }], { view: top });
  assert.equal(empty.complete, true); assert.equal(empty.coverage[0].status, 'empty'); assert.ok(empty.coverage[0].reason);
});

test('circle-like rational weights cannot promote a distorted pole to exact-circle output', () => {
  const curve = exactQuarterCircle();
  curve.controlPoints[1][0] += 3;
  const document = projectGeometry([{ id: 'distorted', kind: 'curve', curve }], { view: top });
  assert.equal(document.complete, true);
  assert.ok(document.views[0].projection.edges.find(e => e.name === 'distorted/curve')!.pieces.some(p => p.curve.kind === 'polyline'));
  assert.ok(document.coverage[0].diagnostics.some(d => d.code === 'POLYLINE_APPROXIMATION'));
});

test('self-intersecting UV trims produce an explicit item failure', () => {
  const document = projectGeometry([{ id: 'crossed', kind: 'surface', surface: sheetSurface(), trims: [{ keep: 'inside', uv: [[.1, .1], [.9, .9], [.1, .9], [.9, .1]] }] }], { strict: false, view: top });
  assert.equal(document.complete, false); assert.equal(document.partial, true);
  assert.equal(document.coverage[0].status, 'failed');
  assert.ok(document.coverage[0].reason);
});

test('tiny nondegenerate triangles are both retained or explicitly refused', () => {
  // Both triangles lie below the native mesh weld size; a sampled adapter must not keep only a subset.
  const step = 5e-13, offset = 4e-12;
  const document = projectGeometry([{ id: 'tiny', kind: 'mesh', positions: [0, 0, 0, step, 0, 0, 0, step, 0, offset, 0, 0, offset + step, 0, 0, offset, step, 0], indices: null, open: true }], { strict: false, view: top });
  if (!document.complete) {
    assert.equal(document.partial, true); assert.equal(document.coverage[0].status, 'failed'); assert.ok(document.coverage[0].reason); return;
  }
  const names = document.views[0].projection.edges.map(e => e.name);
  assert.ok(names.some(name => name.startsWith('tiny/triangle0.')), 'first source triangle has named projected edges');
  assert.ok(names.some(name => name.startsWith('tiny/triangle1.')), 'second source triangle has named projected edges');
  assert.ok(document.coverage[0].diagnostics.some(d => d.code === 'TRIANGLE_SHEETS'));
});


test('a higher-degree curve collapsed along the viewing axis renders a round dot', async () => {
  const curve: Curve = { kind: 'curve', id: 'axial-spline', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 2], [0, 0, 7], [0, 0, 10]], weights: [1, 1, 1, 1] };
  const document = projectGeometry([{ id: 'collapsed', kind: 'curve', curve }], { view: top });
  assert.equal(document.complete, true);
  assert.equal(document.coverage[0].status, 'projected');
  assert.equal(document.coverage[0].views[0].pointLike, true);
  const pieces = document.views[0].projection.edges.find(e => e.name === 'collapsed/curve')!.pieces;
  assert.ok(pieces.some(piece => piece.curve.kind === 'polyline'));
  for (const piece of pieces) if (piece.curve.kind === 'polyline') assert.match(curveSvg(piece.curve), /stroke-linecap="round"/);
  assert.match(renderSvg(document), /stroke-linecap="round"/);
  const image = await renderPng(document, { width: 120, height: 120 });
  assert.notDeepEqual(image, await encodePng(new Uint8ClampedArray(120 * 120 * 4).fill(255), 120, 120));
});

test('a narrow off-grid UV hole preserves its actual visible interval independent of surface grid', () => {
  // 0.01 mm is narrower than the former uniform visibility spacing and run-merge threshold.
  for (const surfaceSegments of [8, 12]) {
    const document = projectGeometry([
      { id: 'rear', kind: 'curve', curve: rearLine() },
      { id: 'small-opening', kind: 'surface', surface: sheetSurface(), trims: [{ keep: 'outside', uv: [[.51225, .49975], [.51275, .49975], [.51275, .50025], [.51225, .50025]] }] },
    ], { view: top, surfaceSegments });
    assert.equal(document.complete, true);
    const edge = document.views[0].projection.edges.find(e => e.name === 'rear/curve');
    assert.ok(edge);
    const intervals = edge.pieces.flatMap(piece => piece.curve.kind === 'line' ? [{ visible: piece.visible, lo: Math.min(piece.curve.a[0], piece.curve.b[0]), hi: Math.max(piece.curve.a[0], piece.curve.b[0]) }] : []);
    const includes = (lo: number, hi: number, x: number) => lo <= x + 1e-8 && hi >= x - 1e-8;
    const opening = intervals.find(piece => piece.visible && includes(piece.lo, piece.hi, .25));
    assert.ok(opening, `the off-grid opening is visible with surfaceSegments=${surfaceSegments}`);
    assert.ok(Math.abs(opening.lo - .245) < 1e-4, `opening starts at ${opening.lo}`);
    assert.ok(Math.abs(opening.hi - .255) < 1e-4, `opening ends at ${opening.hi}`);
    assert.ok(Math.abs(opening.hi - opening.lo - .01) < 1e-4);
    for (const x of [.2, .3]) assert.ok(intervals.some(piece => !piece.visible && includes(piece.lo, piece.hi, x)), `the neighboring sheet hides x=${x}`);
  }
});
