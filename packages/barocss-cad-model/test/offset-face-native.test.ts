import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, exportStep, faceGeometry, type Brep } from '@barocss/cad';
import { buildNativeOffsetFace, offsetFaceCommand } from '../src/app/profileCommands';
import { editSavedOffsetFaceCommand } from '../src/app/offsetFaceEdit';
import { deleteFeature, duplicateBody } from '../src/chat/features';
import { dispatchTool } from '../src/chat/tools';
import { addPart } from '../src/assembly/edit';
import { flattenAssembly } from '../src/engine/flatten';
import { editCommand } from '../src/app/editCommand';
import type { Ctx } from '../src/app/commands';
import { cylinderPart, emptyDoc, offsetFaceGroup, rectanglePart, shapeLabel, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { isRefusal } from '../src/engine/refusal';
import { part, sketch } from '../src/api/index';
import { revisionOf } from '../src/util/revision';

function near(a: number, b: number, tolerance = 1e-7): void { assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`); }
function bodyOf(doc: StudioDoc): Brep { const native = partBreps(doc); assert.equal(native.length, 1); return native[0].brep; }
function context(doc: StudioDoc, axis = 2, sign = 1): Ctx {
  const result = evaluateDoc(doc, 1); assert.ok(result.ok, result.ok ? '' : result.error.detail); assert.equal(result.bodies.length, 1);
  const face = result.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal.every((n, k) => Math.abs(n - (k === axis ? sign : 0)) < 1e-8));
  assert.ok(face >= 0); return { doc, bodies: result.bodies, selection: { faces: [{ body: 0, face }], edges: [], bodies: [] } };
}
function bounds(brep: Brep): { min: number[]; max: number[] } {
  return { min: [0, 1, 2].map(k => Math.min(...brep.vertices.map(v => v.point[k]))), max: [0, 1, 2].map(k => Math.max(...brep.vertices.map(v => v.point[k]))) };
}
function closed(brep: Brep): void {
  assert.equal(brep.bodies.length, 1, 'One Model body must contain one native solid'); assert.equal(brep.shells.length, 1); assert.ok(brep.shells[0].closed);
  const check = checkBrep(brep, { strict: true }); assert.equal(check.valid, true, JSON.stringify(check));
}
function freezeDoc(doc: StudioDoc): void {
  function freeze(value: unknown): void { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } }
  freeze(doc);
}
// Independent exact binary64 endpoint arithmetic. No production geometry predicate supplies the oracle.
type Q = { n: bigint; d: bigint };
function reduced(n: bigint, d: bigint): Q {
  if (n === 0n) return { n: 0n, d: 1n };
  let a = n < 0n ? -n : n, b = d;
  while (b !== 0n) { const remainder = a % b; a = b; b = remainder; }
  return { n: n / a, d: d / a };
}
function q(value: number): Q {
  assert.ok(Number.isFinite(value)); const bytes = new DataView(new ArrayBuffer(8)); bytes.setFloat64(0, value);
  const bits = bytes.getBigUint64(0), exponent = Number((bits >> 52n) & 2047n), mantissa = (bits & ((1n << 52n) - 1n)) | (exponent === 0 ? 0n : 1n << 52n);
  const n = (bits >> 63n ? -1n : 1n) * mantissa, power = exponent === 0 ? -1074 : exponent - 1075;
  return power < 0 ? reduced(n, 1n << BigInt(-power)) : reduced(n << BigInt(power), 1n);
}
const add = (a: Q, b: Q): Q => reduced(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Q, b: Q): Q => reduced(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Q, b: Q): Q => reduced(a.n * b.n, a.d * b.d);
const numberOf = (a: Q): number => Number(a.n) / Number(a.d);
function boxOracle(input: { min: number[]; max: number[] }, axis: number, sign: number, distance: number): { min: number[]; max: number[]; volume: number; volumeFraction: { numerator: string; denominator: string }; centroid: number[] } {
  const min = input.min.map(q), max = input.max.map(q), boundary = sign === 1 ? max : min;
  boundary[axis] = add(boundary[axis], q(sign * distance));
  const widths = min.map((lo, k) => sub(max[k], lo)), volume = widths.reduce(mul, q(1));
  return { min: min.map(numberOf), max: max.map(numberOf), volume: numberOf(volume), volumeFraction: { numerator: String(volume.n), denominator: String(volume.d) }, centroid: min.map((lo, k) => numberOf(mul(add(lo, max[k]), q(0.5)))) };
}
function assertBoxNative(doc: StudioDoc, target: ReturnType<typeof boxOracle>, axis: number, oldCoordinate: number): void {
  const brep = bodyOf(doc); closed(brep); const actual = bounds(brep), mass = brepMassProperties(brep, 1);
  actual.min.forEach((n, k) => near(n, target.min[k])); actual.max.forEach((n, k) => near(n, target.max[k])); near(mass.volume, target.volume); mass.centroid.forEach((n, k) => near(n, target.centroid[k]));
  for (const face of brep.faces) {
    assert.equal(face.surface.kind, 'surface'); if (face.surface.kind !== 'surface') continue;
    const poles = face.surface.controlPoints.flat();
    assert.ok([0, 1, 2].some(k => poles.every(p => Math.abs(p[k] - target.min[k]) <= 1e-7) || poles.every(p => Math.abs(p[k] - target.max[k]) <= 1e-7)), 'Every native plane must lie on an intended box support');
    assert.ok(!poles.every(p => Math.abs(p[axis] - oldCoordinate) <= 1e-7), 'The old cap must not remain exposed as a ledge');
  }
}
const translated = (): StudioDoc => withNode(rectanglePart(20.00003, 10.00007, 5.00009), { kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [0.1234567, -0.2345678, 0.3456789] });

const annularStock = (): StudioDoc => withNode(withNode(withNode(emptyDoc(),
  { kind: 'sketch', profile: 'circle', center: [14, 9], radius: 12 }),
{ kind: 'extrude', sketch: 0, height: 16 }),
{ kind: 'hole', parent: { node: 1, side: 'solid' }, center: [14, 9], radius: 4, face: 'n1.top' });

for (const sign of [1, -1]) test(`one original ${sign === 1 ? 'upper' : 'lower'} annular cap has signed native Offset, distance-only History and exact Open`, async () => {
  const faceName = sign === 1 ? 'n1.top' : 'n1.bottom', fixedName = sign === 1 ? 'n1.bottom' : 'n1.top';
  const source = annularStock(), saved = structuredClone(source), original = bodyOf(source), ctx = context(source, 2, sign);
  freezeDoc(source);
  const identity = (brep: Brep) => ({ bodies: brep.bodies, shells: brep.shells, loops: brep.loops, coedges: brep.coedges,
    faces: brep.faces.map(({ surface, analytic: _analytic, ...face }) => [face, surface.id]),
    edges: brep.edges.map(({ curve, ...edge }) => [edge, curve.id]), vertices: brep.vertices.map(({ point: _point, ...vertex }) => vertex) });
  const check = (doc: StudioDoc, distance: number) => {
    const native = bodyOf(doc), mass = brepMassProperties(native, 1), area = Math.PI * (12 ** 2 - 4 ** 2);
    const lo = sign === 1 ? 0 : -distance, hi = sign === 1 ? 16 + distance : 16;
    closed(native); assert.deepEqual(identity(native), identity(original));
    near(mass.volume, area * (16 + distance)); near(mass.volume - brepMassProperties(original, 1).volume, area * distance);
    mass.centroid.forEach((value, axis) => near(value, [14, 9, (lo + hi) / 2][axis]));
    assert.deepEqual(native.faces.find(face => face.name === fixedName), original.faces.find(face => face.name === fixedName));
    const moved = faceGeometry(native.faces.find(face => face.name === faceName)!);
    assert.ok(moved.kind === 'plane'); assert.deepEqual(moved.n, [0, 0, sign]); assert.equal(moved.o[2], sign === 1 ? hi : lo);
    for (const face of native.faces) {
      const support = faceGeometry(face), before = faceGeometry(original.faces.find(candidate => candidate.id === face.id)!);
      if (support.kind === 'cylinder' && before.kind === 'cylinder') {
        near(support.r, before.r); assert.deepEqual(support.a, before.a); assert.equal(support.out, before.out);
        support.c.forEach((value, axis) => near(value, axis === 2 ? lo : before.c[axis]));
      }
    }
  };
  assert.deepEqual(offsetFaceCommand.fields!(ctx).map(field => field.key), ['d']);
  const handles = offsetFaceCommand.handles!(ctx, { d: 3 });
  assert.equal(handles.length, 1); assert.deepEqual(handles[0].dir, [0, 0, sign]); near(handles[0].at[2], sign === 1 ? 16 : 0);
  assert.ok(Math.hypot(handles[0].at[0] - 14, handles[0].at[1] - 9) > 4, 'the handle lies on material, away from the bore');
  for (const distance of [3, -5]) {
    const applied = offsetFaceCommand.build!(ctx, { d: distance });
    const node = applied.nodes[3]; assert.ok(node.kind === 'offset-face');
    assert.deepEqual(node.parent, { node: 2, side: 'solid' }); assert.deepEqual(node.faces, [faceName]);
    assert.equal(node.distance, distance); assert.equal(node.target, undefined); assert.ok(node.sigs?.[faceName]);
    assert.deepEqual(applied.nodes.slice(0, 3), source.nodes); check(applied, distance);
    const opened = await readStudioFile(encodeStudioFile(applied)); assert.ok('doc' in opened); assert.deepEqual(opened.doc, applied);
    check(opened.doc, distance);
    const edit = editSavedOffsetFaceCommand(opened.doc, 3); assert.ok(edit?.build);
    const editedCtx = context(opened.doc, 2, sign);
    assert.deepEqual(edit.fields!(editedCtx).map(field => field.key), ['d']);
    assert.equal(edit.onPick, undefined);
    const build = edit.build;
    const reversed = build(editedCtx, { d: -distance });
    assert.deepEqual(reversed.nodes[3], { ...node, distance: -distance }); check(reversed, -distance);
    assert.throws(() => build(editedCtx, { d: 2, offsetMode: 'to-plane' }), /signed distance/);
  }
  const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1);
  const reply = await dispatchTool({ doc: source, bodies: ctx.bodies }, 'features',
    { action: 'command', command: 'offset-face', faces: [faceName], values: { d: 3 } }, evaluate);
  assert.ok(!reply.isError && reply.changed, reply.content); check(reply.state.doc, 3);
  assert.deepEqual(source, saved);
});

test('annular cap Offset refuses collapse, wrong original face, stale source, plane modes and chains at either end', async () => {
  const source = annularStock(), ctx = context(source), saved = structuredClone(source);
  const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1), state = { doc: source, bodies: ctx.bodies };
  for (const distance of [-16, -17, -16 + 1e-8, 10001]) for (const faceName of ['n1.top', 'n1.bottom']) {
    const refused = await dispatchTool(state, 'features',
      { action: 'command', command: 'offset-face', faces: [faceName], values: { d: distance } }, evaluate);
    assert.ok(refused.isError && !refused.changed, `${faceName}: ${distance}`); assert.equal(refused.state.doc, source);
  }
  for (const sign of [1, -1]) assert.throws(() => offsetFaceCommand.build!(context(source, 2, sign), { d: 2, offsetMode: 'to-plane' }), /does not support.*reference plane/);
  const replace = (index: number, next: ModelNode): StudioDoc => ({ ...source, nodes: source.nodes.map((node, i) => i === index ? next : node) });
  const stock = source.nodes[1], hole = source.nodes[2], circle = source.nodes[0];
  assert.ok(stock.kind === 'extrude' && hole.kind === 'hole' && circle.kind === 'sketch' && circle.profile === 'circle');
  for (const candidate of [replace(1, { ...stock, height: -16 }), replace(2, { ...hole, center: [14.01, 9] }),
    replace(2, { ...hole, depth: 4 }), replace(0, { ...circle, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }),
    replace(1, { ...stock, held: 'old stock' }), replace(0, { ...circle, held: 'old sketch' })]) {
    for (const sign of [1, -1]) assert.throws(() => offsetFaceCommand.build!(context(candidate, 2, sign), { d: 2 }));
  }
  assert.throws(() => offsetFaceCommand.build!({ ...ctx, doc: replace(1, { ...stock, height: 20 }) }, { d: 2 }), /no longer agrees/);
  const applied = offsetFaceCommand.build!(ctx, { d: 3 });
  assert.throws(() => offsetFaceCommand.build!(context(applied), { d: 2 }));
  const transformed = withNode(source, { kind: 'translate', parent: { node: 2, side: 'solid' }, offset: [0, 0, 0] });
  assert.throws(() => offsetFaceCommand.build!(context(transformed), { d: 2 }));
  const forged = withNode(applied, { kind: 'offset-face', parent: { node: 3, side: 'solid' }, faces: ['n1.top'], distance: 2,
    sigs: (applied.nodes[3] as Extract<ModelNode, { kind: 'offset-face' }>).sigs });
  assert.equal(evaluateDoc(forged, 0).ok, false);
  const opened = await readStudioFile(encodeStudioFile(forged)); assert.ok('error' in opened); assert.match(opened.error, /original Hole parent|chained cap/);
  const lower = offsetFaceCommand.build!(context(source, 2, -1), { d: 3 });
  assert.throws(() => offsetFaceCommand.build!(context(lower, 2, -1), { d: 2 }));
  const lowerNode = lower.nodes[3]; assert.ok(lowerNode.kind === 'offset-face');
  const malformedCases: [number, ModelNode][] = [[1, { ...stock, id: 'n9' }], [1, { ...stock, height: -16 }],
    [3, { ...lowerNode, faces: ['n9.bottom'] }], [3, { ...lowerNode, faces: ['n1.bottom#1'] }]];
  for (const [index, node] of malformedCases) {
    const malformed: StudioDoc = { ...lower, nodes: lower.nodes.map((prior, i) => i === index ? node : prior) };
    assert.equal(evaluateDoc(malformed, 0).ok, false);
    const read = await readStudioFile(encodeStudioFile(malformed)); assert.ok('error' in read);
  }
  assert.deepEqual(source, saved);
});

test('Offset on a plain 10 × 20 × 30 mm box keeps its six face identities through tool, History and Open', async () => {
  const source = rectanglePart(10, 20, 30), ctx = context(source), sourceCopy = structuredClone(source), original = bodyOf(source);
  const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1);
  const identity = (brep: Brep) => brep.faces.map(face => [face.id, face.name, face.surface.id]);
  const face = 'n1.top', index = source.nodes.length;
  const direct = offsetFaceCommand.build!(ctx, { d: 5 });
  const reply = await dispatchTool({ doc: source, bodies: ctx.bodies }, 'features',
    { action: 'command', command: 'offset-face', faces: [face], values: { d: 5 } }, evaluate);
  assert.ok(!reply.isError && reply.changed, reply.content);
  assert.deepEqual(reply.state.doc, direct);
  const edit = direct.nodes[index];
  assert.ok(edit.kind === 'offset-face' && edit.sigs?.[face]);
  assert.deepEqual(edit.parent, { node: 1, side: 'solid' });
  assert.equal(edit.distance, 5);
  assert.equal(direct.nodes.length, index + 1);
  assert.deepEqual(identity(bodyOf(direct)), identity(original));
  assertBoxNative(direct, boxOracle(bounds(original), 2, 1, 5), 2, 30);
  const cmd = editSavedOffsetFaceCommand(direct, index), directCtx = context(direct);
  assert.ok(cmd?.build);
  assert.ok(cmd.fields!(directCtx, {}).every(field => field.key !== 'offsetMode'));
  const inward = cmd.build(directCtx, { d: -5 });
  assert.deepEqual(inward.nodes.at(-1), { ...edit, distance: -5 });
  const opened = await readStudioFile(encodeStudioFile(inward));
  assert.ok('doc' in opened);
  assert.deepEqual(identity(bodyOf(opened.doc)), identity(original));
  assertBoxNative(opened.doc, boxOracle(bounds(original), 2, 1, -5), 2, 30);
  const reverse = offsetFaceCommand.build!(directCtx, { d: -5 });
  assert.equal(reverse.nodes.at(-1)?.kind, 'offset-face');
  assert.deepEqual(identity(bodyOf(reverse)), identity(original));
  near(brepMassProperties(bodyOf(reverse), 1).volume, 6000);
  assert.deepEqual(source, sourceCopy);
});

test('Offset admits a STEP box with padded supports but still refuses drafted STEP walls', () => {
  const importBrep = (brep: Brep): StudioDoc => withNode(emptyDoc(), {
    kind: 'import', name: 'cap.step', step: exportStep(brep),
  });
  const source = rectanglePart(20, 10, 5);
  const imported = importBrep(bodyOf(source)), native = bodyOf(imported);
  const top = bounds(native).max[2], side = native.faces.find(face => face.name?.endsWith('.side0'));
  assert.ok(side?.surface.kind === 'surface');
  assert.ok(side.surface.controlPoints.flat().some(point => point[2] > top), 'STEP plane is larger than its trim');
  const initial = offsetFaceCommand.build!(context(imported), { d: -2 });
  const end = initial.nodes.length - 1;
  const edit = editSavedOffsetFaceCommand(initial, end);
  assert.ok(edit?.build);
  const outward = edit.build(context(initial), { d: 3 });
  assert.deepEqual(outward.nodes[0], imported.nodes[0]);
  assert.deepEqual(outward.outputs, initial.outputs);
  assertBoxNative(initial, boxOracle(bounds(native), 2, 1, -2), 2, top);
  assertBoxNative(outward, boxOracle(bounds(native), 2, 1, 3), 2, top);

  const drafted = { ...source, nodes: source.nodes.map(node =>
    node.kind === 'extrude' ? { ...node, draft: 5 } : node) };
  const unsupported = importBrep(bodyOf(drafted));
  assert.throws(() => offsetFaceCommand.build!(context(unsupported), { d: 2 }),
    /not a congruent native right-prism cap/);
});

for (const axis of [0, 1, 2]) for (const sign of [-1, 1]) for (const distance of [-1.25, 2.125]) {
  test(`Offset native box cap axis${axis}/sign${sign}/distance${distance}: exact footprint, plane and one closed solid`, t => {
    const doc = translated(), before = structuredClone(doc), ctx = context(doc, axis, sign), initial = bounds(bodyOf(doc)), old = (sign === 1 ? initial.max : initial.min)[axis];
    freezeDoc(doc); assert.equal(offsetFaceCommand.available(ctx).ok, true);
    const handles = offsetFaceCommand.handles!(ctx, { d: distance }); assert.equal(handles.length, 1); handles[0].dir.forEach((n, k) => near(n, k === axis ? sign : 0)); near(handles[0].at[axis], old);
    const out = offsetFaceCommand.build!(ctx, { d: distance }); assert.deepEqual(doc, before); assert.equal(out.nodes.length, doc.nodes.length + 3);
    const sketch = out.nodes[doc.nodes.length]; assert.equal(sketch.kind, 'sketch'); if (sketch.kind !== 'sketch') return;
    assert.deepEqual(sketch.on, ctx.bodies[0].ref); assert.ok(sketch.plane); near(sketch.plane.origin[axis], old);
    const target = boxOracle(initial, axis, sign, distance); assertBoxNative(out, target, axis, old);
    const native = bodyOf(out), actualBounds = bounds(native), mass = brepMassProperties(native, 1);
    t.diagnostic(JSON.stringify({ axis, sign, distance, currentRef: sketch.on, nativeOrigin: sketch.plane.origin, originalBounds: initial, target,
      actual: { bounds: actualBounds, volume: mass.volume, centroid: mass.centroid, solids: native.bodies.length, shells: native.shells.length, vertices: native.vertices.length, edges: native.edges.length, faces: native.faces.length },
      differences: { volume: mass.volume - target.volume, centroid: mass.centroid.map((value, k) => value - target.centroid[k]), min: actualBounds.min.map((value, k) => value - target.min[k]), max: actualBounds.max.map((value, k) => value - target.max[k]) } }));
  });
}

test('Offset native face: changed display data refuses stale context before authoring', () => {
  const doc = rectanglePart(20.00003, 10, 5), ctx = context(doc), before = structuredClone(doc);
  ctx.bodies = structuredClone(ctx.bodies); ctx.bodies[0].mesh.positions.fill(12345);
  ctx.bodies[0].mesh.bounds = { min: [-9000, -9000, -9000], max: [9000, 9000, 9000] };
  assert.throws(() => offsetFaceCommand.build!(ctx, { d: 2 }), error => isRefusal(error, 'BAD_REFERENCE') && /picked display no longer agrees/.test(error.message));
  assert.deepEqual(doc, before);
});

test('Offset native face: an existing polygon cap keeps its authored fractional outline', () => {
  const points: [number, number][] = [[0.1234567, -0.2345678], [7.1234867, -0.2345678], [9.1234867, 3.7654322], [2.1234567, 6.7654322]];
  const doc = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points }), { kind: 'extrude', sketch: 0, height: 5 }), ctx = context(doc), before = structuredClone(doc);
  const out = offsetFaceCommand.build!(ctx, { d: 2 }), brep = bodyOf(out); closed(brep); assert.deepEqual(doc, before);
  let twice = 0, mx = 0, my = 0;
  for (let i = 0; i < points.length; i++) { const a = points[i], b = points[(i + 1) % points.length], cross = a[0] * b[1] - b[0] * a[1]; twice += cross; mx += (a[0] + b[0]) * cross; my += (a[1] + b[1]) * cross; }
  const mass = brepMassProperties(brep, 1); near(mass.volume, twice / 2 * 7); near(mass.centroid[0], mx / (3 * twice)); near(mass.centroid[1], my / (3 * twice)); near(mass.centroid[2], 3.5);
  for (const vertex of brep.vertices) assert.ok(points.some(p => Math.abs(p[0] - vertex.point[0]) <= 1e-7 && Math.abs(p[1] - vertex.point[1]) <= 1e-7));
});

test('Offset native cylinder cap: integer circle support remains a native one-solid control', () => {
  for (const sign of [-1, 1]) for (const distance of [-1.25, 2]) {
    const doc = cylinderPart(3, 5), ctx = context(doc, 2, sign), out = offsetFaceCommand.build!(ctx, { d: distance }), brep = bodyOf(out); closed(brep);
    const expected = boxOracle({ min: [-3, -3, 0], max: [3, 3, 5] }, 2, sign, distance), mass = brepMassProperties(brep, 1), actual = bounds(brep);
    near(mass.volume, Math.PI * 9 * (5 + distance)); near(mass.centroid[2], expected.centroid[2]); near(actual.min[2], expected.min[2]); near(actual.max[2], expected.max[2]);
    const sketch = out.nodes[doc.nodes.length]; assert.equal(sketch.kind, 'sketch'); if (sketch.kind === 'sketch') assert.ok(sketch.profile === 'circle' || sketch.profile === 'loop');
  }
});

test('Offset native face: distance and unsupported draft refusals are atomic, then a valid retry works', () => {
  const doc = translated(), ctx = context(doc), before = structuredClone(doc), selection = structuredClone(ctx.selection); freezeDoc(doc);
  for (const d of [0, NaN, Infinity, -Infinity, -6]) assert.throws(() => offsetFaceCommand.build!(ctx, { d }), e => isRefusal(e, 'FACE_DISTANCE'));
  assert.deepEqual(doc, before); assert.deepEqual(ctx.selection, selection);
  const exactCollapse = context(rectanglePart(20, 10, 5));
  assert.throws(() => buildNativeOffsetFace(exactCollapse, -5), e => isRefusal(e, 'FACE_DISTANCE'));
  const failure = evaluateDoc(offsetFaceCommand.build!(exactCollapse, { d: -5 }), 1);
  assert.ok(!failure.ok && /cross the opposite cap/.test(failure.error.detail));
  const draft = part('Tapered triangle').extrude(sketch().polygon([[0, 0], [20, 0], [0, 20]]), { h: 5, draft: 5 }).doc;
  const drafted = context(draft), draftBefore = structuredClone(draft);
  freezeDoc(draft);
  assert.throws(() => offsetFaceCommand.build!(drafted, { d: 2 }), e => isRefusal(e, 'VALUE')); assert.deepEqual(offsetFaceCommand.handles!(drafted, { d: 2 }), []); assert.deepEqual(draft, draftBefore);
  assertBoxNative(offsetFaceCommand.build!(ctx, { d: 2 }), boxOracle(bounds(bodyOf(doc)), 2, 1, 2), 2, bounds(bodyOf(doc)).max[2]);
});

test('Offset native face: malformed, ambiguous and stale selected identities refuse before publication', () => {
  const doc = translated(), valid = context(doc), before = structuredClone(doc);
  const contexts: Ctx[] = [
    { ...valid, selection: { faces: [], edges: [], bodies: [] } },
    { ...valid, selection: { ...valid.selection, faces: [valid.selection.faces[0], valid.selection.faces[0]] } },
    { ...valid, selection: { ...valid.selection, bodies: [0] } },
    { ...valid, selection: { ...valid.selection, vertices: [{ body: 0, at: [0, 0, 0] }] } },
    { ...valid, direct: ['mixed-direct'] },
    { ...valid, bodies: [{ ...valid.bodies[0], key: 'missing-native-body' }] },
    { ...valid, bodies: [{ ...valid.bodies[0], ref: { node: 999, side: 'solid' } }] },
  ];
  for (const ctx of contexts) { assert.throws(() => offsetFaceCommand.build!(ctx, { d: 2 }), e => isRefusal(e, 'VALUE') || isRefusal(e, 'BAD_REFERENCE')); assert.deepEqual(doc, before); }
  const merged = context(doc); merged.bodies = structuredClone(merged.bodies); merged.bodies[0].mesh.faces[merged.selection.faces[0].face].name += '+ambiguous';
  assert.throws(() => offsetFaceCommand.build!(merged, { d: 2 }), e => isRefusal(e, 'VALUE') || isRefusal(e, 'BAD_REFERENCE')); assert.deepEqual(doc, before);
});

test('Offset native face: Save/Open keeps native cap sketch and reediting the new Extrude preserves the footprint', async () => {
  const doc = translated(), initial = bounds(bodyOf(doc)), ctx = context(doc), out = offsetFaceCommand.build!(ctx, { d: 2 });
  const bytes = encodeStudioFile(out), read = await readStudioFile(bytes); assert.ok(!('error' in read)); assert.deepEqual(read.doc, out); assert.deepEqual(encodeStudioFile(read.doc), bytes);
  assertBoxNative(read.doc, boxOracle(initial, 2, 1, 2), 2, initial.max[2]);
  const extrudeIndex = doc.nodes.length + 1, edit = editCommand(extrudeIndex, read.doc.nodes); assert.ok(edit?.build && edit.defaults);
  const edited = edit.build(context(read.doc), { ...edit.defaults(context(read.doc)), h: 3 });
  const node = edited.nodes[extrudeIndex]; assert.equal(node.kind, 'extrude'); if (node.kind === 'extrude') near(Number(node.height), 3);
  assertBoxNative(edited, boxOracle(initial, 2, 1, 3), 2, initial.max[2]);
  const again = await readStudioFile(encodeStudioFile(edited)); assert.ok(!('error' in again)); assert.deepEqual(again.doc, edited);
});

test('Offset native face: a second current-cap edit retains one solid and the fractional footprint', () => {
  const doc = rectanglePart(20.00003, 10, 5), initial = bounds(bodyOf(doc)), one = offsetFaceCommand.build!(context(doc), { d: 2 }), before = structuredClone(one);
  const two = offsetFaceCommand.build!(context(one), { d: 1 }); assert.deepEqual(one, before); assertBoxNative(two, boxOracle(initial, 2, 1, 3), 2, initial.max[2]);
});

test('Offset native face: explicit new sketch selection ignores an unrelated newer sketch', () => {
  const doc = withNode(rectanglePart(20.00003, 10, 5), { kind: 'sketch', profile: 'circle', center: [100, 100], radius: 1 });
  const initial = bounds(bodyOf(doc)), ctx = context(doc), before = structuredClone(doc), out = offsetFaceCommand.build!(ctx, { d: 2 });
  assert.deepEqual(doc, before); assert.deepEqual(out.nodes[2], doc.nodes[2]); assertBoxNative(out, boxOracle(initial, 2, 1, 2), 2, initial.max[2]);
});

test('Offset native face: frozen factory proof becomes an owned mutable authored sketch', async () => {
  const doc = translated(), before = structuredClone(doc), out = offsetFaceCommand.build!(context(doc), { d: 2 }), sketch = out.nodes[doc.nodes.length];
  assert.equal(sketch.kind, 'sketch'); if (sketch.kind !== 'sketch') return;
  assert.ok(sketch.plane && sketch.on); assert.equal(Object.isFrozen(sketch.plane.origin), false); assert.equal(Object.isFrozen(sketch.on), false);
  const coordinate = sketch.plane.origin[2]; sketch.plane.origin[2] = coordinate + 0.125; near(sketch.plane.origin[2], coordinate + 0.125); sketch.plane.origin[2] = coordinate;
  if (sketch.profile === 'polygon') { const value = sketch.points[0][0]; assert.equal(Object.isFrozen(sketch.points[0]), false); sketch.points[0][0] = Number(value) + 0.125; near(Number(sketch.points[0][0]), Number(value) + 0.125); sketch.points[0][0] = value; }
  else if (sketch.profile === 'loop') { const value = sketch.segments[0].start[0]; assert.equal(Object.isFrozen(sketch.segments[0].start), false); sketch.segments[0].start[0] = Number(value) + 0.125; near(Number(sketch.segments[0].start[0]), Number(value) + 0.125); sketch.segments[0].start[0] = value; }
  assert.deepEqual(doc, before);
  const read = await readStudioFile(encodeStudioFile(out)); assert.ok(!('error' in read)); const opened = read.doc.nodes[doc.nodes.length];
  assert.equal(opened.kind, 'sketch'); if (opened.kind !== 'sketch') return;
  assert.ok(opened.plane); opened.plane.origin[2] += 0.25; near(opened.plane.origin[2], coordinate + 0.25); assert.deepEqual(doc, before); near(sketch.plane.origin[2], coordinate);
});

for (const kind of ['polygon', 'circle'] as const) {
  test(`Offset native ${kind}: translated near-full cut ${kind === 'polygon' ? 'refuses strict-invalid geometry' : 'retains corrected strict-valid mass'} and a positive 0.001 interval retry remains valid`, t => {
    const base = kind === 'polygon' ? rectanglePart(20.00003, 10.00007, 5.00009) : cylinderPart(3, 5.00009);
    const doc = withNode(base, { kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [0.1234567, -0.2345678, 0.3456789] });
    const ctx = context(doc), initial = bounds(bodyOf(doc)), coordinate = initial.max[2], opposite = initial.min[2], span = coordinate - opposite, distance = -span;
    const before = structuredClone(doc), selection = structuredClone(ctx.selection), exactGap = sub(add(q(coordinate), q(distance)), q(opposite)); freezeDoc(doc);
    if (kind === 'polygon') assert.throws(() => offsetFaceCommand.build!(ctx, { d: distance }), error => isRefusal(error, 'FACE_DISTANCE'));
    else {
      const thin = offsetFaceCommand.build!(ctx, { d: distance }), thinBrep = bodyOf(thin); closed(thinBrep); const thinBounds = bounds(thinBrep), thinModel = evaluateDoc(thin, 3); assert.ok(thinModel.ok);
      assert.equal(thinBounds.min[2], opposite); assert.equal(thinBounds.max[2], coordinate + distance); assert.ok(thinBounds.max[2] > thinBounds.min[2]);
      const facade = part('corrected near-full circle', thin), publicMass = facade.body(facade.bodies()[0]).mass({ density: 1 });
      for (const mass of [thinModel.bodies[0], publicMass]) { assert.ok(mass.volume !== null && mass.volume > 0 && Number.isFinite(mass.volume)); assert.ok(mass.centroid); assert.ok(mass.centroid[2] >= thinBounds.min[2] && mass.centroid[2] <= thinBounds.max[2]); }
      assert.deepEqual(thin.nodes.slice(0, doc.nodes.length), doc.nodes);
      t.diagnostic(JSON.stringify({ correctedCircle: { min: thinBounds.min, max: thinBounds.max, publicMass, model: { volume: thinModel.bodies[0].volume, centroid: thinModel.bodies[0].centroid } }, scope: 'Verified Z-upright corrected provider success; native quadrature remains separate' }));
    }
    assert.deepEqual(doc, before); assert.deepEqual(ctx.selection, selection);
    const retryDistance = 0.001 - span, out = offsetFaceCommand.build!(ctx, { d: retryDistance }), brep = bodyOf(out); closed(brep);
    const native = bounds(brep), stored = coordinate + retryDistance, mass = brepMassProperties(brep, 1), evaluated = evaluateDoc(out, 2); assert.ok(evaluated.ok);
    assert.ok(native.max[2] > native.min[2]); near(native.min[2], opposite); near(native.max[2], stored);
    assert.ok(mass.centroid[2] >= native.min[2] && mass.centroid[2] <= native.max[2]);
    assert.ok(evaluated.bodies[0].centroid); assert.ok(evaluated.bodies[0].centroid[2] >= native.min[2] && evaluated.bodies[0].centroid[2] <= native.max[2]);
    if (kind === 'polygon') assertBoxNative(out, boxOracle(initial, 2, 1, retryDistance), 2, coordinate);
    else { near(mass.volume, Math.PI * 9 * (stored - opposite)); near(mass.centroid[2], (stored + opposite) / 2); }
    assert.deepEqual(doc, before); assert.deepEqual(ctx.selection, selection);
    t.diagnostic(JSON.stringify({ kind, coordinate, opposite, distance, intendedGap: { numerator: String(exactGap.n), denominator: String(exactGap.d) }, storedGap: coordinate + distance - opposite,
      nearfull: kind === 'polygon' ? 'FACE_DISTANCE strict-invalid atomic refusal' : 'strict-valid corrected Z-upright mass success', retryDistance, retryNative: { min: native.min, max: native.max, volume: mass.volume, centroid: mass.centroid, modelCentroid: evaluated.bodies[0].centroid } }));
  });
}

for (const axis of [0, 1] as const) {
  test(`Offset native rotated cylinder axis${axis}: an empty actual near-full Boolean result cannot be accepted`, () => {
    const rotated = withNode(cylinderPart(3, 5.00009), { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: axis === 0 ? 'y' : 'x', angle: axis === 0 ? 90 : -90 });
    const doc = withNode(rotated, { kind: 'translate', parent: { node: 2, side: 'solid' }, offset: [.1234567, -.2345678, .3456789] }), ctx = context(doc, axis), before = structuredClone(doc), selection = structuredClone(ctx.selection);
    freezeDoc(doc);
    assert.throws(() => offsetFaceCommand.build!(ctx, { d: -5.00009 }), error => isRefusal(error, 'FACE_DISTANCE'));
    assert.deepEqual(doc, before); assert.deepEqual(ctx.selection, selection);
    const retry = offsetFaceCommand.build!(ctx, { d: 2 }), retryBrep = bodyOf(retry); closed(retryBrep);
    const initial = bounds(bodyOf(doc)), actual = bounds(retryBrep), model = evaluateDoc(retry, 4); assert.ok(model.ok); assert.equal(model.bodies.length, 1);
    near(actual.min[axis], initial.min[axis]); near(actual.max[axis], initial.max[axis] + 2);
    assert.ok(model.bodies[0].volume !== null && model.bodies[0].volume > 0); assert.ok(model.bodies[0].centroid);
    assert.ok(model.bodies[0].centroid[axis] >= actual.min[axis] && model.bodies[0].centroid[axis] <= actual.max[axis]);
    assert.deepEqual(doc, before); assert.deepEqual(ctx.selection, selection);
  });
}

test('Offset History retains a later body reference and preserves private group ownership', () => {
  const original = cylinderPart(5, 10), bottom = context(original, 2, -1);
  const outward = offsetFaceCommand.build!(bottom, { d: 2 }), group = offsetFaceGroup(outward.nodes, 4);
  assert.ok(group);
  const moved = withNode(outward, { kind: 'translate', parent: { node: 4, side: 'solid' }, offset: [20, 0, 3] });
  const command = editSavedOffsetFaceCommand(moved, 4);
  assert.ok(command?.build);
  const ctx = { ...bottom, doc: moved };
  assert.throws(() => command.build!(ctx, { d: -10 }), /positive prism thickness/);
  const inward = command.build(ctx, { d: -2 });
  assert.equal(inward.nodes[5], moved.nodes[5]);
  assert.equal(inward.outputs, moved.outputs);
  assert.equal(inward.nextId, moved.nextId);
  assert.deepEqual(inward.nodes.map(node => node.id), moved.nodes.map(node => node.id));
  assert.equal(inward.nodes[4].kind, 'difference');
  const native = bodyOf(inward), mass = brepMassProperties(native, 1);
  closed(native);
  near(mass.volume, 200 * Math.PI);
  mass.centroid.forEach((value, axis) => near(value, [20, 0, 9][axis]));
  near(bounds(native).min[2], 5);
  near(bounds(native).max[2], 13);
  assert.ok('error' in deleteFeature(inward, 4));
  const removed = deleteFeature(outward, 4);
  assert.ok('doc' in removed);
  assert.deepEqual(removed.removed, [2, 3, 4]);
  assert.deepEqual(removed.doc.nodes, original.nodes);
  const duplicated = duplicateBody(outward, { node: 4, side: 'solid' }, [30, 0, 0]).doc;
  assert.equal(offsetFaceGroup(duplicated.nodes, 9)?.face, 'n6.bottom');
  assert.equal(partBreps(duplicated).length, 2);
  const assembly = addPart(rectanglePart(4,4,4), { name: 'Offset', doc: outward, position: [30,0,0], rotation: [0,0,0] }).doc;
  const flattened = flattenAssembly(assembly);
  assert.equal(partBreps(flattened).length, 2);
  assert.equal(offsetFaceGroup(flattened.nodes, 6)?.face, 'n3.bottom');
  const unmarked = structuredClone(outward);
  const terminal = unmarked.nodes[4];
  if (terminal.kind === 'union') delete terminal.made;
  assert.equal(editSavedOffsetFaceCommand(unmarked, 4), null);
  assert.equal(shapeLabel({ command: 'offset-face', nodes: 3 } as Parameters<typeof shapeLabel>[0]), 'Offset face');
});


test('a saved tapered cap with a decimal centre uses the same position quantization as its authored signature',()=>{
  const base=rectanglePart(20,10,12);
  const source:StudioDoc={...base,nodes:base.nodes.map(node=>node.kind==='sketch'&&node.profile==='rectangle'
    ? {...node,min:[-9.9,-5],max:[10.1,5]} : node.kind==='extrude'?{...node,draft:15}:node)};
  const saved=offsetFaceCommand.build!(context(source),{d:2});
  const handle=editSavedOffsetFaceCommand(saved,2)?.handles?.(context(saved),{d:2})?.[0];
  assert.ok(handle);
  near(handle.at[0],.1,1e-12);near(handle.at[1],0,1e-12);near(handle.at[2],14,1e-12);
});

test('Offset extends the existing walls of authored rectangular taper and edits one native recipe', async () => {
  const origin = rectanglePart(20, 10, 12);
  const source = { ...origin, nodes: origin.nodes.map(node => node.kind === 'extrude' ? { ...node, draft: 15 } : node) };
  const ctx = context(source);
  const original = structuredClone(source);
  freezeDoc(source);
  const index = source.nodes.length, slope = Math.tan(Math.PI / 12);
  const volumeAt = (height: number) => 200 * height - 30 * slope * height ** 2 + 4 / 3 * slope ** 2 * height ** 3;
  const applied = offsetFaceCommand.build!(ctx, { d: 2 });
  const node = applied.nodes[index];
  assert.ok(node.kind === 'offset-face');
  assert.deepEqual(node.parent, { node: 1, side: 'solid' });
  assert.deepEqual(node.faces, ['n1.top']);
  assert.equal(node.distance, 2);
  assert.ok(node.sigs?.['n1.top']);
  assert.deepEqual(applied.nodes.slice(0, index), source.nodes);
  assert.equal(applied.nodes.length, index + 1);
  const extended = bodyOf(applied);
  closed(extended);
  near(brepMassProperties(extended, 1).volume, volumeAt(14));
  assert.deepEqual(extended.faces.map(face => face.name), bodyOf(source).faces.map(face => face.name));
  const saved = await readStudioFile(encodeStudioFile(applied));
  assert.ok('doc' in saved, JSON.stringify(saved));
  assert.deepEqual(saved.doc, applied);
  const missing = { ...node };
  delete missing.sigs;
  for (const [invalid, expected] of [
    [missing, /signature/i],
    [{ ...node, parent: { node: 0, side: 'solid' } }, /source|parent/i],
    [{ ...node, faces: ['n1.top+n1.bottom'] }, /face name/i],
  ] as const) {
    const candidate = { ...applied, nodes: [...applied.nodes.slice(0, index), invalid] } as StudioDoc;
    const opened = await readStudioFile(encodeStudioFile(candidate));
    assert.ok('error' in opened && expected.test(opened.error), JSON.stringify(opened));
  }
  const repeated = { ...applied, nodes: applied.nodes.map((feature, i) => i === index ? { ...node, rematched: {} } : feature) };
  assert.ok(editSavedOffsetFaceCommand(repeated, index));
  const edit = editSavedOffsetFaceCommand(saved.doc, index);
  assert.ok(edit?.build);
  const historyCtx = context(saved.doc);
  assert.deepEqual(edit.handles?.(historyCtx,{d:2}),[{key:'d',at:[10,5,14],dir:[0,0,1],step:.5,min:.1}]);
  assert.deepEqual(edit.handles?.(historyCtx,{d:3})?.[0].at,[10,5,15]);
  assert.deepEqual(edit.handles?.(historyCtx,{d:2,offsetMode:'to-plane'}),[]);
  assert.deepEqual(edit.handles?.(historyCtx,{d:-2}),[]);
  assert.deepEqual(edit.handles?.(context(source),{d:2}),[]);
  const accepted = historyCtx.bodies[0];
  const legacyTag = {...accepted,mesh:{...accepted.mesh,faces:accepted.mesh.faces.map(face=>({...face,nativePlaneName:undefined}))}};
  assert.deepEqual(edit.handles?.({...historyCtx,bodies:[legacyTag]},{d:2}),[]);
  const wrongElevation = {...accepted,mesh:{...accepted.mesh,faces:accepted.mesh.faces.map(face=>face.name==='n1.top'
    ? {...face,nativeAxisPlane:{axis:'z' as const,at:13}} : face)}};
  assert.deepEqual(edit.handles?.({...historyCtx,bodies:[wrongElevation]},{d:2}),[]);
  assert.throws(() => edit.build!({ ...historyCtx, doc: { ...saved.doc } }, { d: -2 }), /open the current Offset face/i);
  assert.throws(() => edit.build!(historyCtx, { d: 0 }), /nonzero signed distance/);
  const collapse = edit.build(historyCtx, { d: 8 });
  const refused = evaluateDoc(collapse, 1);
  assert.ok(!refused.ok && /close a wall/.test(refused.error.detail));
  const reduced = edit.build(historyCtx, { d: -2 });
  assert.deepEqual(reduced.nodes[index], { ...node, distance: -2 });
  assert.deepEqual(reduced.nodes.slice(0, index), source.nodes);
  const shrunk = bodyOf(reduced);
  closed(shrunk);
  near(brepMassProperties(shrunk, 1).volume, volumeAt(10));
  const inwardEdit = editSavedOffsetFaceCommand(reduced, index);
  assert.deepEqual(inwardEdit?.handles?.(context(reduced), { d: -2 }),
    [{ key: 'd', at: [10, 5, 10], dir: [0, 0, 1], step: .5, max: -.1 }]);
  assert.deepEqual(inwardEdit?.handles?.(context(reduced), { d: -1e-16 }), []);
  const duplicated = duplicateBody(reduced, { node: index, side: 'solid' }, [40, 0, 0]).doc;
  const placed = addPart(rectanglePart(4, 4, 4), { name: 'Tapered part', doc: reduced, position: [40, 0, 0], rotation: [0, 0, 0] }).doc;
  for (const candidate of [duplicated, flattenAssembly(placed)]) {
    const output = partBreps(candidate);
    assert.equal(output.length, 2);
    assert.ok(output.some(({ brep }) => Math.abs(brepMassProperties(brep, 1).volume - volumeAt(10)) < 1e-7));
    const moved = candidate.nodes.filter(feature => feature.kind === 'offset-face').at(-1);
    assert.ok(moved?.sigs?.[moved.faces[0]]);
    assert.notEqual(moved.faces[0], node.faces[0]);
  }
  assert.deepEqual(source, original);
});

test('Offset on a tapered lower cap moves in its outward direction and retains the upper cap', async () => {
  const base = rectanglePart(20, 10, 12);
  const source: StudioDoc = { ...base, nodes: base.nodes.map(node => node.kind === 'extrude' ? { ...node, draft: 15 } : node) };
  const original = bodyOf(source);
  const ctx = context(source, 2, -1);
  const [handle] = offsetFaceCommand.handles!(ctx, { d: 2 });
  assert.deepEqual({ ...handle, dir: handle.dir.map(n => n + 0) },
    { key: 'd', at: [10, 5, 0], dir: [0, 0, -1], step: 0.5 });
  const created = offsetFaceCommand.build!(ctx, { d: 2 });
  const state = { doc: source, bodies: ctx.bodies };
  const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1);
  const tool = (d: number) => dispatchTool(state, 'run_command', { command: 'offset-face', faces: ['n1.bottom'], values: { d } }, evaluate);
  const accepted = await tool(2);
  assert.ok(!accepted.isError && accepted.changed, accepted.content);
  assert.deepEqual(accepted.state.doc, created);
  const rejected = await tool(-12);
  assert.ok(rejected.isError && !rejected.changed, rejected.content);
  assert.match(rejected.content, /cross the opposite cap/);
  assert.deepEqual(rejected.state.doc, source);
  const index = source.nodes.length, node = created.nodes[index];
  assert.ok(node.kind === 'offset-face');
  assert.deepEqual(node.faces, ['n1.bottom']);
  const signature = node.sigs?.['n1.bottom'];
  assert.ok(signature?.k === 'plane' && signature.d);
  assert.deepEqual(signature.d.map(n => n + 0), [0, 0, -1]);
  const edit = editSavedOffsetFaceCommand(created, index);
  assert.ok(edit?.build);
  const editCtx = context(created, 2, -1);
  const expectedHandle = { key: 'd', at: [10, 5, -2], dir: [0, 0, -1], step: .5, min: .1 };
  assert.deepEqual(edit.handles?.(editCtx, { d: 2 }), [expectedHandle]);
  assert.deepEqual(edit.handles?.(editCtx, { d: 4 }), [{ ...expectedHandle, at: [10, 5, -4] }]);
  assert.deepEqual(edit.handles?.(editCtx, { d: -2 }), []);
  assert.deepEqual(edit.handles?.(editCtx, { d: 2, offsetMode: 'to-plane' }), []);
  const [acceptedBody] = editCtx.bodies;
  const wrongSign = { ...acceptedBody, mesh: { ...acceptedBody.mesh, faces: acceptedBody.mesh.faces.map(face =>
    face.name === 'n1.bottom' ? { ...face, nativeAlignFace: { axis: 'z' as const, sign: 1 as const } } : face) } };
  assert.deepEqual(edit.handles?.({ ...editCtx, bodies: [wrongSign] }, { d: 2 }), []);
  const reopened = await readStudioFile(encodeStudioFile(created));
  assert.ok('doc' in reopened);
  assert.deepEqual(editSavedOffsetFaceCommand(reopened.doc, index)?.handles?.(context(reopened.doc), { d: 2 }), [expectedHandle]);
  const s = Math.tan(Math.PI / 12);
  const sectionVolume = (z: number) => 200 * z - 30 * s * z ** 2 + 4 * s ** 2 * z ** 3 / 3;
  for (const distance of [2, -2]) {
    const doc: StudioDoc = edit.build(editCtx, { d: distance });
    assert.deepEqual(doc.nodes[index], { ...node, distance });
    assert.deepEqual(doc.nodes.slice(0, index), source.nodes);
    const brep = bodyOf(doc);
    closed(brep);
    near(bounds(brep).min[2], -distance);
    near(bounds(brep).max[2], 12);
    assert.deepEqual(brep.faces.find(face => face.name === 'n1.top'), original.faces.find(face => face.name === 'n1.top'));
    near(brepMassProperties(brep, 1).volume, sectionVolume(12) - sectionVolume(-distance));
    const saved = await readStudioFile(encodeStudioFile(doc));
    assert.ok('doc' in saved);
    assert.deepEqual(saved.doc, JSON.parse(JSON.stringify(doc)));
  }
  const inward = edit.build(editCtx, { d: -2 });
  const inwardEdit = editSavedOffsetFaceCommand(inward, index);
  const inwardCtx = context(inward, 2, -1);
  const signedInwardHandle = { key: 'd', at: [10, 5, 2], dir: [0, 0, -1], step: .5, max: -.1 };
  assert.deepEqual(inwardEdit?.handles?.(inwardCtx, { d: -2 }), [signedInwardHandle]);
  assert.deepEqual(inwardEdit?.handles?.(inwardCtx, { d: -4 }), [{ ...signedInwardHandle, at: [10, 5, 4] }]);
  assert.deepEqual(inwardEdit?.handles?.(inwardCtx, { d: -1e-16 }),
    [{ ...signedInwardHandle, at: [10, 5, 1e-16], max: -1e-16 }]);
  assert.deepEqual(inwardEdit?.handles?.(inwardCtx, { d: 0 }), []);
  assert.deepEqual(inwardEdit?.handles?.(inwardCtx, { d: 2 }), []);
  assert.deepEqual(inwardEdit?.handles?.(inwardCtx, { d: -2, offsetMode: 'to-plane' }), []);
  const tiny = edit.build(editCtx, { d: -.025 });
  assert.deepEqual(editSavedOffsetFaceCommand(tiny, index)?.handles?.(context(tiny), { d: -2 }),
    [{ ...signedInwardHandle, max: -.025 }]);
  const collapse = evaluateDoc(edit.build(editCtx, { d: -12 }), 1);
  assert.ok(!collapse.ok && /cross the opposite cap/.test(collapse.error.detail));
  assert.deepEqual(created.nodes[index], node);
  assert.deepEqual(source.nodes.slice(0, 1), base.nodes.slice(0, 1));
});


test('saved right taper wall preserves mid-height and the signed native support', () => {
  const base = rectanglePart(40, 30, 10);
  const source: StudioDoc = { ...base, nodes: base.nodes.map(node => node.kind === 'extrude' ? { ...node, draft: 15 } : node) };
  const sourceCtx = context(source), body = sourceCtx.bodies[0];
  const face = body.mesh.faces.findIndex(face => face.name === 'n1.side1');
  assert.ok(face >= 0);
  const pick = { ...sourceCtx, selection: { faces: [{ body: 0, face }], edges: [], bodies: [] } };
  const slope = Math.tan(Math.PI / 12), secant = Math.hypot(1, slope);
  for (const distance of [3, -20, 20]) {
    const saved = offsetFaceCommand.build!(pick, { d: distance });
    const edit = editSavedOffsetFaceCommand(saved, 2)!;
    const ctx = context(saved);
    const [handle] = edit.handles?.(ctx, { d: distance }) ?? [];
    assert.ok(handle);
    near(handle.at[0], 40 - 5 * slope + distance * secant, 1e-12);
    near(handle.at[1], 15, 1e-12);
    near(handle.at[2], 5, 1e-12);
    near(handle.dir[0], 1 / secant, 1e-12);
    near(handle.dir[1], 0, 1e-12);
    near(handle.dir[2], slope / secant, 1e-12);
    assert.deepEqual(edit.handles?.(ctx, { d: -distance }), []);
    assert.deepEqual(edit.handles?.(ctx, { d: distance, offsetMode: 'to-plane' }), []);
    const draft = edit.handles?.(ctx, { d: distance * 1.05 })?.[0];
    assert.ok(draft);
    near(draft.at[0] - handle.at[0], distance * .05 * secant, 1e-12);
    const [accepted] = ctx.bodies;
    const faces = accepted.mesh.faces.map(face => {
      if (face.name !== 'n1.side1' || face.exact?.kind !== 'plane') return face;
      const [x, y, z] = face.exact.o, o: [number, number, number] = [x - 1, y, z];
      return { ...face, exact: { ...face.exact, o } };
    });
    const wrong = { ...accepted, mesh: { ...accepted.mesh, faces } };
    assert.deepEqual(edit.handles?.({ ...ctx, bodies: [wrong] }, { d: distance }), []);
  }
});

test('Agent wall distance edits require a fresh review and change only the saved signed distance', async () => {
  const base = rectanglePart(40, 30, 10);
  const source: StudioDoc = { ...base, nodes: base.nodes.map(node => node.kind === 'extrude' ? { ...node, draft: 10 } : node) };
  const stock = context(source);
  const face = stock.bodies[0].mesh.faces.findIndex(face => face.name === 'n1.side1');
  assert.ok(face >= 0);
  const selected = { ...stock, selection: { ...stock.selection, faces: [{ body: 0, face }] } };
  const older = offsetFaceCommand.build!(selected, { d: 3 });
  const doc = offsetFaceCommand.build!(selected, { d: 4 });
  const cap = offsetFaceCommand.build!(stock, { d: 4 });
  const index = source.nodes.length, node = doc.nodes[index];
  assert.ok(node.kind === 'offset-face');
  const expectedRevision = revisionOf(doc), state = { doc, bodies: context(doc).bodies };
  const evaluate = async (candidate: StudioDoc) => evaluateDoc(candidate, 1);
  const noEvaluation = async () => assert.fail('Refuse this request before native evaluation');
  const edit = { action: 'edit', index, values: { offsetDistance: -2 } };
  freezeDoc(doc);
  const discovery = await dispatchTool(state, 'features', { action: 'edit', index }, noEvaluation);
  assert.match(discovery.content, /values\.offsetDistance .*current value 4/);
  for (const [args, reason] of [
    [edit, 'EDIT_INPUT'],
    [{ ...edit, expectedRevision: revisionOf(older) }, 'EDIT_STALE'],
    [{ ...edit, expectedRevision, feature: node }, 'EDIT_INPUT'],
    [{ ...edit, expectedRevision, values: { offsetDistance: -2, d: 4 } }, 'EDIT_INPUT'],
    ...[0, 4, Number.NaN, Infinity, '-2'].map(distance =>
      [{ ...edit, expectedRevision, values: { offsetDistance: distance } }, 'EDIT_INPUT'] as const),
  ] as const) {
    const refused = await dispatchTool(state, 'features', args, noEvaluation);
    assert.ok(refused.isError && !refused.changed, refused.content);
    assert.match(refused.content, new RegExp(reason));
    assert.equal(refused.state.doc, doc);
  }
  const capState = { doc: cap, bodies: context(cap).bodies };
  const unsupported = await dispatchTool(capState, 'features', { ...edit, expectedRevision: revisionOf(cap) }, noEvaluation);
  assert.ok(unsupported.isError && !unsupported.changed, unsupported.content);
  assert.match(unsupported.content, /terminal right wall Offset/);

  const collapse = await dispatchTool(state, 'features', { ...edit, expectedRevision, values: { offsetDistance: -40 } }, evaluate);
  assert.ok(collapse.isError && !collapse.changed, collapse.content);
  assert.match(collapse.content, /close a section or cross the opposite wall/);
  assert.equal(collapse.state.doc, doc);
  const accepted = await dispatchTool(state, 'features', { ...edit, expectedRevision }, evaluate);
  assert.ok(!accepted.isError && accepted.changed, accepted.content);
  assert.deepEqual(accepted.state.doc, { ...doc, nodes: [...source.nodes, { ...node, distance: -2 }] });
  const brep = bodyOf(accepted.state.doc);
  closed(brep);
  const t = Math.tan(Math.PI / 18), dx = -2 / Math.cos(Math.PI / 18);
  const area = (z: number) => (40 - 2 * z * t + dx) * (30 - 2 * z * t);
  near(brepMassProperties(brep, 1).volume, (area(0) + 4 * area(5) + area(10)) * 10 / 6);
});

test('legacy Offset chain refuses an upstream edit before a downstream absolute tool can go stale', async () => {
  const seed = rectanglePart(40, 30, 10);
  const legacy = (doc: StudioDoc, d: number): StudioDoc => {
    const ctx = context(doc), pick = ctx.selection.faces[0], face = ctx.bodies[pick.body].mesh.faces[pick.face].name;
    const composed = buildNativeOffsetFace(ctx, d), operation = composed.nodes.at(-1);
    assert.ok(operation?.kind === 'union' || operation?.kind === 'difference');
    return { ...composed, nodes: [...composed.nodes.slice(0, -1),
      { ...operation, made: { command: 'offset-face', nodes: 3, values: { d, face } } }] };
  };
  const first = legacy(seed, 3);
  const chain = legacy(first, -4);
  assert.ok(offsetFaceGroup(chain.nodes, 4)); assert.ok(offsetFaceGroup(chain.nodes, 7));
  const original = structuredClone(chain), native = bodyOf(chain); closed(native);
  assert.deepEqual(bounds(native), { min: [0, 0, 0], max: [40, 30, 9] }); near(brepMassProperties(native, 1).volume, 10800);
  const edit = editSavedOffsetFaceCommand(chain, 4)!;
  assert.equal(edit.build!(context(chain), { d: 3 }), chain);
  assert.throws(() => edit.build!(context(chain), { d: 1 }), /downstream Offset face n7.*Cancel this edit.*recreate/);
  assert.deepEqual(chain, original);
  const opened = await readStudioFile(encodeStudioFile(chain)); assert.ok('doc' in opened);
  const reopened = editSavedOffsetFaceCommand(opened.doc, 4)!;
  assert.throws(() => reopened.build!(context(opened.doc), { d: 1 }), /downstream Offset face n7/);
  // Recovery: edit the upstream recipe without a downstream absolute tool,
  // then author the same intended -4 on the current Z11 cap.
  const firstEdit = editSavedOffsetFaceCommand(first, 4)!;
  const changed = firstEdit.build!(context(first), { d: 1 });
  const recreated = offsetFaceCommand.build!(context(changed), { d: -4 });
  const recovered = bodyOf(recreated); closed(recovered);
  assert.deepEqual(bounds(recovered), { min: [0, 0, 0], max: [40, 30, 7] }); near(brepMassProperties(recovered, 1).volume, 8400);
  const lastEdit = editSavedOffsetFaceCommand(chain, 7)!;
  assert.ok(lastEdit.build!(context(chain), { d: -3 }));
});

for (const kind of ['cylinder wall', 'through bore', 'tube inner wall', 'tube outer wall'] as const) {
  const tubeOuter = kind === 'tube outer wall', tube = kind === 'tube inner wall' || tubeOuter;
  const bore = kind === 'through bore' || kind === 'tube inner wall';
  test(`radial Offset uses the original ${kind} signature through native Open and History`, async () => {
    const radius = tubeOuter ? 9 : tube ? 4 : bore ? 3 : 5, height = tube ? 16 : bore ? 10 : 20;
    const centre: [number, number] = tube ? [14, 9] : [11, 9];
    const stock = tube ? withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: centre, radius: 9 }),
      { kind: 'extrude', sketch: 0, height }) : bore ? rectanglePart(40, 30, height) : cylinderPart(radius, height);
    const source = bore || tube ? withNode(stock, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: centre, radius: tube ? 4 : radius }) : stock;
    const evaluated = evaluateDoc(source, 0);
    assert.ok(evaluated.ok);
    const [body] = evaluated.bodies, face = body.mesh.faces.findIndex(face =>
      face.exact?.kind === 'cylinder' && (face.nativeBoreDiameter !== undefined) === bore);
    assert.ok(face >= 0);
    const ctx: Ctx = { doc: source, bodies: [body], selection: { faces: [{ body: 0, face }], edges: [], bodies: [] } };
    assert.ok(offsetFaceCommand.available(ctx).ok);
    const applied = offsetFaceCommand.build!(ctx, { d: 2 });
    const node = applied.nodes.at(-1);
    assert.ok(node?.kind === 'offset-face' && node.sigs?.[node.faces[0]]?.k === 'curved');
    assert.equal(node.sigs[node.faces[0]].r, radius);
    assert.deepEqual(applied.nodes.slice(0, -1), source.nodes);
    assert.ok(evaluateDoc(applied, 0).ok);
    const opened = await readStudioFile(encodeStudioFile(applied));
    assert.ok('doc' in opened);
    assert.deepEqual(opened.doc, applied);

    const command = editSavedOffsetFaceCommand(opened.doc, source.nodes.length)!;
    const editedCtx = { ...ctx, doc: opened.doc };
    assert.deepEqual(command.fields?.(editedCtx).map(field => field.label), ['Offset']);
    assert.equal(command.steps?.(editedCtx, { d: 2 })?.[0].text, bore ? 'Cylindrical bore · Radial' : 'Cylindrical wall · Radial');
    const reduced = command.build!(editedCtx, { d: -1 });
    assert.deepEqual(reduced.nodes.at(-1), { ...node, distance: -1 });
    const disk = Math.PI * (radius + (bore ? 1 : -1)) ** 2;
    const stockArea = tube ? Math.PI * 9 ** 2 : 40 * 30;
    near(brepMassProperties(bodyOf(reduced), 1).volume, (tubeOuter ? disk - 16 * Math.PI : bore ? stockArea - disk : disk) * height);
    const collapsed = command.build!(editedCtx, { d: tubeOuter ? -5 : bore ? radius : -radius });
    const refusal = evaluateDoc(collapsed, 0);
    assert.equal(refusal.ok, false);
    if (tubeOuter && !refusal.ok) assert.match(refusal.error.detail, /retained bore/);
    if (bore) assert.equal(evaluateDoc(command.build!(editedCtx, { d: tube ? -5 : -6 }), 0).ok, false);

    const index = source.nodes.length;
    const state = { doc: opened.doc, bodies: context(opened.doc).bodies };
    const request = { action: 'edit', index, expectedRevision: revisionOf(opened.doc), values: { offsetDistance: -1 } };
    const noEvaluation = async () => assert.fail('Refuse this request before evaluating a candidate');
    const discovery = await dispatchTool(state, 'features', { action: 'edit', index }, noEvaluation);
    if (!tube) {
      assert.doesNotMatch(discovery.content, /values\.offsetDistance/);
      const refusal = await dispatchTool(state, 'features', request, noEvaluation);
      assert.ok(refusal.isError && !refusal.changed);
      return;
    }
    assert.match(discovery.content, /values\.offsetDistance .*current value 2/);
    const evaluate = async (candidate: StudioDoc) => evaluateDoc(candidate, 1);
    const invalid = tubeOuter ? [[-5, /retained bore/]] as const : [[radius, /bore axis/], [-5, /outer tube wall/]] as const;
    for (const [distance, detail] of invalid) {
      const refused = await dispatchTool(state, 'features', { ...request, values: { offsetDistance: distance } }, evaluate);
      assert.ok(refused.isError && !refused.changed);
      assert.match(JSON.parse(refused.content).detail, detail);
      assert.equal(refused.state.doc, state.doc);
    }
    const result = await dispatchTool(state, 'features', request, evaluate);
    assert.ok(!result.isError && result.changed, result.content);
    assert.deepEqual(result.state.doc, reduced);
    const translated = withNode(opened.doc, { kind: 'translate', parent: { node: index, side: 'solid' }, offset: [5, 0, 0] });
    const nonterminal = await dispatchTool({ doc: translated, bodies: context(translated).bodies }, 'features',
      { ...request, expectedRevision: revisionOf(translated) }, noEvaluation);
    assert.ok(nonterminal.isError && !nonterminal.changed);
  });
}
