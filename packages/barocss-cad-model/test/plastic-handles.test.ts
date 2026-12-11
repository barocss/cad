import test from 'node:test';
import assert from 'node:assert/strict';
import { mountingBossCommand, snapFitCommand } from '../src/app/enclosureCommands';
import { ATTACHED_RIB } from '../src/app/attachedRibCommand';
import type { Ctx } from '../src/app/commands';
import { rectanglePart } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function topFaceCtx(): Ctx {
  const doc = rectanglePart(60, 40, 8);
  const res = evaluateDoc(doc, 1);
  const body = res.bodies[0];
  const topIndex = body.mesh.faces.findIndex(f => f.normal[2] > 0.99);
  assert.ok(topIndex >= 0, 'expected top face');
  return {
    doc,
    bodies: res.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: topIndex }], edges: [] },
    direct: [],
  };
}

test('mountingBossCommand and snapFitCommand expose face-plane puck and dimension handles', () => {
  const ctx = topFaceCtx();
  const bossDefaults = mountingBossCommand.defaults!(ctx);
  const bossHandles = mountingBossCommand.handles!(ctx, { ...bossDefaults, x: 25, y: 15, height: 14, outerDiameter: 10 });
  assert.deepEqual(bossHandles.map(h => h.key), ['x', 'height', 'outerDiameter']);
  assert.equal(bossHandles[0].pair?.key, 'y');
  assert.deepEqual(bossHandles[0].at, [25, 15, 8]);
  assert.deepEqual(bossHandles[1].at, [25, 15, 22]);
  assert.deepEqual(bossHandles[1].dir, [0, 0, 1]);
  assert.equal(bossHandles[2].scale, 2);
  assert.deepEqual(bossHandles[2].at, [30, 15, 15]);

  const snapDefaults = snapFitCommand.defaults!(ctx);
  const snapHandles = snapFitCommand.handles!(ctx, { ...snapDefaults, x: 20, y: 12, beamLength: 10 });
  assert.deepEqual(snapHandles.map(h => h.key), ['x', 'beamLength']);
  assert.equal(snapHandles[0].pair?.key, 'y');
  assert.deepEqual(snapHandles[0].at, [20, 12, 8]);
  assert.deepEqual(snapHandles[1].at, [20, 12, 18]);
});

test('ATTACHED_RIB exposes face-plane puck, protrusion, and length handles', () => {
  const ctx = topFaceCtx();
  const defaults = ATTACHED_RIB.defaults!(ctx);
  const handles = ATTACHED_RIB.handles!(ctx, { ...defaults, x: 30, y: 20, height: 6, length: 24 });
  assert.deepEqual(handles.map(h => h.key), ['x', 'height', 'length']);
  assert.equal(handles[0].pair?.key, 'y');
  assert.deepEqual(handles[0].at, [30, 20, 8]);
  assert.deepEqual(handles[1].at, [30, 20, 14]);
  assert.deepEqual(handles[1].dir, [0, 0, 1]);
  assert.equal(handles[2].scale, 2);
  assert.deepEqual(handles[2].at, [42, 20, 11]);
});
