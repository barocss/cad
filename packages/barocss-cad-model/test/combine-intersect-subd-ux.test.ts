import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { commands, type Ctx } from '../src/app/commands';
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
