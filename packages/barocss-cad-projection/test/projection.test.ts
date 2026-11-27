import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { evaluateCadPart, transformBrep } from '@barocss/cad';
import { projectBreps, renderSvg, renderPng, encodePng, curveSvg, type ProjectionDocument, type ProjectedCurve } from '../src/index.js';
const breps = () => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
  { id: 'p', kind: 'extrude', sketch: 's', height: 8 },
  { id: 'h1', kind: 'hole', target: 'p', center: [24, 25], radius: 6 },
  { id: 'h2', kind: 'hole', target: 'h1', center: [56, 25], radius: 6 },
] }).outputs.map(o => o.brep);
function rawPng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), parts: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) { const size = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8)); if (name === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + size)); at += size + 12; }
  return { width: view.getUint32(16), height: view.getUint32(20), rows: inflateSync(Buffer.concat(parts)) };
}
test('native two-hole plate: four views, exact circles, hidden walls, CPU PNG dimensions', async () => {
  const doc = projectBreps(breps());
  assert.deepEqual(doc.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
  const top = doc.views[1].projection;
  const circles = new Map<string, number>();
  for (const edge of top.edges) for (const piece of edge.pieces) if (edge.circle && piece.visible && piece.ink !== false && piece.curve.kind === 'arc') {
    assert.ok(Math.abs(edge.circle.radius - 6) < 1e-8);
    const key = edge.circle.center.map(n => Math.round(n * 1e6) / 1e6).join(',');
    circles.set(key, (circles.get(key) ?? 0) + Math.abs(piece.curve.t1 - piece.curve.t0));
  }
  assert.equal(circles.size, 2);
  for (const sweep of circles.values()) assert.ok(Math.abs(sweep - 2 * Math.PI) < 1e-7);
  assert.equal(doc.views[0].projection.edges.flatMap(e => e.pieces).filter(p => p.ink !== false && !p.visible).length, 4);
  assert.match(renderSvg(doc), /stroke-dasharray="4 4"/);
  assert.deepEqual(doc.diagnostics, []);
  const png = rawPng(await renderPng(doc));
  assert.deepEqual([png.width, png.height], [1000, 1000]);
  assert.equal(png.rows.length, 1000 * 3001);
  const small = rawPng(await renderPng(projectBreps(breps(), { view: 'top' }), { width: 320, height: 240 }));
  assert.deepEqual([small.width, small.height], [320, 240]);
});
test('exact affine SVG arcs retain conjugate axes, reflection, trims and full turns', () => {
  for (const v of [[1, 2], [-1, -2]] as const) for (const [t0, t1] of [[.3, 4.5], [4.5, .3], [0, 2 * Math.PI], [0, -2 * Math.PI], [6.2, 6.4]]) {
    const svg = curveSvg({ kind: 'arc', center: [10, 20], u: [3, 1], v, t0, t1 });
    assert.match(svg, new RegExp(`matrix\\(3 1 ${v[0]} ${v[1]} 10 20\\)`));
    assert.equal((svg.match(/ A /g) ?? []).length, Math.ceil(Math.abs(t1 - t0) / Math.PI));
    assert.ok(svg.includes(`M ${Math.cos(t0)} ${Math.sin(t0)}`));
    assert.ok(svg.includes(`${Math.cos(t1)} ${Math.sin(t1)}`));
    assert.ok(svg.includes(` A 1 1 0 0 ${t1 > t0 ? 1 : 0} `));
  }
  const edgeOn = curveSvg({ kind: 'arc', center: [0, 0], u: [2, 0], v: [0, 0], t0: .2, t1: 4 });
  assert.ok(edgeOn.includes('L -2 0'), 'interior extremum is covered');
  assert.ok(!edgeOn.includes(' A '));
});
function fixture(curve: ProjectedCurve, visible = false): ProjectionDocument {
  return { views: [{ id: 'test', projection: { toward: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], min: [0, 0], max: [100, 100], edges: [{ name: 'edge', kind: 'curve', ends: null, circle: null, pieces: [{ curve, visible }] }] } }], diagnostics: [] };
}
test('CPU hidden strokes have real gaps; visible strokes cover them', async () => {
  const curve: ProjectedCurve = { kind: 'line', a: [0, 50], b: [100, 50] };
  const hidden = rawPng(await renderPng(fixture(curve), { width: 120, height: 120, padding: 10 }));
  const visible = rawPng(await renderPng(fixture(curve, true), { width: 120, height: 120, padding: 10 }));
  const row = (data: Buffer) => Array.from({ length: 96 }, (_, i) => data[60 * 361 + 1 + (12 + i) * 3]);
  assert.ok(row(hidden.rows).some(v => v === 255));
  assert.ok(row(hidden.rows).some(v => v < 255));
  assert.ok(row(visible.rows).every(v => v < 255));
});
test('polyline SVG keeps sampled points and invalid input is refused', () => {
  assert.equal(curveSvg({ kind: 'polyline', points: [[0, 0], [1, 2], [4, 3]] }), '<path d="M 0 0 L 1 2 L 4 3"/>');
  assert.throws(() => projectBreps([]), /no B-rep/);
  assert.throws(() => projectBreps(breps(), { view: { toward: [0, 0, 0], up: [0, 1, 0] } }), /nonzero/);
  for (const up of [[0, 0, 0], [0, 0, 1]] as const) assert.throws(() => projectBreps(breps(), { view: { toward: [0, 0, 1], up } }));
  assert.throws(() => curveSvg({ kind: 'arc', center: [0, 0], u: [1, 0], v: [0, 0], t0: 0, t1: 1e12 }), /render limit/);
  assert.throws(() => renderSvg(fixture({ kind: 'line', a: [0, 0], b: [1, 1] }), { width: 0 }), /dimensions/);
});

test('PNG encoder rejects malformed buffers', async () => {
  await assert.rejects(encodePng(new Uint8ClampedArray(3), 1, 1), /exact RGBA/);
  await assert.rejects(encodePng(new Uint8ClampedArray(0), 0, 0), /valid image/);
});


test('a noncircular affine NURBS rim reports sampled geometry', () => {
  const cylinder = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'circle', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
    { id: 'body', kind: 'extrude', sketch: 'circle', height: 8 },
  ] }).outputs[0].brep;
  const ellipse = transformBrep(cylinder, { matrix: [2, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] });
  const doc = projectBreps([ellipse], { view: 'top' });
  assert.ok(doc.diagnostics.some(d => d.code === 'POLYLINE_APPROXIMATION'));
  assert.ok(doc.views[0].projection.edges.some(e => e.pieces.some(p => p.curve.kind === 'polyline')));
  assert.ok(doc.notes?.some(note => note.includes('tessellated')));
});

test('a native occluded bottom rim keeps its genuinely clipped analytic interval', () => {
  const body = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 8 },
    { id: 'n2', kind: 'hole', target: 'n1', center: [32, 16], radius: 6 },
  ] }).outputs[0].brep;
  const doc = projectBreps([body], { view: 'iso' });
  const curves = doc.views[0].projection.edges.filter(e => e.circle && Math.abs(e.circle.center[2]) < 1e-9)
    .flatMap(e => e.pieces.filter(p => p.ink !== false && p.visible).map(p => p.curve));
  assert.equal(curves.length, 1);
  const arc = curves[0];
  assert.equal(arc.kind, 'arc');
  if (arc.kind !== 'arc') throw new Error('Expected analytic clipped arc');
  const half = Math.acos(8 * Math.SQRT2 / 12);
  assert.ok(Math.abs(arc.t0 - (3 * Math.PI / 4 - half)) < .01);
  assert.ok(Math.abs(arc.t1 - (3 * Math.PI / 4 + half)) < .01);
  assert.ok(Math.abs(arc.t1 - arc.t0 - 2 * half) < .02);
  const svg = curveSvg(arc);
  assert.equal((svg.match(/ A /g) ?? []).length, 1);
  const coordinates = svg.match(/d="M ([^ ]+) ([^ ]+) A 1 1 0 0 1 ([^ ]+) ([^"]+)"/);
  assert.ok(coordinates);
  for (const [t, offset] of [[arc.t0, 1], [arc.t1, 3]]) {
    const x = Number(coordinates[offset]), y = Number(coordinates[offset + 1]);
    const transformed = [arc.center[0] + arc.u[0] * x + arc.v[0] * y, arc.center[1] + arc.u[1] * x + arc.v[1] * y];
    const expected = [arc.center[0] + arc.u[0] * Math.cos(t) + arc.v[0] * Math.sin(t), arc.center[1] + arc.u[1] * Math.cos(t) + arc.v[1] * Math.sin(t)];
    assert.ok(Math.hypot(transformed[0] - expected[0], transformed[1] - expected[1]) < 1e-12);
  }
});

test('an equivalent reweighted circle representation reports polyline degradation', () => {
  const bodies = structuredClone(breps());
  let changed = 0;
  for (const body of bodies) for (const edge of body.edges) if (edge.curve.degree === 2 && edge.curve.weights) {
    Object.assign(edge.curve, { weights: edge.curve.weights.map(w => w * 2) });
    changed++;
  }
  assert.ok(changed > 0);
  const doc = projectBreps(bodies, { view: 'top' });
  assert.ok(doc.diagnostics.some(d => d.code === 'POLYLINE_APPROXIMATION'));
  assert.ok(doc.views[0].projection.edges.some(e => e.pieces.some(p => p.curve.kind === 'polyline')));
});
