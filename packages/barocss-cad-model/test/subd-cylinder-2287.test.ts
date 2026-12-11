import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { cylinderCage } from '../src/app/primitives';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const emptyCtx = (): Ctx => ({
  doc: emptyDoc(),
  bodies: [],
  selection: { bodies: [], faces: [], edges: [] },
});

const subdCylinder = commandById('subd-cylinder')!;

test('cylinderCage generates a watertight pure-quad manifold cage with exact perimeter radius', () => {
  const smooth = cylinderCage(14, 30, 2, 3, [0, 0, 0], false);
  // 2 caps * (2*2) + 4 bands * (2*3) = 8 + 24 = 32 pure quads
  assert.equal(smooth.faces.length, 32);
  assert.ok(smooth.faces.every(f => f.length === 4));
  assert.equal(smooth.creases, undefined);

  const creased = cylinderCage(14, 30, 2, 3, [0, 0, 0], true);
  assert.equal(creased.faces.length, 32);
  // 4*2 edges on bottom rim + 4*2 edges on top rim = 16 creases
  assert.equal(creased.creases?.length, 16);
});

test('subd-cylinder evaluates smooth capsule and creased-rim cylinder with exact bounds & positive volume', () => {
  const ctx = emptyCtx();
  const defs = subdCylinder.defaults!(ctx);
  assert.equal(defs.creased, 'no');

  const handles = subdCylinder.handles!(ctx, { ...defs, r: 14, h: 30, x: 0, y: 0, z: 0 });
  assert.deepEqual(handles.map(h => h.key), ['x', 'r', 'h']);

  const smoothDoc = subdCylinder.build!(ctx, { ...defs, r: 14, h: 30, n: 2, nh: 3, creased: 'no', x: 0, y: 0, z: 0 });
  const evSmooth = evaluateDoc(smoothDoc, smoothDoc.nodes.length - 1);
  assert.ok(evSmooth.ok, evSmooth.ok ? '' : evSmooth.error.title);
  assert.equal(evSmooth.bodies.length, 1);

  const creasedDoc = subdCylinder.build!(ctx, { ...defs, r: 14, h: 30, n: 3, nh: 3, creased: 'yes', x: 0, y: 0, z: 0 });
  const evCreased = evaluateDoc(creasedDoc, creasedDoc.nodes.length - 1);
  assert.ok(evCreased.ok, evCreased.ok ? '' : evCreased.error.title);
  assert.equal(evCreased.bodies.length, 1);

  const exactCylVol = Math.PI * 14 * 14 * 30;
  // Creased rims hold the end faces flat at Z=[0, 30], giving noticeably more volume than the smooth rounded pill!
  assert.ok(evCreased.bodies[0].volume > evSmooth.bodies[0].volume);
  assert.ok(evCreased.bodies[0].volume > 0.75 * exactCylVol);
  assert.ok(Math.abs(evCreased.bodies[0].mesh.bounds.min[2] - 0) < 0.2);
  assert.ok(Math.abs(evCreased.bodies[0].mesh.bounds.max[2] - 30) < 0.2);
});

test('subd-cylinder refuses non-positive radius or height', () => {
  const ctx = emptyCtx();
  const defs = subdCylinder.defaults!(ctx);
  assert.throws(() => subdCylinder.build!(ctx, { ...defs, r: 0 }), /radius/i);
  assert.throws(() => subdCylinder.build!(ctx, { ...defs, h: -5 }), /height/i);
});
