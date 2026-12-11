import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';
import type { Ctx } from '../src/app/commands';

function ctxFor(doc: ReturnType<typeof emptyDoc>, sketches: number[]): Ctx {
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  return {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches },
    direct: [],
  };
}

test('Extrude exposes Start offset (from), offsets built solid and 3D handle tip along sketch normal', () => {
  const doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 12] });
  const ctx = ctxFor(doc, [0]);
  const extrude = commandById('extrude')!;
  const fields = extrude.fields!(ctx, { op: 'new', depth: 'distance' });
  assert.ok(fields.some(f => f.key === 'from' && f.label === 'Start offset'), 'Start offset field should exist');

  const defaults = extrude.defaults!(ctx);
  assert.equal(defaults.from, 0);

  const built = extrude.build!(ctx, { ...defaults, h: 10, from: 6, draft: 0 });
  const node = built.nodes[built.nodes.length - 1];
  assert.equal(node.kind, 'extrude');
  assert.equal(node.from, 6);
  assert.equal(node.height, 10);

  const ev = evaluateDoc(built, 2);
  assert.ok(ev.ok);
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.min[2] - 6) < 1e-4, `expected min Z = 6, got ${ev.bodies[0].mesh.bounds.min[2]}`);
  assert.ok(Math.abs(ev.bodies[0].mesh.bounds.max[2] - 16) < 1e-4, `expected max Z = 16, got ${ev.bodies[0].mesh.bounds.max[2]}`);

  const handles = extrude.handles!(ctx, { ...defaults, h: 10, from: 6, draft: 0 });
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'h');
  assert.ok(Math.abs(handles[0].at[2] - 16) < 1e-4, `expected handle Z at from+h = 16, got ${handles[0].at[2]}`);
});
