import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, projectBrepHiddenLines, prismaticFromProfile, brepFromPrismatic, transformBrep, checkBrep } from '../dist/index.js';

// Exact whole factory from cylindrical-wrap-feature.test.mjs; all original native tests stay there.
const bounds = { u: [0.1, 0.4], v: [0.2, 0.7] };
const document = (edit = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { Height: 10 }, features: [
  { id: 'circle', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
  { id: 'post', kind: 'extrude', sketch: 'circle', height: 30, from: -7 },
  { id: 'wrap', kind: 'cylindrical-wrap', target: 'post', faces: ['post.side0#2'], rectangle: structuredClone(bounds), height: { parameter: 'Height' }, ...edit },
] });

// All geometric targets are fixed from original source dimensions before any projection.
const camera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = vector => { const length = Math.hypot(...vector); return vector.map(value => value / length); };
const toward = unit(camera.position.map((value, i) => value - camera.target[i]));
const right = unit(cross(camera.up, toward)), up = cross(toward, right);
const view = { toward: camera.position.map((value, i) => value - camera.target[i]), up: camera.up };
const options = { segmentsPerQuarter: 12 };
const stockRadius = 10, bottomZ = -7, sourceCenter = [0, 0, bottomZ];
const carrier = { center: [dot(sourceCenter, right), dot(sourceCenter, up)], u: [stockRadius * right[0], stockRadius * up[0]], v: [stockRadius * right[1], stockRadius * up[1]] };
const tangentParameter = Math.atan2(carrier.v[0], carrier.u[0]);
assert.ok(tangentParameter > 0 && tangentParameter < Math.PI / 2);
const sourcePoint = angle => [stockRadius * Math.cos(angle), stockRadius * Math.sin(angle), bottomZ];
const tangentPoint = sourcePoint(tangentParameter), tangentScreen = [dot(tangentPoint, right), dot(tangentPoint, up)];
const phaseGuard = 4096 * Number.EPSILON * Math.max(1, Math.abs(tangentParameter));
const sourceScale = Math.max(1, ...sourceCenter.map(Math.abs), ...carrier.center.map(Math.abs), ...carrier.u.map(Math.abs), ...carrier.v.map(Math.abs), ...tangentScreen.map(Math.abs));
const positionGuard = 8192 * Number.EPSILON * sourceScale;
const rimName = 'post.bottom|post.side0#2', generatorName = 'post.side0#2~sil0';
const visiblePieces = edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false);
const nearPoint = (actual, expected) => Math.hypot(...actual.map((value, i) => value - expected[i])) <= positionGuard;
function sourceRim(frame) {
  const edge = frame.edges.find(edge => edge.name === rimName); assert.equal(edge?.kind, 'circle');
  assert.ok(Math.abs(edge.circle.radius - stockRadius) <= positionGuard); assert.ok(nearPoint(edge.circle.center, sourceCenter));
  for (const piece of edge.pieces) {
    assert.equal(piece.curve.kind, 'arc');
    for (const key of ['center', 'u', 'v']) assert.ok(nearPoint(piece.curve[key], carrier[key]), `Original native stock ${key} carrier`);
  }
  return edge;
}
function visibleAt(frame, angle) {
  return visiblePieces(sourceRim(frame)).some(({ curve }) => angle >= Math.min(curve.t0, curve.t1) - phaseGuard && angle <= Math.max(curve.t0, curve.t1) + phaseGuard);
}
function verifyStockJoin(frame) {
  const intervals = visiblePieces(sourceRim(frame)).map(({ curve }) => [Math.min(curve.t0, curve.t1), Math.max(curve.t0, curve.t1)]).sort((a, b) => a[0] - b[0]);
  let covered = 0;
  for (const [low, high] of intervals) { if (low > covered + phaseGuard) break; covered = Math.max(covered, high); }
  assert.ok(covered >= tangentParameter - phaseGuard, `Whole original front stock arc ends at ${covered}, before source carrier tangency ${tangentParameter}`);
  const silhouette = frame.edges.find(edge => edge.name === generatorName); assert.equal(silhouette?.kind, 'silhouette');
  const lines = visiblePieces(silhouette).map(piece => piece.curve).filter(curve => curve.kind === 'line'); assert.ok(lines.length);
  const gap = Math.min(...lines.flatMap(line => [Math.hypot(line.a[0] - tangentScreen[0], line.a[1] - tangentScreen[1]), Math.hypot(line.b[0] - tangentScreen[0], line.b[1] - tangentScreen[1])]));
  assert.ok(gap <= positionGuard, `Actual native stock carrier/generator join gap ${gap} exceeds source roundoff ${positionGuard}`);
}
function original() {
  const input = document(), before = JSON.stringify(input), snapshot = evaluateCadPart(input);
  assert.equal(JSON.stringify(input), before); assert.deepEqual(snapshot.document, input);
  assert.deepEqual(snapshot.outputs.map(output => output.id), ['wrap']);
  const breps = snapshot.outputs.map(output => output.brep);
  breps.forEach((brep, i) => assert.equal(brep, snapshot.outputs[i].brep));
  return { input, snapshot, breps };
}

test('the complete original wrap stock front carrier reaches its native generator at the analytic screen-X tangent', () => {
  const fixture = original(), before = JSON.stringify(fixture.breps);
  const frame = projectBrepHiddenLines(fixture.breps, view, options);
  verifyStockJoin(frame);
  assert.equal(JSON.stringify(fixture.breps), before);
});

const coverAngle = tangentParameter / 2, coverCenter = sourcePoint(coverAngle);
const rectangle = half => [{ kind: 'line', start: [-half, -half] }, { kind: 'line', start: [half, -half] }, { kind: 'line', start: [half, half] }, { kind: 'line', start: [-half, half] }];
function foreground(withOpening) {
  const local = brepFromPrismatic(prismaticFromProfile({ outer: rectangle(.6), ...(withOpening ? { holes: [rectangle(.2)] } : {}), height: 1, from: 0 }), { id: withOpening ? 'stock-window' : 'stock-cover' });
  const matrix = [0, 1, 2].flatMap(axis => [right[axis], up[axis], toward[axis]]);
  const offset = coverCenter.map((value, axis) => value + 3 * toward[axis]);
  const placed = transformBrep(local, { matrix, offset }); assert.equal(checkBrep(placed, { strict: true }).valid, true);
  return placed;
}
test('a real foreign foreground covers the original front stock arc while its real opening lets that same arc through', () => {
  const fixture = original(), cover = foreground(false), window = foreground(true), before = JSON.stringify([...fixture.breps, cover, window]);
  const alone = projectBrepHiddenLines(fixture.breps, view, options); verifyStockJoin(alone); assert.equal(visibleAt(alone, coverAngle), true);
  const covered = projectBrepHiddenLines([...fixture.breps, cover], view, options);
  assert.equal(visibleAt(covered, coverAngle), false, 'Source-facing native support must still test every actual foreign occluder triangle');
  const throughOpening = projectBrepHiddenLines([...fixture.breps, window], view, options);
  assert.equal(visibleAt(throughOpening, coverAngle), true, 'An actual foreground opening must not become global nativeHidden opacity');
  assert.equal(JSON.stringify([...fixture.breps, cover, window]), before);
});
