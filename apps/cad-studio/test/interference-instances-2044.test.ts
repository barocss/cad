import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { emptyDoc, rectanglePart } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';

test('#2044 Interference command is available on instance-based assemblies (1 body + instances, or 2+ instances)', () => {
  const interference = commands.find(c => c.id === 'interference');
  assert.ok(interference);

  const singleDoc = rectanglePart(40, 20, 10);
  const evalSingle = evaluateDoc(singleDoc, 1, 8, false);
  assert.ok(evalSingle.ok);

  const baseCtx: Ctx = {
    doc: singleDoc,
    bodies: evalSingle.bodies,
    selection: { faces: [], edges: [], bodies: [] },
  };
  assert.equal(interference.available(baseCtx).ok, false, 'single body with 0 instances should remain unavailable');

  // 1 base body + 1 placed instance (e.g. arm-2r) -> available
  assert.equal(interference.available({ ...baseCtx, placedPartCount: 2 }).ok, true);

  // 0 base bodies + 2 placed instances (e.g. manual T-slot assembly) -> available
  assert.equal(interference.available({
    doc: emptyDoc(),
    bodies: [],
    placedPartCount: 2,
    selection: { faces: [], edges: [], bodies: [] },
  }).ok, true);

  // 0 base bodies + 1 placed instance -> unavailable
  assert.equal(interference.available({
    doc: emptyDoc(),
    bodies: [],
    placedPartCount: 1,
    selection: { faces: [], edges: [], bodies: [] },
  }).ok, false);
});
