import test from 'node:test';
import assert from 'node:assert/strict';
import { BASE, type FaceTable, type Mate } from '@barocss/cad-model/assembly';
import { emptyDoc, rectanglePart, type PartInstance, type StudioDoc } from '@barocss/cad-model/doc';
import { liveDraggedInstance } from '../src/assembly/liveInstanceDrag';
import { buildDistanceMateHandle, distanceMatePreviewTransforms } from '../src/assembly/distanceMateHandle';

function makeInstance(id: string, position: [number, number, number], rotation: [number, number, number] = [0, 0, 0]): PartInstance {
  return { id, name: id, doc: rectanglePart(20, 20, 10), position, rotation };
}

test('liveDraggedInstance computes live Position and Rotation during move, turn, and pose drags', () => {
  const inst = makeInstance('p1', [10, 20, 30], [0, 0, 0]);
  assert.equal(liveDraggedInstance(inst, null), inst);
  assert.equal(liveDraggedInstance(inst, { id: 'other', drag: { kind: 'move', delta: [5, 0, 0] } }), inst);

  const moved = liveDraggedInstance(inst, { id: 'p1', drag: { kind: 'move', delta: [12.5, -4, 0] } });
  assert.deepEqual(moved.position, [22.5, 16, 30]);
  assert.deepEqual(moved.rotation, [0, 0, 0]);

  const turned = liveDraggedInstance(inst, { id: 'p1', drag: { kind: 'turn', axis: 2, degrees: 45, centre: [10, 20, 30] } });
  assert.equal(turned.rotation[2], 45);

  const posed = liveDraggedInstance(inst, {
    id: 'p1',
    drag: {
      kind: 'pose',
      from: { position: [10, 20, 30], rotation: [0, 0, 0] },
      to: { position: [15.25, 25, 30], rotation: [0, 0, 90] },
    },
  });
  assert.deepEqual(posed.position, [15.25, 25, 30]);
  assert.deepEqual(posed.rotation, [0, 0, 90]);
});

test('buildDistanceMateHandle builds an arrow along the fixed face normal and solves live preview transforms', () => {
  const inst = makeInstance('p1', [0, 0, 18]);
  const mate: Mate = {
    id: 'm1',
    kind: 'distance',
    a: { part: BASE, face: 'top' },
    b: { part: 'p1', face: 'bottom' },
    distance: 10,
  };
  const doc: StudioDoc = { ...emptyDoc(), instances: [inst], mates: [mate] };
  const tables: Record<string, FaceTable> = {
    [BASE]: { top: { kind: 'plane', point: [10, 10, 8], normal: [0, 0, 1] } },
    p1: { bottom: { kind: 'plane', point: [10, 10, 0], normal: [0, 0, -1] } },
  };
  const tableFor = (part: string) => tables[part];

  const events: Array<{ id: string; value: number; done: boolean }> = [];
  const handle = buildDistanceMateHandle({
    doc,
    mateId: 'm1',
    tableFor,
    onDrag: (id, value, done) => events.push({ id, value, done }),
  });
  assert.ok(handle);
  assert.equal(handle.id, 'mate-distance:m1');
  assert.equal(handle.label, 'Distance');
  assert.equal(handle.unit, 'mm');
  assert.equal(handle.value, 10);
  assert.deepEqual(handle.dir, [0, 0, 1]);
  assert.deepEqual(handle.at, [10, 10, 18]);
  assert.equal(handle.toValue(10, 6.4), 16.4);
  assert.equal(handle.format(16.4), '16.4 mm');

  handle.onDrag(22, false);
  handle.onDrag(22, true);
  assert.deepEqual(events, [
    { id: 'm1', value: 22, done: false },
    { id: 'm1', value: 22, done: true },
  ]);

  // Live preview transforms move p1 by +12 mm along Z (from distance 10 to distance 22).
  const transforms = distanceMatePreviewTransforms(doc, 'm1', 22, tableFor);
  assert.ok(transforms);
  const m = transforms.get('p1');
  assert.ok(m);
  assert.ok(Math.abs(m[12]) < 1e-6);
  assert.ok(Math.abs(m[13]) < 1e-6);
  assert.ok(Math.abs(m[14] - 12) < 1e-6, `expected +12 mm Z delta, got ${m[14]}`);

  // Non-distance mate or unselected returns null.
  assert.equal(buildDistanceMateHandle({ doc, mateId: null, tableFor, onDrag: () => {} }), null);
  assert.equal(buildDistanceMateHandle({
    doc: { ...doc, mates: [{ ...mate, kind: 'coincident' }] },
    mateId: 'm1',
    tableFor,
    onDrag: () => {},
  }), null);
});
