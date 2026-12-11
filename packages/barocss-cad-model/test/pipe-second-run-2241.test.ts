import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

test('#2241 pipe supports independent Second run (h2) with 3D end-tip drag handle', () => {
  const doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 });
  const ctx: Ctx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [0] } };
  const cmd = commandById('pipe')!;

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.h, 8);
  assert.equal(defs.h2, 8);

  const vals = { ...defs, h: 10, h2: 30, bend: 15, bendAngle: 90, toward: 'x' };
  const handles = cmd.handles!(ctx, vals);
  const h2Handle = handles.find(h => h.key === 'h2');
  assert.ok(h2Handle, 'expected h2 end-tip 3D drag handle');
  // Start (0,0,0) -> +Z by 10 -> 90° bend of R=15 toward +X ends at (15, 0, 25) -> +X by 30 ends at (45, 0, 25)
  assert.ok(Math.abs(h2Handle.at[0] - 45) < 1e-3, `expected h2 handle X=45, got ${h2Handle.at[0]}`);
  assert.ok(Math.abs(h2Handle.at[2] - 25) < 1e-3, `expected h2 handle Z=25, got ${h2Handle.at[2]}`);
  assert.ok(Math.abs(h2Handle.dir[0] - 1) < 1e-3, `expected h2 handle dir +X, got ${h2Handle.dir}`);

  const built = cmd.build!(ctx, vals);
  const sweepNode = built.nodes[built.nodes.length - 1];
  assert.equal(sweepNode.kind, 'sweep');
  assert.equal(sweepNode.path[0].kind, 'straight');
  assert.equal(sweepNode.path[0].length, 10);
  assert.equal(sweepNode.path[2].kind, 'straight');
  assert.equal(sweepNode.path[2].length, 30);

  const ev = evaluateDoc(built, built.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.message);
  assert.ok(ev.bodies[0].volume > 0);
  // Bounding box X max should extend to ~45 mm (start 0 + bend 15 + second run 30)
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.max[0] - 45) < 0.5, `expected X max ~45, got ${ev.bodies[0].mesh.bounds.max[0]}`);
});
