import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { rectanglePart, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function boxDoc(w = 10, d = 12, h = 8): StudioDoc {
  return rectanglePart(w, d, h);
}

function pickedBox(doc: StudioDoc): Ctx {
  const r = evaluateDoc(doc, 1);
  assert.ok(r.ok, r.ok ? '' : r.error.title);
  assert.equal(r.bodies.length, 1);
  return {
    doc,
    bodies: r.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
  };
}

const linearCmd = () => commands.find(c => c.id === 'linear-pattern')!;

test('linear-pattern defaults to single row (count2=1) with backward-compatible 2 handles and 1 node', () => {
  const ctx = pickedBox(boxDoc());
  const cmd = linearCmd();
  const v = cmd.defaults!(ctx);
  assert.equal(v.count2, 1);
  assert.equal(v.axis2, 'y');
  assert.equal(v.spacing2, 20);

  const handles = cmd.handles!(ctx, v);
  assert.deepEqual(handles.map(h => h.key), ['spacing', 'count']);

  const baseNodeCount = ctx.doc.nodes.length;
  const built = cmd.build!(ctx, v);
  assert.equal(built.nodes.length, baseNodeCount + 1);
  assert.equal(built.nodes[baseNodeCount].kind, 'linear-pattern');
});

test('linear-pattern 2D grid (One body) chains second linear-pattern and produces 3x2 volume & bounds', () => {
  const ctx = pickedBox(boxDoc(10, 12, 8));
  const baseVol = ctx.bodies[0].volume;
  const baseNodeCount = ctx.doc.nodes.length;
  const cmd = linearCmd();
  const v = {
    ...cmd.defaults!(ctx),
    axis: 'x',
    spacing: 20,
    count: 3,
    count2: 2,
    axis2: 'y',
    spacing2: 24,
    result: 'one',
  };

  const handles = cmd.handles!(ctx, v);
  assert.deepEqual(handles.map(h => h.key), ['spacing', 'count', 'spacing2', 'count2']);
  assert.deepEqual(handles.find(h => h.key === 'spacing2')?.dir, [0, 1, 0]);
  assert.deepEqual(handles.find(h => h.key === 'count2')?.dir, [0, 1, 0]);

  const built = cmd.build!(ctx, v);
  assert.equal(built.nodes.length, baseNodeCount + 2);
  assert.equal(built.nodes[baseNodeCount].kind, 'linear-pattern');
  assert.equal(built.nodes[baseNodeCount + 1].kind, 'linear-pattern');

  const evaluated = evaluateDoc(built, 1);
  assert.ok(evaluated.ok, evaluated.ok ? '' : evaluated.error.title);
  assert.equal(evaluated.bodies.length, 1);
  assert.ok(
    Math.abs(evaluated.bodies[0].volume - baseVol * 6) < 1e-2,
    `expected 6x volume (${baseVol * 6}), got ${evaluated.bodies[0].volume}`,
  );
  const { min, max } = evaluated.bodies[0].mesh.bounds;
  assert.ok(Math.abs(min[0] - 0) < 1e-3 && Math.abs(max[0] - 50) < 1e-3);
  assert.ok(Math.abs(min[1] - 0) < 1e-3 && Math.abs(max[1] - 36) < 1e-3);
});

test('linear-pattern 2D grid (Separate bodies) creates n*n2 independent bodies including negative spacing2', () => {
  const ctx = pickedBox(boxDoc(10, 10, 8));
  const cmd = linearCmd();
  const v = {
    ...cmd.defaults!(ctx),
    axis: 'x',
    spacing: 18,
    count: 3,
    count2: 2,
    axis2: 'z',
    spacing2: -15,
    result: 'separate',
  };

  const handles = cmd.handles!(ctx, v);
  assert.deepEqual(handles.find(h => h.key === 'spacing2')?.dir, [0, 0, 1]);
  assert.deepEqual(handles.find(h => h.key === 'count2')?.dir, [0, 0, -1]);

  const built = cmd.build!(ctx, v);
  const evaluated = evaluateDoc(built, 1);
  assert.equal(evaluated.bodies.length, 6);
  const mins = evaluated.bodies
    .map(b => [Math.round(b.mesh.bounds.min[0]), Math.round(b.mesh.bounds.min[2])])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  assert.deepEqual(mins, [
    [0, -15], [0, 0],
    [18, -15], [18, 0],
    [36, -15], [36, 0],
  ]);
});

test('linear-pattern derive switches axis2 when axis collides with axis2', () => {
  const ctx = pickedBox(boxDoc());
  const cmd = linearCmd();
  const v0 = { ...cmd.defaults!(ctx), axis: 'y', axis2: 'y', count2: 2 };
  const derived = cmd.derive!(ctx, v0, ['axis']);
  assert.equal(derived.axis2, 'x');
});

test('linear-pattern refuses invalid 2D grid inputs', () => {
  const ctx = pickedBox(boxDoc());
  const cmd = linearCmd();
  const base = cmd.defaults!(ctx);

  assert.throws(
    () => cmd.build!(ctx, { ...base, axis: 'x', axis2: 'x', count2: 2, spacing2: 20 }),
    /different axis/i,
  );
  assert.throws(
    () => cmd.build!(ctx, { ...base, distanceMode: 'span', span: 40, count2: 2 }),
    /Spacing mode/i,
  );
  assert.throws(
    () => cmd.build!(ctx, { ...base, count2: 21, axis2: 'y', spacing2: 20 }),
    /Count 2/i,
  );
  assert.throws(
    () => cmd.build!(ctx, { ...base, count2: 2, axis2: 'y', spacing2: 0, result: 'one' }),
    /Spacing 2/i,
  );
});
