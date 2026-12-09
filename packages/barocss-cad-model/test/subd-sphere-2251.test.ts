import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { quadballCage } from '../src/app/primitives';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const emptyCtx = (): Ctx => ({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } });

test('#2251 quadballCage produces a pure-quad sphere cage resting on z with all vertices at radius r', () => {
  const cage = quadballCage(16, 2, [5, -3, 2]);
  assert.equal(cage.faces.length, 6 * 2 * 2, '6 * n^2 quads');
  assert.ok(cage.faces.every(f => f.length === 4), 'every face must be a quad');
  for (let i = 0; i < cage.positions.length; i += 3) {
    const dx = cage.positions[i] - 5;
    const dy = cage.positions[i + 1] - (-3);
    const dz = cage.positions[i + 2] - (2 + 16);
    const dist = Math.hypot(dx, dy, dz);
    assert.ok(Math.abs(dist - 16) < 1e-4, `vertex distance ${dist} should equal radius 16`);
  }
});

test('#2251 subd-sphere command creates a watertight SubD sphere with radial 3D handle', () => {
  const ctx = emptyCtx();
  const cmd = commandById('subd-sphere')!;
  const defs = cmd.defaults!(ctx);
  assert.equal(defs.r, 16);
  assert.equal(defs.n, 2);

  const handles = cmd.handles!(ctx, { ...defs, r: 16, x: 0, y: 0, z: 0 });
  const rHandle = handles.find(h => h.key === 'r');
  assert.ok(rHandle, 'expected radial 3D handle');
  assert.deepEqual(rHandle.at, [16, 0, 16]);

  const doc = cmd.build!(ctx, { ...defs, r: 16, n: 2, x: 0, y: 0, z: 0 });
  const ev = evaluateDoc(doc, doc.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.message);
  assert.equal(ev.bodies.length, 1);
  // Catmull-Clark limit surface shrinks inside its control cage; n=2 > 50% sphere volume and n=4 converges > 80%
  const sphereVol = (4 / 3) * Math.PI * 16 ** 3;
  assert.ok(ev.bodies[0].volume > sphereVol * 0.5 && ev.bodies[0].volume <= sphereVol * 1.05,
    `expected n=2 spherical volume > 50% of ${sphereVol.toFixed(0)}, got ${ev.bodies[0].volume.toFixed(0)}`);

  const docFine = cmd.build!(ctx, { ...defs, r: 16, n: 4, x: 0, y: 0, z: 0 });
  const evFine = evaluateDoc(docFine, docFine.nodes.length - 1);
  assert.ok(evFine.ok, evFine.ok ? '' : evFine.message);
  assert.ok(evFine.bodies[0].volume > ev.bodies[0].volume && evFine.bodies[0].volume > sphereVol * 0.8,
    `expected n=4 volume to converge closer to ${sphereVol.toFixed(0)}, got ${evFine.bodies[0].volume.toFixed(0)}`);
});
