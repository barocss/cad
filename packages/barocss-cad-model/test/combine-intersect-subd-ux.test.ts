import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { commandById, commands, type Ctx } from '../src/app/commands';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { primitives } from '../src/app/primitives';

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint}`);
  return res.bodies;
}

const intersectCmd = commands.find(c => c.id === 'intersect')!;

test('Intersect refuses disjoint and face-touching boxes instead of silently deleting both bodies', () => {
  // 1. Disjoint boxes: [0..20] and [60..80]
  let disjoint = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  disjoint = withNode(disjoint, { kind: 'extrude', sketch: 0, height: 10 });
  disjoint = withNode(disjoint, { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [80, 20] });
  disjoint = withNode(disjoint, { kind: 'extrude', sketch: 2, height: 10 });
  const disjointBodies = bodiesOf(disjoint);
  const disjointCtx: Ctx = { doc: disjoint, bodies: disjointBodies, selection: { bodies: [0, 1], faces: [], edges: [] } };

  const availDisjoint = intersectCmd.available(disjointCtx);
  assert.equal(availDisjoint.ok, false);
  assert.match(availDisjoint.reason, /overlap in 3D/i);
  assert.throws(() => intersectCmd.build!(disjointCtx, {}), /do not overlap in 3D/i);

  // 2. Coplanar face-touching boxes: [0..20] and [20..40]
  let touching = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  touching = withNode(touching, { kind: 'extrude', sketch: 0, height: 10 });
  touching = withNode(touching, { kind: 'sketch', profile: 'rectangle', min: [20, 0], max: [40, 20] });
  touching = withNode(touching, { kind: 'extrude', sketch: 2, height: 10 });
  const touchingBodies = bodiesOf(touching);
  const touchingCtx: Ctx = { doc: touching, bodies: touchingBodies, selection: { bodies: [0, 1], faces: [], edges: [] } };

  assert.equal(intersectCmd.available(touchingCtx).ok, false);
  assert.throws(() => intersectCmd.build!(touchingCtx, {}), /do not overlap in 3D/i);
});

test('Intersect refuses non-overlapping bodies even when their bounding boxes overlap (concave L-bracket + pocket box)', () => {
  // L-shaped polygon occupying [0..40, 0..10] U [0..10, 0..40], leaving concave corner [15..35, 15..35] empty
  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'polygon',
    points: [[0, 0], [40, 0], [40, 10], [10, 10], [10, 40], [0, 40]],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [15, 15], max: [35, 35] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });
  const bodies = bodiesOf(doc);
  const ctx: Ctx = { doc, bodies, selection: { bodies: [0, 1], faces: [], edges: [] } };

  // AABBs overlap so available() is O(1) optimistic, but build() catches empty 3D overlap and refuses cleanly
  assert.equal(intersectCmd.available(ctx).ok, true);
  assert.throws(() => intersectCmd.build!(ctx, {}), /no 3D overlap/i);
});

test('Intersect succeeds normally for overlapping solid bodies', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [30, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 });
  const bodies = bodiesOf(doc);
  const ctx: Ctx = { doc, bodies, selection: { bodies: [0, 1], faces: [], edges: [] } };

  assert.equal(intersectCmd.available(ctx).ok, true);
  const next = intersectCmd.build!(ctx, {});
  const res = evaluateDoc(next, 2);
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.bodies.length, 1);
});

test('Box minus SubD box explains zero-thickness tangent wall on flush Z=0 and succeeds when offset in Z', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  const baseBodies = bodiesOf(doc);
  const subdCmd = primitives.find(p => p.id === 'subd-box')!;

  // Flush at Z=0: smooth SubD bottom grazes Box bottom Z=0 tangentially -> actionable zero-thickness tangent-wall error
  const flushDoc = subdCmd.build!(
    { doc, bodies: baseBodies, selection: { bodies: [], faces: [], edges: [] } },
    { w: 30, d: 20, h: 16, n: 3, x: 30, y: 20, z: 0 },
  );
  const flushDiff = evaluateDoc(
    withNode(flushDoc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 2, side: 'solid' } }),
    2,
  );
  assert.equal(flushDiff.ok, false);
  if (!flushDiff.ok) {
    assert.equal(flushDiff.error.title, 'The cut leaves a zero-thickness tangent wall');
    assert.match(flushDiff.error.hint, /offset one body slightly/i);
  }

  // Offset by +2 mm or -2 mm: clears or cuts cleanly through Z=0 -> valid manifold solid
  for (const z of [2, -2]) {
    const offsetDoc = subdCmd.build!(
      { doc, bodies: baseBodies, selection: { bodies: [], faces: [], edges: [] } },
      { w: 30, d: 20, h: 16, n: 3, x: 30, y: 20, z },
    );
    const okDiff = evaluateDoc(
      withNode(offsetDoc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 2, side: 'solid' } }),
      3,
    );
    assert.equal(okDiff.ok, true, `Box - SubD at z=${z} should succeed`);
    if (okDiff.ok) assert.equal(okDiff.bodies.length, 1);
  }
});

test('#4169 tangent and disjoint cylinder Intersect refuses cleanly across command & registry paths without wiping bodies', () => {
  const cylCmd = commandById('cylinder')!;
  const registry = createDefaultCadCommandRegistry();
  const baseCtx: Ctx = { doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [] } };
  const cylDefaults = cylCmd.defaults!(baseCtx);

  // 1. Exact #4169 repro: two R=8 cylinders at X=-8 and X=+8 (tangent line contact at X=0)
  let tangentDoc = cylCmd.build!(baseCtx, { ...cylDefaults, r: 8, h: 20, x: -8, y: 0 });
  tangentDoc = cylCmd.build!({ doc: tangentDoc, bodies: bodiesOf(tangentDoc), selection: { bodies: [], faces: [], edges: [] } }, { ...cylDefaults, r: 8, h: 20, x: 8, y: 0 });
  const tangentBodies = bodiesOf(tangentDoc);
  assert.equal(tangentBodies.length, 2);

  const tangentCtx: Ctx = { doc: tangentDoc, bodies: tangentBodies, selection: { bodies: [0, 1], faces: [], edges: [] } };
  assert.equal(intersectCmd.available(tangentCtx).ok, false);
  const tangentSteps = intersectCmd.steps?.(tangentCtx, {}) ?? [];
  assert.equal(tangentSteps.length, 1);
  assert.equal(tangentSteps[0].done, false);
  assert.match(tangentSteps[0].text, /do not overlap in 3D/i);
  assert.throws(() => intersectCmd.build!(tangentCtx, {}), /do not overlap in 3D/i);

  // Incomplete pick (< 2 bodies) passed directly to build refuses cleanly instead of TypeError
  const incompleteCtx: Ctx = { doc: tangentDoc, bodies: tangentBodies, selection: { bodies: [0], faces: [], edges: [] } };
  assert.throws(() => intersectCmd.build!(incompleteCtx, {}), /Select two solid bodies/i);

  // Unified CommandRegistry boolean intersect also refuses VALUE and preserves both bodies untouched
  const regTangent = registry.execute({ doc: tangentDoc }, 'boolean', { operation: 'intersect', targetNode: 1, toolNode: 3 });
  assert.equal(regTangent.ok, false);
  assert.equal(regTangent.refusal?.code, 'VALUE');
  assert.match(regTangent.refusal?.message ?? '', /no 3D overlap/i);
  assert.equal(bodiesOf(regTangent.doc).length, 2);

  // 2. Overlapping-AABB diagonal disjoint cylinders: R=8 at (-6,-6) and (6,6) (center dist 16.97 > 16)
  let diagDoc = cylCmd.build!(baseCtx, { ...cylDefaults, r: 8, h: 20, x: -6, y: -6 });
  diagDoc = cylCmd.build!({ doc: diagDoc, bodies: bodiesOf(diagDoc), selection: { bodies: [], faces: [], edges: [] } }, { ...cylDefaults, r: 8, h: 20, x: 6, y: 6 });
  const diagBodies = bodiesOf(diagDoc);
  const diagCtx: Ctx = { doc: diagDoc, bodies: diagBodies, selection: { bodies: [0, 1], faces: [], edges: [] } };
  assert.throws(() => intersectCmd.build!(diagCtx, {}), /no 3D overlap/i);
  assert.throws(() => intersectCmd.build!(diagCtx, { keepTool: true }), /no 3D overlap/i);
  const regDiag = registry.execute({ doc: diagDoc }, 'boolean', { operation: 'intersect', targetNode: 1, toolNode: 3 });
  assert.equal(regDiag.ok, false);
  assert.equal(regDiag.refusal?.code, 'VALUE');
  assert.equal(bodiesOf(regDiag.doc).length, 2);

  // 3. Overlapping cylinders at X=-4 and X=+4 (R=8, h=20) SUCCEED across both command & registry
  let overlapDoc = cylCmd.build!(baseCtx, { ...cylDefaults, r: 8, h: 20, x: -4, y: 0 });
  overlapDoc = cylCmd.build!({ doc: overlapDoc, bodies: bodiesOf(overlapDoc), selection: { bodies: [], faces: [], edges: [] } }, { ...cylDefaults, r: 8, h: 20, x: 4, y: 0 });
  const overlapBodies = bodiesOf(overlapDoc);
  const overlapCtx: Ctx = { doc: overlapDoc, bodies: overlapBodies, selection: { bodies: [0, 1], faces: [], edges: [] } };
  assert.equal(intersectCmd.available(overlapCtx).ok, true);
  assert.equal(intersectCmd.steps?.(overlapCtx, {})[0]?.done, true);
  const mergedBodies = bodiesOf(intersectCmd.build!(overlapCtx, {}));
  assert.equal(mergedBodies.length, 1);
  // Exact lens area of two R=8 circles separated by d=8: 2 * R^2 * acos(1/2) - (d/2)*sqrt(4R^2 - d^2) = 128*(pi/3) - 32*sqrt(3) ≈ 78.622 mm^2, * 20 ≈ 1572.44 mm^3
  const expectedVol = (2 * 64 * (Math.PI / 3) - 4 * Math.sqrt(256 - 64)) * 20;
  assert.ok(Math.abs((mergedBodies[0].volume ?? 0) - expectedVol) < 1, `got ${mergedBodies[0].volume}, expected ~${expectedVol.toFixed(2)}`);

  const regOverlap = registry.execute({ doc: overlapDoc }, 'boolean', { operation: 'intersect', targetNode: 1, toolNode: 3 });
  assert.equal(regOverlap.ok, true);
  if (regOverlap.ok) {
    assert.equal(regOverlap.bodyCount, 1);
    assert.ok(Math.abs(regOverlap.volumeMm3 - expectedVol) < 1);
  }
});

test('#4169 disjoint profile Extrude Intersect refuses cleanly across profileCommands and commandRegistry', () => {
  const extrudeCmd = commandById('extrude')!;
  const registry = createDefaultCadCommandRegistry();

  // Base box [0..20, 0..20, 0..10]
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  // Sketch on top face plane (z = 10) completely outside the box at x [40..50]
  const skIdx = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [40, 0],
    max: [50, 10],
    on: { node: 1, side: 'solid' },
    plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const bodies = bodiesOf(doc);

  // 1. Studio extrudeCommand op: 'intersect' refuses cleanly
  const ctx: Ctx = { doc, bodies, selection: { bodies: [], faces: [], edges: [], sketches: [skIdx] } };
  assert.throws(
    () => extrudeCmd.build!(ctx, { h: 8, draft: 0, op: 'intersect', depth: 'distance' }),
    /no 3D overlap/i,
  );

  // 2. CommandRegistry extrude operation: 'intersect' and native op: 'intersect' both refuse cleanly
  const regOp = registry.execute({ doc }, 'extrude', { sketch: skIdx, height: 8, operation: 'intersect', targetNode: 1 });
  assert.equal(regOp.ok, false);
  assert.equal(regOp.refusal?.code, 'VALUE');
  assert.equal(bodiesOf(regOp.doc).length, 1);

  const regNative = registry.execute({ doc }, 'extrude', { sketch: skIdx, height: 8, op: 'intersect', targetNode: 1 });
  assert.equal(regNative.ok, false);
  assert.ok(regNative.refusal?.code === 'VALUE' || regNative.refusal?.code === 'GEOMETRY', String(regNative.refusal?.code));
  assert.equal(bodiesOf(regNative.doc).length, 1);

  // 3. Overlapping sketch extruded downward into the box with op: 'intersect' SUCCEEDS (10 x 10 x 5 = 500 mm^3)
  let okDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  okDoc = withNode(okDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const okSk = okDoc.nodes.length;
  okDoc = withNode(okDoc, { kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [15, 15] });
  const okRes = registry.execute({ doc: okDoc }, 'extrude', { sketch: okSk, height: 5, operation: 'intersect', targetNode: 1 });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.bodyCount, 1);
    assert.ok(Math.abs(okRes.volumeMm3 - 500) < 0.5, String(okRes.volumeMm3));
  }
});

test('#531 disjoint Subtract (difference) refuses cleanly across commands & commandRegistry without destroying the tool body', () => {
  const diffCmd = commandById('difference')!;
  const registry = createDefaultCadCommandRegistry();

  // Target plate Z=[0..8] + disjoint Cylinder Z=[30..38] (22 mm Z gap, exact #531 repro)
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [32, 16],
    radius: 6,
    plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 8, op: 'new' });
  const bodies = bodiesOf(doc);
  assert.equal(bodies.length, 2);

  const ctx: Ctx = { doc, bodies, selection: { bodies: [0, 1], faces: [], edges: [] } };
  assert.throws(() => diffCmd.build!(ctx, {}), /does not overlap|without cutting/i);

  const reg = registry.execute({ doc }, 'boolean', { operation: 'difference', targetNode: 1, toolNode: 3 });
  assert.equal(reg.ok, false);
  assert.equal(reg.refusal?.code, 'VALUE');
  assert.equal(bodiesOf(reg.doc).length, 2, 'disjoint Subtract refusal must preserve both bodies');

  // Concave L-bracket + box in empty notch (overlapping AABBs, zero 3D volume overlap) also refused
  let lDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'polygon',
    points: [[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]],
  });
  lDoc = withNode(lDoc, { kind: 'extrude', sketch: 0, height: 10 });
  lDoc = withNode(lDoc, { kind: 'sketch', profile: 'rectangle', min: [15, 15], max: [25, 25] });
  lDoc = withNode(lDoc, { kind: 'extrude', sketch: 2, height: 10, op: 'new' });
  const lBodies = bodiesOf(lDoc);
  const lCtx: Ctx = { doc: lDoc, bodies: lBodies, selection: { bodies: [0, 1], faces: [], edges: [] } };
  assert.throws(() => diffCmd.build!(lCtx, {}), /does not overlap|without cutting/i);

  // Control: overlapping Subtract succeeds and reduces target volume
  let cutDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  cutDoc = withNode(cutDoc, { kind: 'extrude', sketch: 0, height: 10 });
  cutDoc = withNode(cutDoc, { kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [15, 15] });
  cutDoc = withNode(cutDoc, { kind: 'extrude', sketch: 2, height: 10, op: 'new' });
  const cutRes = registry.execute({ doc: cutDoc }, 'boolean', { operation: 'difference', targetNode: 1, toolNode: 3 });
  assert.equal(cutRes.ok, true);
  if (cutRes.ok) {
    assert.equal(cutRes.bodyCount, 1);
    assert.ok(Math.abs(cutRes.volumeMm3 - 3000) < 1, `expected 3000 mm³, got ${cutRes.volumeMm3}`);
  }
});
