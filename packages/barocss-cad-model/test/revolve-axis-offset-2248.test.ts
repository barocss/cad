import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

test('#2248 revolve supports Axis offset (mm) with 3D offset handle to revolve a centered circle into a torus', () => {
  // Circle centered at (0, 0) with radius 4 mm cannot be revolved around origin Y axis (crosses axis),
  // but offsetting the Y axis to X = -15 mm creates a clean R=15, r=4 torus!
  const doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 });
  const ctx: Ctx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [0] } };
  const cmd = commandById('revolve')!;

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.axisOffset, 0);

  const vals = { ...defs, axis: 'y', axisOffset: -15, deg: 360 };
  const handles = cmd.handles!(ctx, vals);
  const offsetHandle = handles.find(h => h.key === 'axisOffset');
  const degHandle = handles.find(h => h.key === 'deg');
  assert.ok(offsetHandle, 'expected 3D axisOffset handle');
  assert.ok(degHandle, 'expected 3D deg arc handle');
  assert.ok(Math.abs(offsetHandle.at[0] - (-15)) < 1e-6, `expected axisOffset handle at X=-15, got ${offsetHandle.at[0]}`);
  assert.ok(Math.abs(offsetHandle.dir[0] - 1) < 1e-6, `expected axisOffset handle dir +X, got ${offsetHandle.dir}`);

  const built = cmd.build!(ctx, vals);
  const revNode = built.nodes[built.nodes.length - 1];
  assert.equal(revNode.kind, 'revolve');
  assert.deepEqual(revNode.origin, [-15, 0]);

  const ev = evaluateDoc(built, built.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.message);
  // Torus volume = 2 * pi^2 * R * r^2 = 2 * pi^2 * 15 * 16 ≈ 4737.41 mm^3
  const expectedVol = 2 * Math.PI * Math.PI * 15 * 16;
  assert.ok(
    Math.abs(ev.bodies[0].volume - expectedVol) / expectedVol < 0.02,
    `expected torus volume ~${expectedVol.toFixed(1)}, got ${ev.bodies[0].volume.toFixed(1)}`,
  );
});
