import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import type { SketchNode } from '../src/doc/types';

function sketchCtx(sketch: SketchNode): Ctx {
  const doc = withNode(emptyDoc(), sketch);
  return {
    doc,
    bodies: [],
    selection: { faces: [], edges: [], bodies: [], sketches: [0] },
  };
}

const pipeCmd = () => commands.find(c => c.id === 'pipe')!;

test('pipe defaults wall to 0 and keeps exact solid pipe behavior without extra sketch nodes', () => {
  const ctx = sketchCtx({ kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 });
  const cmd = pipeCmd();
  const v = cmd.defaults!(ctx);
  assert.equal(v.wall, 0);

  const solidDoc = cmd.build!(ctx, { ...v, h: 10, h2: 14, bend: 20, bendAngle: 90, toward: 'x', wall: 0 });
  assert.equal(solidDoc.nodes.length, 2);
  assert.equal(solidDoc.nodes[1].kind, 'sweep');

  const res = evaluateDoc(solidDoc, solidDoc.nodes.length - 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  assert.equal(res.bodies.length, 1);
  const pathLen = 10 + (Math.PI / 2) * 20 + 14;
  const expectedVol = Math.PI * 6 * 6 * pathLen;
  assert.ok(
    Math.abs(res.bodies[0].volume - expectedVol) / expectedVol < 1e-3,
    `expected solid volume ~${expectedVol.toFixed(1)}, got ${res.bodies[0].volume.toFixed(1)}`,
  );
});

test('pipe with wall > 0 sweeps an exact hollow circular pipe elbow', () => {
  const ctx = sketchCtx({ kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 });
  const cmd = pipeCmd();
  const base = cmd.defaults!(ctx);

  const solidDoc = cmd.build!(ctx, { ...base, h: 10, h2: 14, bend: 20, bendAngle: 90, toward: 'x', wall: 0 });
  const solidRes = evaluateDoc(solidDoc, solidDoc.nodes.length - 1);
  assert.ok(solidRes.ok, solidRes.ok ? '' : `${solidRes.error.title}: ${solidRes.error.detail}`);

  const hollowDoc = cmd.build!(ctx, { ...base, h: 10, h2: 14, bend: 20, bendAngle: 90, toward: 'x', wall: 1.5 });
  assert.equal(hollowDoc.nodes.length, 3);
  assert.equal(hollowDoc.nodes[1].kind, 'sketch');
  assert.equal(hollowDoc.nodes[2].kind, 'sweep');

  const hollowRes = evaluateDoc(hollowDoc, hollowDoc.nodes.length - 1);
  assert.ok(hollowRes.ok, hollowRes.ok ? '' : `${hollowRes.error.title}: ${hollowRes.error.detail}`);
  assert.equal(hollowRes.bodies.length, 1);

  const pathLen = 10 + (Math.PI / 2) * 20 + 14;
  const expectedHollowVol = Math.PI * (6 * 6 - 4.5 * 4.5) * pathLen;
  assert.ok(
    Math.abs(hollowRes.bodies[0].volume - expectedHollowVol) / expectedHollowVol < 1e-3,
    `expected hollow volume ~${expectedHollowVol.toFixed(1)}, got ${hollowRes.bodies[0].volume.toFixed(1)}`,
  );
  assert.ok(hollowRes.bodies[0].mesh.faces.length > solidRes.bodies[0].mesh.faces.length);
});

test('pipe with wall > 0 sweeps an exact hollow rectangular duct elbow', () => {
  const ctx = sketchCtx({ kind: 'sketch', profile: 'rectangle', min: [-6, -5], max: [6, 5] });
  const cmd = pipeCmd();
  const hollowDoc = cmd.build!(ctx, {
    ...cmd.defaults!(ctx),
    h: 12,
    h2: 16,
    bend: 24,
    bendAngle: 90,
    toward: 'x',
    wall: 2,
  });

  const res = evaluateDoc(hollowDoc, hollowDoc.nodes.length - 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  assert.equal(res.bodies.length, 1);

  const pathLen = 12 + (Math.PI / 2) * 24 + 16;
  const expectedArea = 12 * 10 - 8 * 6;
  const expectedVol = expectedArea * pathLen;
  assert.ok(
    Math.abs(res.bodies[0].volume - expectedVol) / expectedVol < 1e-3,
    `expected hollow duct volume ~${expectedVol.toFixed(1)}, got ${res.bodies[0].volume.toFixed(1)}`,
  );
});

test('pipe refuses negative wall, collapsing wall thickness, or sketches that already have holes', () => {
  const cmd = pipeCmd();
  const circleCtx = sketchCtx({ kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 });
  const base = cmd.defaults!(circleCtx);

  assert.throws(
    () => cmd.build!(circleCtx, { ...base, wall: -1 }),
    /Wall thickness/i,
  );
  assert.throws(
    () => cmd.build!(circleCtx, { ...base, wall: 5.5 }),
    /Wall thickness/i,
  );

  const holedCtx = sketchCtx({
    kind: 'sketch',
    profile: 'rectangle',
    min: [-10, -10],
    max: [10, 10],
    holes: [[
      { kind: 'line', start: [-3, -3] },
      { kind: 'line', start: [3, -3] },
      { kind: 'line', start: [3, 3] },
      { kind: 'line', start: [-3, 3] },
    ]],
  });
  assert.throws(
    () => cmd.build!(holedCtx, { ...cmd.defaults!(holedCtx), wall: 1 }),
    /existing holes/i,
  );
});
