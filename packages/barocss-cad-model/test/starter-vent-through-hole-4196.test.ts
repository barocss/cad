import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { starterDoc } from '../src/doc/graph';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';

test('Studio starterDoc top face with through-hole Ø8 builds strict manifold vents across patterns and angles (#4196)', async () => {
  const baseDoc = starterDoc();
  const baseEval = evaluateDoc(baseDoc, 1);
  assert.equal(baseEval.ok, true);
  if (!baseEval.ok) return;

  const baseBody = baseEval.bodies[0];
  assert.ok(Math.abs(baseBody.volume - (64 * 32 * 8 - Math.PI * 16 * 8)) < 1);
  const topFaceIndex = baseBody.mesh.faces.findIndex(f => f.name.split('+').includes('n1.top'));
  assert.ok(topFaceIndex >= 0, 'expected n1.top face on starterDoc body');

  const ventCmd = commandById('vent');
  assert.ok(ventCmd, 'expected vent command');

  const ctx: Ctx = {
    doc: baseDoc,
    bodies: baseEval.bodies,
    selection: { faces: [{ body: 0, face: topFaceIndex }], edges: [], bodies: [] },
    pick: [29.5, 24, 8],
  };
  assert.equal(ventCmd.available(ctx).ok, true);

  const defaults = ventCmd.defaults!(ctx);
  assert.equal(defaults.x, 29.5);
  assert.equal(defaults.y, 24);
  assert.equal(defaults.width, 38.5);
  assert.equal(defaults.height, 12);

  for (const [label, overrides] of [
    ['default linear 38.5x12 0deg', {}],
    ['reduced linear 12x12 15deg', { width: 12, height: 12, angle: 15 }],
    ['crossing + tangent linear 38.5x17 at y=16.5', { y: 16.5, height: 17 }],
    ['honeycomb on holed top face', { pattern: 'honeycomb' }],
    ['radial on holed top face', { pattern: 'radial', x: 32, y: 16, boundary: 'circle', width: 24 }],
  ] as const) {
    const nextDoc = ventCmd.build!(ctx, { ...defaults, ...overrides });
    const ev = evaluateDoc(nextDoc, 2);
    assert.equal(ev.ok, true, `${label}: expected evaluateDoc ok, got ${!ev.ok ? ev.error.detail : ''}`);
    if (!ev.ok) continue;

    const breps = partBreps(nextDoc);
    assert.equal(breps.length, 1, `${label}: expected 1 solid B-rep`);
    const chk = checkBrep(breps[0].brep, { strict: true });
    assert.equal(chk.valid, true, `${label}: strict B-rep check failed: ${chk.issues.join('; ')}`);

    const vol = brepMassProperties(breps[0].brep, 1).volume;
    assert.ok(vol > 0 && vol < baseBody.volume, `${label}: expected reduced volume, got ${vol}`);

    if (label.startsWith('default')) {
      const encoded = encodeStudioFile(nextDoc);
      const reopened = await readStudioFile(encoded);
      assert.ok('doc' in reopened);
      const reBreps = partBreps(reopened.doc);
      assert.equal(checkBrep(reBreps[0].brep, { strict: true }).valid, true);
    }
  }
});
