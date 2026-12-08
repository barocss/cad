import test from 'node:test';
import assert from 'node:assert/strict';
import { commandById, type Ctx } from '../src/app/commands';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const STARTER_BEARINGS = [
  { id: '608', designation: '608', bore: 8, outside: 22, width: 7, chamfer: 0.3, daMin: 10, daMax: 12, raMax: 0.3, estimate: true },
  { id: '6204', designation: '6204', bore: 20, outside: 47, width: 14, chamfer: 1.0, daMin: 25, daMax: 26.5, raMax: 1.0, estimate: true },
  { id: '6205', designation: '6205', bore: 25, outside: 52, width: 15, chamfer: 1.0, daMin: 30, daMax: 32, raMax: 1.0, estimate: true },
] as const;

test('#1977 Bearing defaults auto-select the first compatible bearing row for the shaft step diameter & shoulder', () => {
  const shaftCmd = commandById('shaft')!;
  const bearingCmd = commandById('bearing')!;
  const emptyCtx: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const shaftDoc = {
    ...shaftCmd.build!(emptyCtx, shaftCmd.defaults!(emptyCtx)),
    bearings: { version: 1 as const, rows: [...STARTER_BEARINGS] },
  };
  const ev = evaluateDoc(shaftDoc, 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.title);

  const ctx: Ctx = { doc: shaftDoc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  assert.equal(bearingCmd.available(ctx).ok, true);

  const defaults = bearingCmd.defaults!(ctx);
  assert.equal(defaults.row, '6204', 'should skip 608 (Ø8) and pick 6204 (Ø20) for the default Ø20-Ø25 shaft');
  assert.equal(defaults.step, 1);
  assert.equal(defaults.against, 'end');

  // Building & evaluating the default bearing succeeds cleanly with zero SEAT_FIT refusal.
  const built = bearingCmd.build!(ctx, defaults);
  const builtEv = evaluateDoc(built, 2);
  assert.ok(builtEv.ok, builtEv.ok ? '' : `${builtEv.error.title}: ${builtEv.error.hint}`);
  assert.equal(builtEv.bodies.length, 2);
});

test('#1977 Bearing defaults fall back to rows[0] when no loaded row fits any shaft step', () => {
  const shaftCmd = commandById('shaft')!;
  const bearingCmd = commandById('bearing')!;
  const emptyCtx: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const shaftDoc = {
    ...shaftCmd.build!(emptyCtx, shaftCmd.defaults!(emptyCtx)),
    bearings: { version: 1 as const, rows: [STARTER_BEARINGS[0]] },
  };
  const ev = evaluateDoc(shaftDoc, 1);
  assert.ok(ev.ok);
  const ctx: Ctx = { doc: shaftDoc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const defaults = bearingCmd.defaults!(ctx);
  assert.equal(defaults.row, '608');
  assert.equal(defaults.step, 1);
  assert.equal(defaults.against, 'end');
});
