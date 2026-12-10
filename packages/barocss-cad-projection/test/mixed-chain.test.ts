import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { brepMassProperties, checkBrep, type Point } from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderSvg, renderPng, curvePoints, type ProjectionDocument } from '../src/index.js';
import { buildChainCase } from '../examples/chain-fixtures.js';
import { buildMixedChain, mixedChainFrame, mixedChainPoint, mixedChainPosition, mixedChainTopIntersection } from '../examples/mixed-chain-fixture.js';
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, v, k) => sum + v * b[k], 0);
// This fixture crosses vertical edges of the orthogonal sheet, not general curved silhouettes.
// Kernel barycentric coverage tau=1e-7 and actual sheet triangle diameter D<1/6+4e-15 mm
// give 2*tau*D; add the 30-round midpoint bracket bound 6/2^31, the
// 1e-12 parameter stop (6e-12/2 mm), and frame roundoff <1.90e-13 mm.
// Total <3.614e-8 mm. The 1e-7 mm assertion is <1.667e-8 in line parameter.
const windowEndpointToleranceMm = 1e-7;
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, `${a} differs from ${b}`);
function projected(point: Point): [number, number] { return [dot(point, mixedChainFrame.right), dot(point, mixedChainFrame.up)]; }
function contains(polygon: readonly (readonly number[])[], p: readonly number[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
function colorAt(document: ProjectionDocument, right: number, up: number) {
  const p = projected(mixedChainPosition(right, up, 0));
  return document.views[0].fills?.find(fill => fill.polygons.some(polygon => contains(polygon, p)))?.color;
}
function image(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) { const n = view.getUint32(at); if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + n)); at += n + 12; }
  const width = view.getUint32(16), height = view.getUint32(20), rows = inflateSync(Buffer.concat(chunks));
  return { width, height, pixel(x: number, y: number) { const at = y * (width * 3 + 1) + 1 + 3 * x; return [...rows.subarray(at, at + 3)]; } };
}
function pixelAt(document: ProjectionDocument, bytes: Uint8Array, right: number, up: number) {
  const png = image(bytes), p = document.views[0].projection, [x, y] = projected(mixedChainPosition(right, up, 0)), dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1];
  const scale = Math.min((png.width - 80) / dx, (png.height - 80) / dy), ox = (png.width - dx * scale) / 2 - p.min[0] * scale, oy = (png.height + dy * scale) / 2 + p.min[1] * scale;
  return png.pixel(Math.floor(ox + x * scale), Math.floor(oy - y * scale));
}

test('actual repeated authored chain and all mixed representations retain identity across views', async () => {
  const fixture = buildMixedChain(), before = JSON.stringify(fixture), { items, fills, camera } = fixture;
  assert.equal(fixture.native.brep.bodies.length, 2); assert.equal(checkBrep(fixture.native.brep).valid, true);
  assert.deepEqual(checkBrep(fixture.native.brep).topology.map(body => body.genus), [0, 0]);
  close(brepMassProperties(fixture.native.brep, 1).volume, 5600);
  assert.deepEqual(items.map(item => item.kind), ['brep', 'curve', 'surface', 'mesh']);
  const document = projectGeometry(items, { camera, fills }), four = projectGeometryFourViews(items, { fills });
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const doc of [document, four]) {
    assert.equal(doc.complete, true); assert.equal(doc.partial, false);
    assert.deepEqual(doc.coverage.map(c => c.id), items.map(item => item.id));
    assert.ok(doc.coverage.every(c => c.status === 'projected' && c.views.length === doc.views.length && c.views.every(view => view.edges > 0)));
    assert.ok(doc.coverage.find(c => c.id === 'raw-mesh')!.diagnostics.some(d => d.code === 'TRIANGLE_GEOMETRY'));
    assert.ok(doc.coverage.find(c => c.id === 'window-sheet')!.diagnostics.length > 0);
    assert.deepEqual(doc.fillSelections, document.fillSelections);
    for (const view of doc.views) {
      const names = new Set(view.projection.edges.map(edge => edge.name));
      for (const edge of fixture.native.brep.edges) {
        const ends = edge.vertices.map(id => fixture.native.brep.vertices.find(vertex => vertex.id === id)!.point);
        const length = Math.hypot(dot(ends[0], view.projection.right) - dot(ends[1], view.projection.right), dot(ends[0], view.projection.up) - dot(ends[1], view.projection.up));
        if (length < 1e-8) {
          assert.ok(!names.has(`repeated-native/${edge.name ?? edge.id}`), 'the kernel explicitly omits an end-on native line');
        } else assert.ok(names.has(`repeated-native/${edge.name ?? edge.id}`), `nondegenerate native edge ${edge.name ?? edge.id} retained in ${view.id}`);
      }
    }
  }
  const byName = projectGeometry(items, { camera, fills: fills.map(fill => ({ ...fill, face: fill.face ? fixture.native.brep.faces.find(face => face.id === fill.face)!.name : undefined })) });
  assert.equal(renderSvg(byName), renderSvg(document));
  const again = buildMixedChain(); assert.deepEqual(again.items, items); assert.deepEqual(again.fills, fills);
  for (const [doc, width, height, padding] of [[document, 900, 700, 40], [four, 1000, 1000, 40], [document, 320, 240, 16]] as const) {
    const options = { width, height, padding, hiddenLines: false }, svg = renderSvg(doc, options), png = image(await renderPng(doc, options));
    assert.deepEqual([png.width, png.height], [width, height]); assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
  }
  assert.equal(JSON.stringify(fixture), before);
});

test('independent physical sheet window hides native face fill and clips the real intervening free line', async () => {
  const fixture = buildMixedChain(), document = projectGeometry(fixture.items, { camera: fixture.camera, fills: fixture.fills }), p = document.views[0].projection;
  for (const key of ['right', 'up', 'toward'] as const) p[key].forEach((v, k) => close(v, mixedChainFrame[key][k]));
  for (const a of Object.values(mixedChainFrame)) { close(Math.hypot(...a), 1); for (const b of Object.values(mixedChainFrame)) if (a !== b) close(dot(a, b), 0); }
  for (const right of [-3, -2, -.4, 0, .4, 2, 3]) {
    const hit = mixedChainTopIntersection(right, 0); close(hit[1], -7); assert.ok(Math.abs(hit[0]) < 5 && hit[2] > -4 && hit[2] < 6);
    close(dot(mixedChainPosition(right, 0, 6), mixedChainFrame.toward) - dot(mixedChainPosition(right, 0, 3), mixedChainFrame.toward), 3);
  }
  assert.equal(colorAt(document, 0, .25), '#dcfce7'); assert.equal(colorAt(document, 1, .25), undefined); assert.equal(colorAt(document, 2.5, .25), '#dcfce7');
  const edge = p.edges.find(edge => edge.name === 'window-line/curve'); assert.ok(edge);
  const origin = dot(mixedChainPoint, mixedChainFrame.right), intervals = edge.pieces.map(piece => {
    const points = curvePoints(piece.curve); return { visible: piece.visible, min: Math.min(...points.map(v => v[0])) - origin, max: Math.max(...points.map(v => v[0])) - origin };
  });
  for (const [x, visible] of [[-2.5, true], [-1, false], [0, true], [1, false], [2.5, true]] as const) assert.ok(intervals.some(i => i.visible === visible && i.min <= x && i.max >= x), `line x=${x} must have visible=${visible}`);
  const visible = intervals.filter(i => i.visible).sort((a, b) => a.min - b.min);
  assert.equal(visible.length, 3);
  visible.forEach((interval, i) => { assert.ok(Math.abs(interval.min - [-3, -.4, 2][i]) < windowEndpointToleranceMm); assert.ok(Math.abs(interval.max - [-2, .4, 3][i]) < windowEndpointToleranceMm); });
  const png = await renderPng(document, { width: 900, height: 700, padding: 40, hiddenLines: false });
  assert.deepEqual(pixelAt(document, png, 0, .25), [220, 252, 231]); assert.deepEqual(pixelAt(document, png, 1, .25), [255, 255, 255]);
});

test('selection failures remain explicit and a fully blocked real face keeps its selection receipt', () => {
  const fixture = buildMixedChain(), { items, camera } = fixture;
  for (const face of ['missing-face', 'L.top-before-pattern']) assert.throws(() => projectGeometry(items, { camera, fills: [{ item: 'repeated-native', face, color: '#dcfce7' }] }), /does not exist/);
  const nativeItem = items[0]; assert.equal(nativeItem.kind, 'brep');
  if (nativeItem.kind !== 'brep') return;
  const oldId = buildChainCase('loft-rotate').brep.faces.find(face => face.name === 'L.top')!.id; assert.ok(!nativeItem.brep.faces.some(face => face.id === oldId || face.name === oldId)); assert.throws(() => projectGeometry(items, { camera, fills: [{ item: nativeItem.id, face: oldId, color: '#dcfce7' }] }), /does not exist/);
  const ambiguous = structuredClone(nativeItem); ambiguous.brep = { ...ambiguous.brep, faces: ambiguous.brep.faces.map((face, i) => i === 1 ? { ...face, name: ambiguous.brep.faces[0].id } : face) };
  assert.equal(checkBrep(ambiguous.brep).valid, true, 'an ID/name collision can be valid native topology yet ambiguous as a selector');
  assert.throws(() => projectGeometry([ambiguous, ...items.slice(1)], { camera, fills: [{ item: ambiguous.id, face: ambiguous.brep.faces[0].id, color: '#dcfce7' }] }), /ambiguous/);
  const rear = nativeItem.brep.faces.find(face => face.name === 'L.bottom'); assert.ok(rear);
  const blocked = projectGeometry(items, { view: { toward: [0, -1, 0], up: [0, 0, 1] }, fills: [{ item: nativeItem.id, face: rear.id, color: '#dcfce7' }] });
  assert.deepEqual(blocked.fillSelections, [{ bodyIndex: 0, faces: [rear.id], color: '#dcfce7', item: nativeItem.id }]);
  assert.deepEqual(blocked.views[0].fills, []);
});
