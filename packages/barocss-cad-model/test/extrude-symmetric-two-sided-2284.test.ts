import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function rectSketchCtx(w = 20, d = 10): Ctx {
  const doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] });
  return { doc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
}

const extrudeCmd = commandById('extrude')!;

test('extrude one-side default remains backward compatible', () => {
  const ctx = rectSketchCtx();
  const defs = extrudeCmd.defaults!(ctx);
  assert.equal(defs.direction, 'one-side');
  assert.equal(defs.h, 8);

  const built = extrudeCmd.build!(ctx, defs);
  const node = built.nodes[built.nodes.length - 1];
  assert.equal(node.kind, 'extrude');
  assert.equal(node.height, 8);
  assert.equal(node.from, undefined);

  const ev = evaluateDoc(built, built.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.title);
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.min[2] - 0) < 1e-3);
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.max[2] - 8) < 1e-3);
});

test('extrude symmetric centers total distance about start offset with scale=2 3D handle', () => {
  const ctx = rectSketchCtx(20, 10);
  const v = { ...extrudeCmd.defaults!(ctx), direction: 'symmetric', h: 12, from: 2 };

  const handles = extrudeCmd.handles!(ctx, v);
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'h');
  assert.equal(handles[0].scale, 2);
  // Centered at from=2 with total h=12 -> positive face at z = 2 + 6 = 8
  assert.ok(Math.abs(handles[0].at[2] - 8) < 1e-3);

  const built = extrudeCmd.build!(ctx, v);
  const ev = evaluateDoc(built, built.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.title);
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.min[2] - -4) < 1e-3);
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.max[2] - 8) < 1e-3);
  assert.ok(Math.abs(ev.bodies[0].volume - 20 * 10 * 12) < 1e-2);
});

test('extrude two-sided extrudes independently along +normal and -normal with dual 3D handles', () => {
  const ctx = rectSketchCtx(20, 10);
  const v = { ...extrudeCmd.defaults!(ctx), direction: 'two-sided', h: 10, h2: 6, from: 0 };

  const handles = extrudeCmd.handles!(ctx, v);
  assert.deepEqual(handles.map(h => h.key), ['h', 'h2']);
  assert.ok(Math.abs(handles[0].at[2] - 10) < 1e-3);
  assert.deepEqual(handles[0].dir, [0, 0, 1]);
  assert.ok(Math.abs(handles[1].at[2] - -6) < 1e-3);
  assert.deepEqual(handles[1].dir, [0, 0, -1]);

  const built = extrudeCmd.build!(ctx, v);
  const ev = evaluateDoc(built, built.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.title);
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.min[2] - -6) < 1e-3);
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.max[2] - 10) < 1e-3);
  assert.ok(Math.abs(ev.bodies[0].volume - 20 * 10 * 16) < 1e-2);
});

test('extrude refuses invalid direction or non-positive symmetric/two-sided distances', () => {
  const ctx = rectSketchCtx();
  const base = extrudeCmd.defaults!(ctx);
  assert.throws(() => extrudeCmd.build!(ctx, { ...base, direction: 'bogus' }), /Direction/i);
  assert.throws(() => extrudeCmd.build!(ctx, { ...base, direction: 'symmetric', h: 0 }), /Symmetric/i);
  assert.throws(() => extrudeCmd.build!(ctx, { ...base, direction: 'two-sided', h: 5, h2: 0 }), /Distance 2/i);
});
