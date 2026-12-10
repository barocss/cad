import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { projectBreps, projectFourViews, renderPng, renderSvg, curveSvg, type ProjectedCurve, type ProjectionDocument } from '../src/index.js';
import { bodyOperationCaseIds } from '../examples/body-operation-inputs.js';
import { buildBodyOperationCase } from '../examples/body-operation-fixtures.js';

const render = { width: 900, height: 700, padding: 40, hiddenLines: false } as const;
const smallRender = { width: 320, height: 240, padding: 16, hiddenLines: false } as const;
type WitnessRender = { width: number; height: number; padding: number; hiddenLines: false };
const modelTolerance = 1e-8;
function image(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) { const size = view.getUint32(at); if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size)); at += size + 12; }
  assert.equal(view.getUint8(24), 8); assert.equal(view.getUint8(25), 2); assert.equal(view.getUint8(28), 0);
  const width = view.getUint32(16), height = view.getUint32(20), rows = inflateSync(Buffer.concat(chunks)), stride = width * 3 + 1;
  assert.equal(rows.length, stride * height); for (let y = 0; y < height; y++) assert.equal(rows[y * stride], 0);
  return { width, height, pixel(x: number, y: number) { if (x < 0 || y < 0 || x >= width || y >= height) return undefined; const at = y * stride + 1 + 3 * x; return [...rows.subarray(at, at + 3)]; }, hasInk: rows.some((value, i) => i % stride !== 0 && value < 128) };
}
function projected(document: ProjectionDocument, point: readonly number[]): [number, number] {
  const p = document.views[0].projection;
  return [point.reduce((sum, value, k) => sum + value * p.right[k], 0), point.reduce((sum, value, k) => sum + value * p.up[k], 0)];
}
function pixelAt(document: ProjectionDocument, point: readonly number[], output: WitnessRender): [number, number] {
  const p = document.views[0].projection, [x, y] = projected(document, point), dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1];
  const scale = Math.min((output.width - 2 * output.padding) / dx, (output.height - 2 * output.padding) / dy);
  return [(output.width - dx * scale) / 2 - p.min[0] * scale + x * scale, (output.height + dy * scale) / 2 + p.min[1] * scale - y * scale];
}
function onSegment(point: readonly number[], a: readonly number[], b: readonly number[]): boolean {
  const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
  if (length2 === 0) return Math.hypot(point[0] - a[0], point[1] - a[1]) <= modelTolerance;
  const t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length2;
  return t >= -modelTolerance && t <= 1 + modelTolerance && Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy) <= modelTolerance;
}
function curveContains(curve: ProjectedCurve, point: readonly number[]): boolean {
  if (curve.kind !== 'arc') {
    const points = curve.kind === 'line' ? [curve.a, curve.b] : curve.points;
    return points.some((p, i) => i > 0 && onSegment(point, points[i - 1], p));
  }
  const { center, u, v, t0, t1 } = curve, determinant = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(determinant) < 1e-12) return false;
  const x = point[0] - center[0], y = point[1] - center[1], a = (x * v[1] - y * v[0]) / determinant, b = (u[0] * y - u[1] * x) / determinant, theta = Math.atan2(b, a);
  if (Math.hypot(center[0] + u[0] * Math.cos(theta) + v[0] * Math.sin(theta) - point[0], center[1] + u[1] * Math.cos(theta) + v[1] * Math.sin(theta) - point[1]) > modelTolerance) return false;
  const lo = Math.min(t0, t1), hi = Math.max(t0, t1), tolerance = modelTolerance / Math.max(1, Math.hypot(...u), Math.hypot(...v));
  return theta + 2 * Math.PI * Math.ceil((lo - theta - tolerance) / (2 * Math.PI)) <= hi + tolerance;
}
function visibleCurves(document: ProjectionDocument) { return document.views[0].projection.edges.filter(edge => !edge.faceGuide).flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false).map(piece => piece.curve)); }
async function outlineWitnesses(document: ProjectionDocument, points: readonly (readonly number[])[], output: WitnessRender) {
  const curves = visibleCurves(document), svg = renderSvg(document, output), png = image(await renderPng(document, output));
  assert.match(svg, /<g fill="none" stroke="#1e2026" stroke-width="1.6">/);
  for (const point of points) {
    const xy = projected(document, point), candidates = curves.filter(curve => curveContains(curve, xy));
    assert.ok(candidates.length > 0, `actual visible vectors must contain world probe ${point}`);
    assert.ok(candidates.some(curve => svg.includes(curveSvg(curve))), 'the black SVG layer emits the actual matching vector');
    const [px, py] = pixelAt(document, point, output); let ink = false;
    // At these 900x700 bounds, the R15 circle's 64-step chord sag is below0.4px.
    // A pixel center within sqrt(0.5)px of the stroke has coverage >=1.3-sqrt(0.5).
    // Its maximum white-background channel is below128. Sag plus that pixel
    // offset is below2px. Exact line witnesses have zero chord sag.
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const ix = Math.floor(px) + dx, iy = Math.floor(py) + dy;
      if (Math.hypot(ix + .5 - px, iy + .5 - py) > 2) continue;
      if (png.pixel(ix, iy)?.every(value => value <= 128)) ink = true;
    }
    assert.equal(ink, true, `actual CPU raster must retain the exterior at world probe ${point}`);
  }
}
async function fillWitnesses(document: ProjectionDocument, points: readonly (readonly number[])[], expected: readonly number[], output: WitnessRender) {
  const png = image(await renderPng(document, output));
  for (const point of points) { const [x, y] = pixelAt(document, point, output); assert.deepEqual(png.pixel(Math.floor(x), Math.floor(y)), expected); }
}
function continuousRim(document: ProjectionDocument, radius: number, y: number, start = 0, endAngle = 2 * Math.PI) {
  const period = 2 * Math.PI, tolerance = modelTolerance / radius, intervals: { lo: number; hi: number; curve: ProjectedCurve }[] = [], p = document.views[0].projection;
  const center = projected(document, [0, y, 0]), u = [radius * p.right[0], radius * p.up[0]], v = [radius * p.right[2], radius * p.up[2]], determinant = u[0] * v[1] - u[1] * v[0];
  assert.ok(Math.abs(determinant) > 1e-8, 'this fixed annular witness is not edge-on');
  const coefficients = (a: readonly number[]) => [(a[0] * v[1] - a[1] * v[0]) / determinant, (u[0] * a[1] - u[1] * a[0]) / determinant];
  for (const curve of visibleCurves(document)) if (curve.kind === 'arc' && Math.hypot(curve.center[0] - center[0], curve.center[1] - center[1]) <= modelTolerance) {
    const a = coefficients(curve.u), b = coefficients(curve.v);
    if (Math.abs(Math.hypot(...a) - 1) > tolerance || Math.abs(Math.hypot(...b) - 1) > tolerance || Math.abs(a[0] * b[0] + a[1] * b[1]) > tolerance) continue;
    const phase = Math.atan2(a[1], a[0]), sign = Math.sign(a[0] * b[1] - a[1] * b[0]), first = phase + sign * curve.t0, last = phase + sign * curve.t1, length = Math.abs(last - first);
    assert.ok(length <= period + tolerance);
    if (length >= period - tolerance) intervals.push({ lo: 0, hi: period, curve });
    else { const lo = ((Math.min(first, last) % period) + period) % period, hi = lo + length; intervals.push({ lo, hi: Math.min(hi, period), curve }); if (hi > period) intervals.push({ lo: 0, hi: hi - period, curve }); }
  }
  const svg = renderSvg(document, render); let end = start;
  for (const interval of intervals.sort((a, b) => a.lo - b.lo)) {
    if (interval.hi < start - tolerance || interval.lo > endAngle + tolerance) continue;
    assert.ok(interval.lo <= end + tolerance, 'the actual circular carrier has no missing visible angular interval');
    assert.ok(svg.includes(curveSvg(interval.curve)), 'the black SVG emits the actual continuous carrier span'); end = Math.max(end, interval.hi);
  }
  assert.ok(end >= endAngle - tolerance, 'the required actual circular carrier span remains complete');
}
function continuousDraftSlope(document: ProjectionDocument) {
  const a = projected(document, [20, 0, 0]), b = projected(document, [20, 10 * Math.tan(Math.PI / 18), 10]), dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy), tolerance = modelTolerance / length, intervals: { lo: number; hi: number }[] = [];
  for (const curve of visibleCurves(document)) if (curve.kind !== 'arc') {
    const points = curve.kind === 'line' ? [curve.a, curve.b] : curve.points;
    for (let i = 1; i < points.length; i++) if (points.slice(i - 1, i + 1).every(p => Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) <= modelTolerance * length)) {
      const t = points.slice(i - 1, i + 1).map(p => ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length ** 2); intervals.push({ lo: Math.min(...t), hi: Math.max(...t) });
    }
  }
  let end = 0; for (const interval of intervals.sort((a, b) => a.lo - b.lo)) { assert.ok(interval.lo <= end + tolerance, 'the actual tilted boundary has no missing interval'); end = Math.max(end, interval.hi); }
  assert.ok(end >= 1 - tolerance, 'the complete neutral-to-top sloped boundary remains visible');
}

for (const id of bodyOperationCaseIds) test(`${id}: real one/four/small vectors, CPU images and meaningful physical witnesses`, async () => {
  const fixture = buildBodyOperationCase(id), before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input), options = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const single = projectBreps(fixture.breps, { ...options, camera: fixture.camera }), four = projectFourViews(fixture.breps, options);
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const [document, width, height, padding] of [[single, 900, 700, 40], [four, 1000, 1000, 40], [single, 320, 240, 16]] as const) {
    const output = { width, height, padding, hiddenLines: false }, svg = renderSvg(document, output), png = image(await renderPng(document, output));
    assert.deepEqual([png.width, png.height], [width, height]); assert.equal(png.hasInk, true); assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
    assert.ok(document.views.every(view => view.projection.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false))));
  }
  const docs = new Map<string, ProjectionDocument>([['camera', single]]);
  for (const witness of fixture.metadata.proof.witnesses) {
    let document = docs.get(witness.view);
    if (!document) { document = projectBreps(fixture.breps, { ...options, view: witness.view as 'front' | 'top' | 'right' }); docs.set(witness.view, document); }
    for (const output of [render, smallRender]) {
      if (witness.kind === 'outline') await outlineWitnesses(document, witness.points, output);
      else await fillWitnesses(document, witness.points, witness.kind === 'material' ? [219, 234, 254] : [255, 255, 255], output);
    }
  }
  if (id === 'prep-tagged-revolve') {
    const front = docs.get('front')!; continuousRim(front, 5, 0); continuousRim(front, 15, 0); assert.match(renderSvg(front), / A 1 1 /);
    // Fixed native world point from the independent convex-rim witness; never its displaced chord probe.
    const q = [-9.22649934923196, 10, 11.826737071509717], theta = Math.atan2(q[2], q[0]);
    continuousRim(single, 15, 10, theta, 2.25);
    for (const output of [render, smallRender]) { await outlineWitnesses(single, [q], output); await fillWitnesses(front, [[10 * Math.cos(Math.PI / 8), 0, 10 * Math.sin(Math.PI / 8)]], [219, 234, 254], output); }
  }
  if (id === 'prep-shell-open-box') for (const output of [render, smallRender]) await fillWitnesses(docs.get('top')!, [[-1, 15, 20]], [255, 255, 255], output);
  if (id === 'prep-draft-one-wall') { const right = docs.get('right')!; continuousDraftSlope(right); for (const output of [render, smallRender]) { await fillWitnesses(right, [[20, .2, 5]], [255, 255, 255], output); await fillWitnesses(right, [[20, 10, 5]], [219, 234, 254], output); } }
  assert.equal(JSON.stringify(fixture.breps), before); assert.equal(JSON.stringify(fixture.input), inputBefore);
});
