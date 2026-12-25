import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import type { BrepProjection, Point, ProjectedCurve, ProjectedEdge } from '@barocss/cad';
import { faceGuideStrokes } from '../src/face-guide-strokes.js';
import { curvePoints, renderPng, renderSvg, type ProjectionDocument } from '../src/index.js';
const X: Point = [1, 0, 0], Y: Point = [0, 1, 0], Z: Point = [0, 0, 1];
const line = (a: [number, number], b: [number, number]): ProjectedCurve => ({ kind: 'line', a, b });
function guide(name: string, directions: readonly [Point, Point], curves: ProjectedCurve[]): ProjectedEdge {
  return { name, kind: 'curve', ends: null, circle: null, faceGuide: true, guideSource: { kind: 'normal-region-guide', bodyIndex: 0, face: 'fixture', directions, sampling: 'tessellation' }, pieces: curves.map(curve => ({ visible: true, curve })) };
}
function fixture(): BrepProjection {
  return { right: [-Math.SQRT1_2, Math.SQRT1_2, 0], up: [-1 / Math.sqrt(6), -1 / Math.sqrt(6), 2 / Math.sqrt(6)], toward: [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)], min: [0, 0], max: [100, 100], edges: [
    { name: 'ordinary', kind: 'curve', ends: null, circle: null, pieces: [{ visible: true, curve: { kind: 'polyline', points: [[10, 10], [90, 10], [90, 90], [10, 90], [10, 10]] } }] },
    guide('left', [X, Y], [line([50, 50], [30, 65]), line([30, 65], [10, 80])]),
    guide('right', [X, Z], [{ kind: 'polyline', points: [[50, 50], [70, 65], [90, 80]] }]),
    guide('lower', [Y, Z], [line([50, 50], [50, 10])]),
    guide('back-pair', [X, [0, -1, 0]], [line([50, 50], [90, 50])]),
    { name: 'native-join', kind: 'line', ends: null, circle: null, faceGuide: true, guideSource: { kind: 'native-tangent-join', bodyIndex: 0 }, pieces: [{ visible: true, curve: line([20, 20], [80, 20]) }] },
  ] };
}
const documentOf = (projection: BrepProjection): ProjectionDocument => ({ views: [{ id: 'camera', projection }], diagnostics: [] });
const totalLength = (plan: ReadonlyMap<ProjectedEdge, readonly ProjectedCurve[]>) => [...plan.values()].flat().reduce((sum, curve) => { const points = curvePoints(curve); return sum + points.slice(1).reduce((length, p, i) => length + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0); }, 0);
function rgb(bytes: Uint8Array, x: number, y: number): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset), width = view.getUint32(16), parts: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) { const size = view.getUint32(at); if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + size)); at += size + 12; }
  const raw = inflateSync(Buffer.concat(parts)), offset = y * (width * 3 + 1) + 1 + x * 3;
  return [...raw.subarray(offset, offset + 3)];
}
test('illustration joins logical chains before trimming and shares exactly one SVG/PNG stroke plan', async () => {
  const projection = fixture(), before = JSON.stringify(projection), doc = documentOf(projection);
  const sparse = faceGuideStrokes(projection, 1), continuous = faceGuideStrokes(projection, 1, 'continuous');
  assert.ok(totalLength(sparse) < totalLength(continuous) * .6);
  const left = projection.edges.find(edge => edge.name === 'left')!, back = projection.edges.find(edge => edge.name === 'back-pair')!, native = projection.edges.find(edge => edge.name === 'native-join')!;
  assert.equal(sparse.get(left)!.length, 2, 'one chain across two source fragments keeps only its junction and outer-end hints');
  assert.equal(sparse.has(back), false, 'mixed front/back normal-region pairs are omitted from illustration');
  assert.deepEqual(sparse.get(native), continuous.get(native), 'genuine native tangent joins retain the complete visible curve');
  const planned = documentOf({ ...projection, edges: projection.edges.map(edge => edge.faceGuide ? { ...edge, pieces: (sparse.get(edge) ?? []).map(curve => ({ visible: true, curve })) } : edge) });
  const render = { width: 120, height: 120, padding: 10, hiddenLines: false };
  assert.equal(renderSvg(doc, render), renderSvg(doc, { ...render, faceGuideStyle: 'illustration' }));
  assert.equal(renderSvg(doc, render), renderSvg(planned, { ...render, faceGuideStyle: 'continuous' }));
  const png = await renderPng(doc, render), full = await renderPng(doc, { ...render, faceGuideStyle: 'continuous' });
  assert.deepEqual(png, await renderPng(planned, { ...render, faceGuideStyle: 'continuous' }));
  assert.deepEqual(rgb(png, 40, 45), [255, 255, 255], 'the middle of a logical guide is omitted');
  assert.ok(rgb(full, 40, 45)[0] < 255, 'continuous style retains the same source guide at that point');
  const svg = renderSvg(doc, render);
  assert.doesNotMatch(svg, /stroke-dasharray/);
  assert.match(svg, /stroke="#6f7580" stroke-width="0.9" stroke-linecap="round"/);
  const originalOutline = renderSvg(documentOf({ ...projection, edges: projection.edges.filter(edge => !edge.faceGuide) }), render).match(/<g data-edge="ordinary">.*?<\/g>/)![0];
  assert.ok(svg.includes(originalOutline), 'ordinary vector geometry and style are unchanged');
  assert.equal(JSON.stringify(projection), before);
});
test('illustration preserves real occluded gaps and does not form a junction across different bodies', () => {
  const projection = fixture(), left = projection.edges.find(edge => edge.name === 'left')!;
  const visible = [line([50, 50], [40, 57.5]), line([25, 68.75], [10, 80])];
  const withGap = { ...projection, edges: projection.edges.map(edge => edge === left ? { ...edge, pieces: [{ visible: true, curve: visible[0] }, { visible: false, curve: line([40, 57.5], [25, 68.75]) }, { visible: true, curve: visible[1] }] } : edge) };
  const gappedLeft = withGap.edges.find(edge => edge.name === 'left')!, plan = faceGuideStrokes(withGap, 1);
  const segmentDistance = (p: readonly number[], curve: ProjectedCurve) => {
    assert.equal(curve.kind, 'line'); if (curve.kind !== 'line') return Infinity;
    const dx = curve.b[0] - curve.a[0], dy = curve.b[1] - curve.a[1], length2 = dx * dx + dy * dy;
    const t = Math.max(0, Math.min(1, ((p[0] - curve.a[0]) * dx + (p[1] - curve.a[1]) * dy) / length2));
    return Math.hypot(p[0] - curve.a[0] - t * dx, p[1] - curve.a[1] - t * dy);
  };
  assert.ok(plan.get(gappedLeft)!.length > 0);
  for (const curve of plan.get(gappedLeft)!) for (const p of curvePoints(curve)) assert.ok(visible.some(source => segmentDistance(p, source) < 1e-9), 'every sparse stroke stays inside an original visible fragment');
  const separated = { ...projection, edges: projection.edges.map((edge, index) => edge.guideSource?.kind === 'normal-region-guide' ? { ...edge, guideSource: { ...edge.guideSource, bodyIndex: index } } : edge) };
  for (const [edge, curves] of faceGuideStrokes(separated, 1)) if (edge.guideSource?.kind === 'normal-region-guide') for (const curve of curves) for (const p of curvePoints(curve)) assert.ok(Math.hypot(p[0] - 50, p[1] - 50) > 25, 'overlapping body projections do not manufacture a shared Y junction');
  assert.throws(() => renderSvg(documentOf(projection), { faceGuideStyle: 'unknown' as never }), /faceGuideStyle/);
});

test('#5427 faceGuideStrokes validates positive finite scale and rejects non-finite curves in continuous mode', () => {
  const projection = fixture();
  for (const badScale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => faceGuideStrokes(projection, badScale, 'illustration'),
      /scale must be a finite positive number/i,
      `illustration mode must reject scale=${String(badScale)}`,
    );
    assert.throws(
      () => faceGuideStrokes(projection, badScale, 'continuous'),
      /scale must be a finite positive number/i,
      `continuous mode must reject scale=${String(badScale)}`,
    );
  }

  const badCurveProj: BrepProjection = {
    ...projection,
    edges: [
      guide('nan-guide', [X, Y], [line([Number.NaN, 0], [Number.POSITIVE_INFINITY, 10])]),
    ],
  };
  assert.throws(
    () => faceGuideStrokes(badCurveProj, 1, 'continuous'),
    /finite/i,
    'continuous mode must reject non-finite line points instead of leaking them',
  );
  assert.throws(
    () => faceGuideStrokes(badCurveProj, 1, 'illustration'),
    /finite/i,
    'illustration mode must reject non-finite line points consistently',
  );
});
