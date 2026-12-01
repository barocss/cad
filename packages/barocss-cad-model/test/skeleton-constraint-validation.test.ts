import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, evaluatePreview, evaluateVolumes, rebuildFromScratch } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { toPartDocument } from '../src/engine/part';
import { dispatchTool } from '../src/chat/tools';
import { sketch3dRefusal, solveSketch3D, type Constraint3D, type V3 } from '../src/frames/sketch3d';
import { resolveSkeletons, solvedSkeleton } from '../src/frames/skeleton';

const BASE_POINTS: V3[] = [[0, 0, 0], [100, 0, 0], [100, 50, 10]];
const BASE_SEGMENTS: [number, number][] = [[0, 1], [1, 2]];

function skeletonDoc(constraints: unknown, extra: Partial<Record<string, unknown>> = {}, parameters: Record<string, number> = {}): StudioDoc {
  return {
    ...emptyDoc(),
    parameters,
    nodes: [{
      kind: 'skeleton',
      name: 'sk',
      points: BASE_POINTS.map(p => [...p]),
      segments: BASE_SEGMENTS.map(s => [...s]),
      constraints,
      ...extra,
    } as unknown as ModelNode],
    outputs: {},
  };
}

test('Issue #1167 minimal reproduction: malformed on-plane fails with typed SKETCH3D_INPUT across all boundaries without TypeError', async () => {
  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [{
      kind: 'skeleton' as const,
      name: 'bad-plane',
      points: [[0, 0, 0], [100, 0, 0]] as [number, number, number][],
      segments: [[0, 1]] as [number, number][],
      constraints: [{ kind: 'on-plane', point: 1, axis: 'z', at: 0 } as unknown as Constraint3D],
    }],
    outputs: {},
  };

  // evaluateDoc / evaluatePart / evaluatePreview / evaluateVolumes / rebuildFromScratch
  for (const res of [
    evaluateDoc(doc, 1),
    evaluatePart(doc, 1),
    evaluatePreview(doc, 1),
    rebuildFromScratch(doc, 1),
  ]) {
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'SKETCH3D_INPUT');
    assert.match(res.error.detail, /^\[SKETCH3D_INPUT\]/);
    assert.doesNotMatch(res.error.detail, /Cannot read properties of undefined/i);
  }
  const vols = evaluateVolumes(doc);
  assert.equal(vols.ok, false);
  assert.equal(vols.error.code, 'SKETCH3D_INPUT');
  assert.match(vols.error.detail, /^\[SKETCH3D_INPUT\]/);

  // Kernel lowering / skeleton solver / direct sketch3d boundaries
  assert.throws(() => toPartDocument(doc), { code: 'SKETCH3D_INPUT' });
  assert.throws(() => resolveSkeletons(doc), { code: 'SKETCH3D_INPUT' });
  assert.throws(() => solvedSkeleton(doc.nodes[0], {}), { code: 'SKETCH3D_INPUT' });
  assert.throws(() => solveSketch3D([[0, 0, 0], [100, 0, 0]], [[0, 1]], [{ kind: 'on-plane', point: 1, axis: 'z', at: 0 } as unknown as Constraint3D]), { code: 'SKETCH3D_INPUT' });

  // Document reader boundary
  const read = readStudioDoc(JSON.stringify(doc));
  assert.ok('error' in read);
  assert.match(read.error, /^\[SKETCH3D_INPUT\]/);

  // Chat add_features boundary
  const added = await dispatchTool({ doc: emptyDoc(), bodies: [] }, 'add_features', { features: [doc.nodes[0]] }, async d => evaluatePart(d, 1));
  assert.equal(added.isError, true);
  assert.match(JSON.parse(added.content).error, /\[SKETCH3D_INPUT\]/);

  // Parameter-bound skeleton combined with malformed on-plane also fails with SKETCH3D_INPUT (no TypeError)
  const boundDoc = skeletonDoc(
    [{ kind: 'length', segment: 0, value: { parameter: 'L' } }, { kind: 'on-plane', point: 1, axis: 'z', at: 0 }],
    {},
    { L: 100 },
  );
  const boundEval = evaluateDoc(boundDoc, 2);
  assert.equal(boundEval.ok, false);
  assert.equal(boundEval.error.code, 'SKETCH3D_INPUT');
});

test('malformed on-plane, on-axis, along, fixed, numeric, index, and non-object constraints are refused with SKETCH3D_INPUT', async () => {
  const malformedConstraints: unknown[] = [
    // on-plane
    { kind: 'on-plane', point: 1 },
    { kind: 'on-plane', point: 1, plane: null },
    { kind: 'on-plane', point: 1, plane: 'xy' },
    { kind: 'on-plane', point: 1, plane: [] },
    { kind: 'on-plane', point: 1, plane: {} },
    { kind: 'on-plane', point: 1, plane: { origin: [0, 0, 0] } },
    { kind: 'on-plane', point: 1, plane: { normal: [0, 0, 1] } },
    { kind: 'on-plane', point: 1, plane: { origin: [0, 0], normal: [0, 0, 1] } },
    { kind: 'on-plane', point: 1, plane: { origin: [NaN, 0, 0], normal: [0, 0, 1] } },
    { kind: 'on-plane', point: 1, plane: { origin: [Infinity, 0, 0], normal: [0, 0, 1] } },
    { kind: 'on-plane', point: 1, plane: { origin: [0, 0, 0], normal: [0, 0, 0] } },
    { kind: 'on-plane', point: 1, plane: { origin: [0, 0, 0], normal: [-0, 0, 0] } },
    { kind: 'on-plane', point: 1, plane: { origin: [0, 0, 0], normal: [0, 0] } },
    { kind: 'on-plane', point: 1, plane: { origin: [0, 0, 0], normal: [0, 0, NaN] } },
    { kind: 'on-plane', point: 1, plane: { origin: [0, 0, 0], normal: [0, 0, Infinity] } },
    { kind: 'on-plane', point: 1, plane: { origin: [0, 0, 0], normal: [Number.MAX_VALUE, Number.MAX_VALUE, 0] } },
    { kind: 'on-plane', point: 9, plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },
    { kind: 'on-plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },

    // on-axis
    { kind: 'on-axis', point: 1 },
    { kind: 'on-axis', point: 1, axis: null },
    { kind: 'on-axis', point: 1, axis: 123 },
    { kind: 'on-axis', point: 1, axis: 'w' },
    { kind: 'on-axis', point: 1, axis: '' },
    { kind: 'on-axis', point: 1, axis: [1, 0, 0] },
    { kind: 'on-axis', point: 1, axis: {} },
    { kind: 'on-axis', point: 1, axis: { origin: [0, 0, 0] } },
    { kind: 'on-axis', point: 1, axis: { direction: [1, 0, 0] } },
    { kind: 'on-axis', point: 1, axis: { origin: [0, 0], direction: [1, 0, 0] } },
    { kind: 'on-axis', point: 1, axis: { origin: [NaN, 0, 0], direction: [1, 0, 0] } },
    { kind: 'on-axis', point: 1, axis: { origin: [0, 0, 0], direction: [0, 0, 0] } },
    { kind: 'on-axis', point: 1, axis: { origin: [0, 0, 0], direction: [1, 0] } },
    { kind: 'on-axis', point: 1, axis: { origin: [0, 0, 0], direction: [NaN, 1, 0] } },
    { kind: 'on-axis', point: 1, axis: { origin: [0, 0, 0], direction: [Number.MAX_VALUE, Number.MAX_VALUE, 0] } },
    { kind: 'on-axis', point: 9, axis: 'x' },
    { kind: 'on-axis', axis: 'x' },

    // along
    { kind: 'along', segment: 0 },
    { kind: 'along', segment: 0, axis: null },
    { kind: 'along', segment: 0, axis: 'w' },
    { kind: 'along', segment: 0, axis: {} },
    { kind: 'along', segment: 0, axis: [0, 0, 0] },
    { kind: 'along', segment: 0, axis: [1, 0] },
    { kind: 'along', segment: 0, axis: [NaN, 1, 0] },
    { kind: 'along', segment: 0, axis: [Number.MAX_VALUE, Number.MAX_VALUE, 0] },
    { kind: 'along', segment: 9, axis: 'x' },
    { kind: 'along', axis: 'x' },

    // fixed
    { kind: 'fixed' },
    { kind: 'fixed', point: 9 },
    { kind: 'fixed', point: 0, at: null },
    { kind: 'fixed', point: 0, at: [1, 2] },
    { kind: 'fixed', point: 0, at: [NaN, 0, 0] },
    { kind: 'fixed', point: 0, at: [Infinity, 0, 0] },
    { kind: 'fixed', point: 0, at: 'origin' },

    // coincident / distance / length / angle / parallel / perpendicular
    { kind: 'coincident' },
    { kind: 'coincident', a: 0, b: 0 },
    { kind: 'coincident', a: '0', b: 1 },
    { kind: 'distance' },
    { kind: 'distance', a: 0, b: 0, value: 10 },
    { kind: 'distance', a: 0, b: 1 },
    { kind: 'distance', a: 0, b: 1, value: 0 },
    { kind: 'distance', a: 0, b: 1, value: -5 },
    { kind: 'distance', a: 0, b: 1, value: NaN },
    { kind: 'distance', a: 0, b: 1, value: Infinity },
    { kind: 'distance', a: 0, b: 1, value: '10' },
    { kind: 'length' },
    { kind: 'length', segment: 9, value: 10 },
    { kind: 'length', segment: 0 },
    { kind: 'length', segment: 0, value: 0 },
    { kind: 'length', segment: 0, value: Infinity },
    { kind: 'length', segment: 0, value: '10' },
    { kind: 'angle' },
    { kind: 'angle', a: 0, b: 0, degrees: 90 },
    { kind: 'angle', a: 0, b: 1 },
    { kind: 'angle', a: 0, b: 1, degrees: 0 },
    { kind: 'angle', a: 0, b: 1, degrees: 180 },
    { kind: 'angle', a: 0, b: 1, degrees: NaN },
    { kind: 'angle', a: 0, b: 1, degrees: '90' },
    { kind: 'parallel' },
    { kind: 'parallel', a: 0, b: 0 },
    { kind: 'parallel', a: 0, b: 9 },
    { kind: 'parallel', a: '0', b: 1 },
    { kind: 'perpendicular' },
    { kind: 'perpendicular', a: 0, b: 0 },
    { kind: 'perpendicular', a: 0, b: 9 },
    { kind: 'perpendicular', a: null, b: 1 },

    // unknown kind & non-objects
    { kind: 'point-on-curve', point: 0 },
    null,
    undefined,
    42,
    'on-plane',
    [],
    {},
  ];

  for (const bad of malformedConstraints) {
    const label = JSON.stringify(bad, (_k, v) => Number.isNaN(v) ? 'NaN' : v === Infinity ? 'Infinity' : v);
    const reason = sketch3dRefusal(BASE_POINTS, BASE_SEGMENTS, [bad as Constraint3D]);
    assert.ok(reason !== null, `expected sketch3dRefusal for ${label}`);

    assert.throws(() => solveSketch3D(BASE_POINTS, BASE_SEGMENTS, [bad as Constraint3D]), { code: 'SKETCH3D_INPUT' }, `solveSketch3D for ${label}`);

    const doc = skeletonDoc([bad]);
    const evalRes = evaluateDoc(doc, 1);
    assert.equal(evalRes.ok, false, `evaluateDoc should refuse ${label}`);
    assert.equal(evalRes.error.code, 'SKETCH3D_INPUT', `evaluateDoc code for ${label}: ${evalRes.error.detail}`);

    const readRes = readStudioDoc(JSON.stringify(doc));
    assert.ok('error' in readRes, `readStudioDoc should refuse ${label}`);
    assert.match(readRes.error, /^\[SKETCH3D_INPUT\]/, `readStudioDoc code for ${label}: ${readRes.error}`);
  }
});

test('non-array constraints, malformed points/segments, and prototype-key parameter bindings are safely refused', () => {
  for (const doc of [
    skeletonDoc('not-an-array'),
    skeletonDoc({ kind: 'on-plane' }),
    skeletonDoc([{ kind: 'fixed', point: 0 }], { points: null }),
    skeletonDoc([{ kind: 'fixed', point: 0 }], { points: [[NaN, 0, 0], [10, 0, 0]] }),
    skeletonDoc([{ kind: 'length', segment: 0, value: 10 }], { segments: null }),
    skeletonDoc([{ kind: 'length', segment: 0, value: 10 }], { segments: [[0, 99]] }),
  ]) {
    const evalRes = evaluateDoc(doc, 1);
    assert.equal(evalRes.ok, false);
    assert.equal(evalRes.error.code, 'SKETCH3D_INPUT');
    const readRes = readStudioDoc(JSON.stringify(doc));
    assert.ok('error' in readRes);
    assert.match(readRes.error, /^\[SKETCH3D_INPUT\]/);
  }

  // Prototype-chain keys must never resolve as parameters.
  for (const name of ['toString', 'constructor', '__proto__']) {
    const doc = skeletonDoc([{ kind: 'length', segment: 0, value: { parameter: name } }]);
    const evalRes = evaluateDoc(doc, 1);
    assert.equal(evalRes.ok, false);
    assert.equal(evalRes.error.code, 'SKETCH3D_PARAMETER');
    const readRes = readStudioDoc(JSON.stringify(doc));
    assert.ok('error' in readRes);
    assert.match(readRes.error, /^\[SKETCH3D_INPUT\]/);
  }
});

test('valid on-plane, on-axis (named and custom), along (named and custom), and fixed constraints solve and evaluate cleanly', () => {
  const points: V3[] = [[1, 2, 3], [50, 12, 7], [40, 60, 19]];
  const segments: [number, number][] = [[0, 1], [1, 2]];
  const constraints: Constraint3D[] = [
    { kind: 'fixed', point: 0, at: [0, 0, 0] },
    { kind: 'on-axis', point: 1, axis: { origin: [0, 0, 0], direction: [3, 4, 0] } },
    { kind: 'length', segment: 0, value: 50 },
    { kind: 'on-plane', point: 2, plane: { origin: [0, 0, 10], normal: [0, 0, 5] } },
    { kind: 'along', segment: 1, axis: [0, 0, 2] },
    { kind: 'length', segment: 1, value: 10 },
  ];

  assert.equal(sketch3dRefusal(points, segments, constraints), null);
  const solved = solveSketch3D(points, segments, constraints);
  assert.notEqual(solved.status, 'conflict');
  assert.ok(Math.abs(solved.points[0][0]) < 1e-9 && Math.abs(solved.points[0][1]) < 1e-9 && Math.abs(solved.points[0][2]) < 1e-9);
  // Point 1 lies on line along (3, 4, 0) at distance 50 from origin -> ±(30, 40, 0)
  assert.ok(Math.abs(solved.points[1][2]) < 1e-9);
  assert.ok(Math.abs(Math.hypot(solved.points[1][0], solved.points[1][1]) - 50) < 1e-9);
  assert.ok(Math.abs(solved.points[1][0] * 4 - solved.points[1][1] * 3) < 1e-8);
  // Point 2 lies on plane z = 10
  assert.ok(Math.abs(solved.points[2][2] - 10) < 1e-9);

  const doc = skeletonDoc(constraints, { points: solved.points, segments });
  const read = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in read, JSON.stringify(read));
  const evalRes = evaluateDoc(read.doc, 1);
  assert.equal(evalRes.ok, true, evalRes.ok ? '' : evalRes.error.detail);
});
