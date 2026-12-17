import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '../src/doc/graph';
import { evaluatePart } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';

function starterTopFaceContext() {
  const doc = starterDoc();
  const ev = evaluatePart(doc, doc.nodes.length - 1);
  assert.equal(ev.ok, true, `starterDoc failed: ${ev.error ?? 'unknown'}`);
  assert.equal(ev.bodies.length, 1);
  const topIdx = ev.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
  assert.ok(topIdx >= 0, 'expected starterDoc top face');
  return {
    doc,
    bodies: ev.bodies,
    baseVolume: ev.bodies[0].volume,
    ctx: {
      doc,
      bodies: ev.bodies,
      selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [], sketches: [] },
      sketches: [],
      direct: [],
    },
  };
}

test('starterDoc holed top face supports default and rotated Vent commands cleanly (#4196)', () => {
  const { ctx, baseVolume } = starterTopFaceContext();
  const cmd = commandById('vent');
  assert.ok(cmd);
  const defs = cmd.defaults(ctx as never);

  const cases: Array<[string, Record<string, unknown>]> = [
    ['default 38.5x12 @ 0deg', { ...defs, x: 29.5, y: 24, width: 38.5, height: 12, angle: 0 }],
    ['rotated 12x12 @ 15deg', { ...defs, x: 29.5, y: 24, width: 12, height: 12, angle: 15 }],
  ];

  for (const [label, values] of cases) {
    const next = cmd.build!(ctx as never, values);
    const ev = evaluatePart(next, next.nodes.length - 1);
    assert.equal(ev.ok, true, `${label}: evaluatePart failed: ${ev.error ?? 'unknown'}`);
    assert.equal(ev.bodies.length, 1, `${label}: expected single body`);
    assert.ok(
      ev.bodies[0].volume > 0 && ev.bodies[0].volume < baseVolume,
      `${label}: expected volume reduction from ${baseVolume.toFixed(1)}, got ${ev.bodies[0].volume.toFixed(1)}`,
    );
    assert.ok(ev.bodies[0].mesh.faces.length > 0, `${label}: expected non-empty mesh`);
  }
});

test('starterDoc holed top face supports tangent Living Hinge command cleanly (#4196)', () => {
  const { ctx, baseVolume } = starterTopFaceContext();
  const cmd = commandById('living-hinge');
  assert.ok(cmd);
  const defs = cmd.defaults(ctx as never);

  const next = cmd.build!(ctx as never, {
    ...defs,
    pattern: 'staggered',
    x: 32,
    y: 22,
    hingeLength: 24,
    hingeWidth: 6,
    slitWidth: 2,
    slitPitch: 4,
    bridgeWidth: 2,
  });
  const ev = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev.ok, true, `living-hinge evaluatePart failed: ${ev.error ?? 'unknown'}`);
  assert.equal(ev.bodies.length, 1);
  assert.ok(ev.bodies[0].volume > 0 && ev.bodies[0].volume < baseVolume);
});
