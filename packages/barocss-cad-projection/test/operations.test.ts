import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { brepMassProperties, checkBrep, evaluateCadPart, faceGeometry, type Brep } from '@barocss/cad';
import { projectBreps, projectFourViews, renderPng, renderSvg, type ProjectionDocument } from '../src/index.js';
import { buildOperationCase, operationKinds, operationInvalidCases } from '../examples/operation-fixtures.js';

function image(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (name === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const width = view.getUint32(16), height = view.getUint32(20), rows = inflateSync(Buffer.concat(chunks));
  return { width, height, pixel(x: number, y: number) { const at = y * (1 + width * 3) + 1 + x * 3; return [...rows.subarray(at, at + 3)]; }, colorCount(color: string) {
    const target = parseInt(color.slice(1), 16); let count = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const at = y * (1 + width * 3) + 1 + x * 3; if (((rows[at] << 16) | (rows[at + 1] << 8) | rows[at + 2]) === target) count++; }
    return count;
  } };
}
const close = (actual: number, expected: number, tolerance = 1e-7) => assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} differs from ${expected}`);
function nativeGeometry(kind: string, brep: Brep) {
  const check = checkBrep(brep);
  assert.equal(check.valid, true); assert.deepEqual(check.topology.map(body => body.genus), [0]);
  assert.ok(brep.bodies.every(body => body.kind === 'solid') && brep.shells.every(shell => shell.closed));
  const expected = kind === 'fillet' ? 1000 - (9 - 9 * Math.PI / 4) * 5 : kind === 'chamfer' ? 990 : 2800;
  close(brepMassProperties(brep, 1).volume, expected);
  if (kind === 'fillet') {
    const face = brep.faces.find(face => face.name === 'f.face'); assert.ok(face);
    const cylinder = faceGeometry(face); assert.equal(cylinder.kind, 'cylinder');
    if (cylinder.kind === 'cylinder') { close(cylinder.r, 3); close(Math.abs(cylinder.a[2]), 1); }
  } else if (kind === 'chamfer') {
    const bevels = brep.faces.filter(face => face.name?.startsWith('c.')); assert.equal(bevels.length, 3);
    for (const face of bevels) {
      const plane = faceGeometry(face); assert.equal(plane.kind, 'plane');
      if (plane.kind === 'plane') {
        const components = plane.n.filter(n => Math.abs(n) > 1e-8); assert.equal(components.length, 2);
        components.forEach(n => close(Math.abs(n), Math.SQRT1_2));
      }
    }
  } else {
    for (const [z, half] of [[0, 10], [12, 5]]) for (const x of [-half, half]) for (const y of [-half, half]) assert.ok(brep.vertices.some(vertex => Math.hypot(vertex.point[0] - x, vertex.point[1] - y, vertex.point[2] - z) < 1e-8), 'actual loft corners match both section sizes and heights');
  }
}
for (const kind of operationKinds) test(`${kind}: valid native operation, custom/small/four views, exact arcs where present`, async () => {
  const fixture = buildOperationCase(kind), before = JSON.stringify(fixture.brep);
  assert.deepEqual(fixture.camera, { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
  nativeGeometry(kind, fixture.brep);
  const document = projectBreps([fixture.brep], { camera: fixture.camera, fills: fixture.fillSelections });
  assert.equal(document.views.length, 1); assert.equal(document.views[0].id, 'camera');
  const pieces = document.views[0].projection.edges.flatMap(edge => edge.pieces).filter(piece => piece.ink !== false);
  assert.ok(pieces.some(piece => piece.visible)); assert.ok(pieces.some(piece => !piece.visible));
  const svg = renderSvg(document, { width: 900, height: 700, padding: 40, hiddenLines: false });
  assert.doesNotMatch(svg, /stroke-dasharray|<image|data:image|<text/);
  if (kind === 'fillet') { assert.ok(pieces.some(piece => piece.curve.kind === 'arc')); assert.match(svg, / A 1 1 /); }
  if (fixture.fillSelections?.length) {
    assert.ok(document.views[0].fills?.some(fill => fill.polygons.length > 0));
    for (const selection of fixture.fillSelections) assert.match(svg, new RegExp(`fill="${selection.color.toLowerCase()}"`));
  }
  for (const [width, height, padding] of [[900, 700, 40], [320, 240, 16]]) {
    const png = image(await renderPng(document, { width, height, padding, hiddenLines: false }));
    assert.equal(png.width, width); assert.equal(png.height, height);
    if (width === 900) for (const color of new Set(fixture.fillSelections?.map(selection => selection.color) ?? [])) assert.ok(png.colorCount(color) > 10, 'selected changed faces have visible CPU fill pixels');
  }
  const sheet = projectFourViews([fixture.brep], { fills: fixture.fillSelections });
  assert.deepEqual(sheet.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  if (kind === 'fillet') {
    const top = sheet.views.find(view => view.id === 'top')!.projection;
    const rims = top.edges.filter(edge => edge.circle && Math.abs(edge.circle.radius - 3) < 1e-8 && edge.pieces.some(piece => piece.visible && piece.ink !== false && piece.curve.kind === 'arc'));
    assert.ok(rims.length > 0, 'the actual fillet top rim retains visible analytic quarter-circle ink');
    for (const edge of rims) {
      const circle = edge.circle!; close(circle.radius, 3); close(circle.sweep, Math.PI / 2); assert.equal(circle.full, false);
      close(circle.center[0], 17); close(circle.center[1], 3);
      const expected = [17, 3, circle.center[2]], center = [top.right, top.up].map(axis => expected.reduce((sum, n, k) => sum + n * axis[k], 0));
      let sweep = 0;
      for (const piece of edge.pieces) if (piece.visible && piece.ink !== false) {
        assert.equal(piece.curve.kind, 'arc');
        if (piece.curve.kind === 'arc') { sweep += Math.abs(piece.curve.t1 - piece.curve.t0); close(piece.curve.center[0], center[0]); close(piece.curve.center[1], center[1]); }
      }
      close(sweep, Math.PI / 2);
    }
  }
  for (const view of sheet.views) assert.ok([...view.projection.min, ...view.projection.max].every(Number.isFinite));
  const png = image(await renderPng(sheet)); assert.equal(png.width, 1000); assert.equal(png.height, 1000);
  assert.doesNotMatch(renderSvg(sheet), /stroke-dasharray|<image|data:image|<text/);
  assert.equal(JSON.stringify(fixture.brep), before);
});

test('an unselected foreground solid occludes a colored native fillet body', async () => {
  const fixture = buildOperationCase('fillet');
  const foreground = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'cover_profile', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [5, 10] },
    { id: 'cover', kind: 'extrude', sketch: 'cover_profile', height: 8 },
  ] }).outputs[0].brep;
  const document: ProjectionDocument = projectBreps([fixture.brep, foreground], { view: 'top', fills: [{ bodyIndex: 0, color: '#dbeafe' }] });
  const render = { width: 420, height: 260, padding: 20 }, png = image(await renderPng(document, render)), p = document.views[0].projection;
  const scale = Math.min((render.width - 40) / (p.max[0] - p.min[0]), (render.height - 40) / (p.max[1] - p.min[1]));
  const ox = (render.width - (p.max[0] - p.min[0]) * scale) / 2 - p.min[0] * scale, oy = (render.height + (p.max[1] - p.min[1]) * scale) / 2 + p.min[1] * scale;
  const pixel = (x: number, y: number) => png.pixel(Math.floor(ox + x * scale), Math.floor(oy - y * scale));
  assert.deepEqual(pixel(2, 4), [255, 255, 255]); assert.deepEqual(pixel(10, 4), [219, 234, 254]);
});

for (const kind of operationKinds) test(`${kind}: invalid native operation is refused explicitly`, () => {
  for (const invalid of operationInvalidCases(kind)) {
    const before = JSON.stringify(invalid.features);
    assert.throws(() => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: invalid.features }), error => {
      if (!(error instanceof Error)) return false;
      const native = error as Error & { code?: string; details?: { category?: string } };
      return (native.details?.category ?? native.code) === invalid.expectedCategory && new RegExp(invalid.messagePattern, 'i').test(native.message);
    }, invalid.id);
    assert.equal(JSON.stringify(invalid.features), before);
  }
});
