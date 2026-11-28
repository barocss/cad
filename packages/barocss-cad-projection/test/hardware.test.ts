import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { projectBreps, projectFourViews, renderPng, renderSvg, curveSvg, type ProjectedCurve, type ProjectionDocument } from '../src/index.js';
import { buildHardwareCase } from '../examples/hardware-fixtures.js';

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
    // TOP extent100mm gives scale<=6.2px/mm. The R50 outer circle's
    // 64-step chord sag is <=50*(1-cos(pi/64))*6.2<0.374px.
    // R38 tooth-tip arcs and the small image have a smaller bound.
    // The connector TOP extent40mm gives scale<=20.5px/mm; its R1.28
    // arcs have chord sag<.032px. The same2px/RGB128 bound applies.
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
// The separate external final check retains all40 independent TOP native/world/SVG/PNG witnesses.
// This package regression uses a bounded subset plus real outer-rim, void and material probes.
test('literal internal gear: real one/four/small CPU outputs and physical TOP outlines', async () => {
  const fixture = buildHardwareCase('r12b-internal-m2-z40');
  const before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input);
  const options = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const single = projectBreps(fixture.breps, { ...options, camera: fixture.camera });
  const four = projectFourViews(fixture.breps, options);
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const [document, output] of [[single, render], [four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }], [single, smallRender]] as const) {
    const svg = renderSvg(document, output), png = image(await renderPng(document, output));
    assert.deepEqual([png.width, png.height], [output.width, output.height]);
    assert.equal(png.hasInk, true); assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
    assert.ok(document.views.every(view => view.projection.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false))));
  }
  const top = projectBreps(fixture.breps, { ...options, view: 'top' });
  const tips = [0, 10, 20, 30].map(tooth => [38 * Math.cos(2 * Math.PI * tooth / 40), 38 * Math.sin(2 * Math.PI * tooth / 40), 10]);
  const outer = Array.from({ length: 8 }, (_, i) => { const angle = (i + .5) * Math.PI / 4; return [50 * Math.cos(angle), 50 * Math.sin(angle), 10]; });
  for (const output of [render, smallRender]) {
    await outlineWitnesses(top, [...tips, ...outer], output);
    await fillWitnesses(top, [[0, 0, 10]], [255, 255, 255], output);
    await fillWitnesses(top, [[46, 0, 10]], [219, 234, 254], output);
  }
  assert.match(renderSvg(top, render), / A 1 1 /, 'native rational circular boundaries stay vector arcs');
  assert.equal(JSON.stringify(fixture.breps), before); assert.equal(JSON.stringify(fixture.input), inputBefore);
});

// Distinct native circle centers/radii bind the two close perimeters before raster checks.
// Their true lateral gap is subpixel at the small size; a white gap is not required.
test('literal connector: both fresh native outputs retain distinct stadium rims and material', async () => {
  const fixture = buildHardwareCase('r12c-connector-usb-c-opening');
  const before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input);
  const options = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const single = projectBreps(fixture.breps, { ...options, camera: fixture.camera });
  const four = projectFourViews(fixture.breps, options);
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const [document, output] of [[single, render], [four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }], [single, smallRender]] as const) {
    const svg = renderSvg(document, output), png = image(await renderPng(document, output));
    assert.deepEqual([png.width, png.height], [output.width, output.height]);
    assert.equal(png.hasInk, true); assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
  }
  const top = projectBreps(fixture.breps, { ...options, view: 'top' });
  const rims = [
    { radius: 1.28, centers: [17.11, 22.89], z: 10, flats: [8.72, 11.28] },
    { radius: 1.2, centers: [17.075, 22.925], z: 10.31, flats: [8.8, 11.2] },
  ];
  const points: number[][] = [];
  for (const rim of rims) {
    for (const [side, angles] of [[0, [3 * Math.PI / 4, Math.PI, 5 * Math.PI / 4]], [1, [-Math.PI / 4, 0, Math.PI / 4]]] as const) {
      for (const angle of angles) {
        const world = [rim.centers[side] + rim.radius * Math.cos(angle), 10 + rim.radius * Math.sin(angle), rim.z];
        const edges = top.views[0].projection.edges.filter(edge => edge.circle && Math.abs(edge.circle.radius - rim.radius) <= modelTolerance && Math.hypot(...edge.circle.center.map((value, axis) => value - [rim.centers[side], 10, rim.z][axis])) <= modelTolerance);
        const actual = edges.flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false && piece.curve.kind === 'arc' && curveContains(piece.curve, projected(top, world))));
        assert.ok(actual.length, 'the intended native circle, rather than the adjacent close rim, must be visibly emitted');
        for (const output of [render, smallRender]) assert.ok(actual.some(piece => renderSvg(top, output).includes(curveSvg(piece.curve))));
        points.push(world);
      }
    }
    points.push(...rim.flats.map(y => [20, y, rim.z]));
  }
  for (const output of [render, smallRender]) {
    await outlineWitnesses(top, points, output);
    await outlineWitnesses(single, [[20, 8.8, 10.31]], output);
    await fillWitnesses(top, [[20, 10, 10.31], [5, 5, 10]], [219, 234, 254], output);
    await fillWitnesses(top, [[-1, 10, 10]], [255, 255, 255], output);
  }
  assert.equal(JSON.stringify(fixture.breps), before); assert.equal(JSON.stringify(fixture.input), inputBefore);
});
