import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revolveCommand } from '../src/app/profileCommands';
import { editFields } from '../src/app/editFields';
import { editCommand } from '../src/app/editCommand';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import type { Ctx } from '../src/app/commands';
import type { StudioDoc } from '../src/doc/types';

function makeSketchDoc(): { doc: StudioDoc; ctx: Ctx } {
  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] },
    ],
  };
  const ctx: Ctx = {
    doc,
    bodies: [],
    selection: { bodies: [], faces: [], edges: [], sketches: [0] },
  };
  return { doc, ctx };
}

test('revolveCommand Symmetric mode centers partial revolve on Z=0 and exposes scale:2 arc handle (#2297)', () => {
  const { ctx } = makeSketchDoc();
  const base = revolveCommand.defaults!(ctx);
  assert.equal(base.direction, 'one-side');
  assert.equal(base.deg, 360);

  // Switching to symmetric from 360° automatically adjusts deg to 180°
  const symVals = revolveCommand.derive!(ctx, { ...base, direction: 'symmetric' }, ['direction']);
  assert.equal(symVals.deg, 180);

  const built = revolveCommand.build!(ctx, symVals);
  const revNode = built.nodes[built.nodes.length - 1];
  assert.equal(revNode.kind, 'revolve');
  if (revNode.kind !== 'revolve') throw new Error('expected revolve');
  assert.equal(revNode.direction, 'symmetric');
  assert.equal(revNode.angle, 180);
  assert.equal(featureLabel(revNode, built.nodes.length - 1, built.nodes), 'Revolve 180° sym');

  const ev = evaluateDoc(built, built.nodes.length - 1);
  assert.equal(ev.ok, true);
  assert.equal(ev.bodies.length, 1);
  const { min, max } = ev.bodies[0].mesh.bounds;
  assert.ok(Math.abs(min[2] + max[2]) < 1e-4, `Expected symmetric Z bounds, got [${min[2]}, ${max[2]}]`);
  assert.ok(max[2] > 19, `Expected maxZ ~ 20, got ${max[2]}`);

  const handles = revolveCommand.handles!(ctx, symVals);
  const degHandle = handles.find(h => h.key === 'deg');
  assert.ok(degHandle?.arc, 'Expected deg arc handle');
  assert.equal(degHandle?.scale, 2);
});

test('revolveCommand Two-sided mode sweeps both directions with opposing 3D arc handles and History edit (#2297)', () => {
  const { ctx } = makeSketchDoc();
  const base = revolveCommand.defaults!(ctx);

  // Switching to two-sided from 360° automatically adjusts to 120° / 60°
  const twoVals = revolveCommand.derive!(ctx, { ...base, direction: 'two-sided' }, ['direction']);
  assert.equal(twoVals.deg, 120);
  assert.equal(twoVals.deg2, 60);

  const vals = { ...twoVals, deg: 90, deg2: 30 };
  const built = revolveCommand.build!(ctx, vals);
  const revIndex = built.nodes.length - 1;
  const revNode = built.nodes[revIndex];
  assert.equal(revNode.kind, 'revolve');
  if (revNode.kind !== 'revolve') throw new Error('expected revolve');
  assert.equal(revNode.direction, 'two-sided');
  assert.equal(revNode.angle, 90);
  assert.equal(revNode.angle2, 30);
  assert.equal(featureLabel(revNode, revIndex, built.nodes), 'Revolve 90° / 30°');

  const ev = evaluateDoc(built, revIndex);
  assert.equal(ev.ok, true);
  assert.equal(ev.bodies.length, 1);
  const { min, max } = ev.bodies[0].mesh.bounds;
  assert.ok(Math.abs(min[2] - (-10)) < 0.2, `Expected minZ ~ -10, got ${min[2]}`);
  assert.ok(Math.abs(max[2] - 20) < 0.2, `Expected maxZ ~ 20, got ${max[2]}`);

  // Opposing 3D arc handles for deg and deg2
  const handles = revolveCommand.handles!(ctx, vals);
  const h1 = handles.find(h => h.key === 'deg');
  const h2 = handles.find(h => h.key === 'deg2');
  assert.ok(h1?.arc && h2?.arc, 'Expected both deg and deg2 arc handles');
  const dotAxes = h1!.arc!.axis[0] * h2!.arc!.axis[0] + h1!.arc!.axis[1] * h2!.arc!.axis[1] + h1!.arc!.axis[2] * h2!.arc!.axis[2];
  assert.ok(dotAxes < -0.99, `Expected opposing arc axes, got dot=${dotAxes}`);

  // History edit exposes direction, deg, deg2 and dual arc handles
  const fields = editFields(built.nodes, revIndex);
  assert.ok(fields.some(f => f.key === 'direction'));
  assert.ok(fields.some(f => f.key === 'deg'));
  assert.ok(fields.some(f => f.key === 'deg2'));
  const editCmd = editCommand(revIndex, built.nodes, built);
  assert.ok(editCmd);
  const editCtx: Ctx = { doc: built, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };
  const editHandles = editCmd!.handles!(editCtx, editCmd!.defaults!(editCtx));
  assert.deepEqual(editHandles.map(h => h.key), ['deg', 'deg2']);

  // Refuses when angle1 + angle2 > 360
  assert.throws(() => revolveCommand.build!(ctx, { ...vals, deg: 250, deg2: 150 }), /360/);
});
