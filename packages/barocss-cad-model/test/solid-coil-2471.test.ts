import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { emptyDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

test('coil primitive creates watertight circular, square, triangular, and conical tapered helical solids (#2471)', () => {
  const cmd = commands.find(c => c.id === 'coil');
  assert.ok(cmd, 'coil command must be registered');

  const ctx: Ctx = { doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const base = cmd.defaults!(ctx);

  for (const variant of [
    { name: 'circular', values: { ...base, section: 'circular', d: 24, revs: 3, h: 36, s: 4, taper: 0, hand: 'right' } },
    { name: 'square', values: { ...base, section: 'square', d: 26, revs: 2.5, h: 35, s: 4, taper: 0, hand: 'right' } },
    { name: 'triangular', values: { ...base, section: 'triangular', d: 24, revs: 2, h: 28, s: 4, taper: 0, hand: 'left' } },
    { name: 'conical_taper', values: { ...base, section: 'circular', d: 30, revs: 3, h: 36, s: 3.5, taper: -10, hand: 'right' } },
  ]) {
    const doc = cmd.build!(ctx, variant.values);
    const ev = evaluateDoc(doc, 1);
    assert.ok(ev.ok, `${variant.name} failed: ${ev.ok ? '' : JSON.stringify(ev.error)}`);
    assert.equal(ev.bodies.length, 1, `${variant.name} expected 1 solid body`);
    assert.equal(ev.bodies[0].topology?.kind, 'solid', `${variant.name} expected closed solid`);
    assert.ok((ev.bodies[0].mass ?? 0) > 0, `${variant.name} expected positive mass`);
  }

  // Refuses self-colliding pitch and overly narrow conical taper cleanly
  assert.throws(() => cmd.build!(ctx, { ...base, d: 24, revs: 10, h: 20, s: 4, taper: 0 }), /pitch/i);
  assert.throws(() => cmd.build!(ctx, { ...base, d: 16, revs: 3, h: 36, s: 4, taper: -25 }), /radius/i);
});
