import test from 'node:test';
import assert from 'node:assert/strict';
import { thickenCommand } from '../src/app/thickenCommand';
import type { Ctx } from '../src/app/commands';
import type { BodyResult } from '../src/engine/evaluate';
import { emptyDoc } from '../src/doc';

function sheetBody(normal: [number, number, number] = [0, 0, 1]): BodyResult {
  return {
    key: 'sheet-0',
    ref: { node: 0, side: 'sheet' },
    topology: { kind: 'sheet' },
    mesh: {
      bounds: { min: [0, 0, 5], max: [40, 20, 5] },
      faces: [
        {
          index: 0,
          id: 'f0',
          name: 'sheet.face0',
          kind: 'plane',
          centroid: [20, 10, 5],
          normal,
          area: 800,
        },
      ],
      edges: [],
    },
  } as unknown as BodyResult;
}

test('thickenCommand exposes a 3D thickness handle on selected sheet/surface bodies', () => {
  const body = sheetBody([0, 0, 1]);
  const ctx: Ctx = {
    doc: emptyDoc(),
    bodies: [body],
    selection: { bodies: [0], faces: [], edges: [] },
    direct: [],
  };
  assert.equal(thickenCommand.available(ctx).ok, true);

  const normalHandles = thickenCommand.handles!(ctx, { t: 4, side: 'normal' });
  assert.equal(normalHandles.length, 1);
  assert.equal(normalHandles[0].key, 't');
  assert.deepEqual(normalHandles[0].dir, [0, 0, 1]);
  assert.deepEqual(normalHandles[0].at, [20, 10, 9]);
  assert.equal(normalHandles[0].scale, undefined);

  const reverseHandles = thickenCommand.handles!(ctx, { t: 4, side: 'reverse' });
  assert.equal(reverseHandles.length, 1);
  assert.deepEqual(reverseHandles[0].dir, [0, 0, -1]);
  assert.deepEqual(reverseHandles[0].at, [20, 10, 1]);

  const bothHandles = thickenCommand.handles!(ctx, { t: 6, side: 'both' });
  assert.equal(bothHandles.length, 1);
  assert.deepEqual(bothHandles[0].dir, [0, 0, 1]);
  assert.deepEqual(bothHandles[0].at, [20, 10, 8]);
  assert.equal(bothHandles[0].scale, 2);
});
