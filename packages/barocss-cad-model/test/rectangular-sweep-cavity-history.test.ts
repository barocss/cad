import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, massPropertiesOf } from '@barocss/cad';
import { rectangularSweepCavityWidthField } from '../src/app/rectangularSweepCavityEdit';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type ModelNode, type SketchNode } from '../src/engine/doc';
import { partSnapshot } from '../src/engine/part';

type Rectangle = Extract<SketchNode, { profile: 'rectangle' }>;
const quarter = Math.SQRT1_2;
const path: Extract<ModelNode, { kind: 'sweep-curve' }>['path'] = {
  degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6],
  controlPoints: [[-18,-10,0], [0,-10,0], [18,-10,0], [28,-10,0], [28,0,0], [28,10,0], [18,10,0],
    [0,10,0], [-18,10,0], [-28,10,0], [-28,0,0], [-28,-10,0], [-18,-10,0]],
  weights: [1, 1, 1, quarter, 1, quarter, 1, 1, 1, quarter, 1, quarter, 1],
};

function fixture(reverse = false) {
  const points: [number, number][] = [[3, 6.5], [3, 7.5], [5, 7.5], [5, 6.5]];
  const sketch: Rectangle = {
    kind: 'sketch', profile: 'rectangle', min: [2, 6], max: [6, 8],
    holes: [(reverse ? points.reverse() : points).map(start => ({ kind: 'line', start }))],
    sideTags: { outer: ['south', 'east', 'north', 'west'], holes: [['one', 'two', 'three', 'four']] },
  };
  return withNode(withNode(emptyDoc(), sketch), { kind: 'sweep-curve', sketch: 0, name: 'Racetrack', mode: 'exact', path });
}

test('History edits the existing cavity symmetrically with authored side order and the same native exterior', async () => {
  for (const reverse of [false, true]) {
    const doc = fixture(reverse), field = rectangularSweepCavityWidthField(doc.nodes, 1);
    assert.ok(field?.kind === 'number');
    assert.equal(field.get(doc.nodes), 2);
    const original = doc.nodes[0] as Rectangle;
    const nodes = field.set(doc.nodes, 3), updated = nodes[0] as Rectangle;
    assert.equal(field.get(nodes), 3);
    assert.equal(nodes[1], doc.nodes[1]);
    assert.equal(updated.sideTags, original.sideTags);
    assert.deepEqual(updated.holes?.[0].map(seg => seg.start), original.holes?.[0].map(({ start: [x, y] }) =>
      [x === 3 ? 2.5 : 5.5, y]));
    assert.deepEqual(updated, { ...original, holes: updated.holes });

    const edited = { ...doc, nodes }, [before] = partSnapshot(doc).outputs, [after] = partSnapshot(edited).outputs;
    const exterior = (brep: typeof before.brep) => ({
      shell: brep.shells[0],
      faces: brep.faces.filter(face => brep.shells[0].faces.includes(face.id)),
      edges: brep.edges.filter(edge => !edge.id.includes('_hole0')),
    });
    assert.deepEqual(exterior(after.brep), exterior(before.brep));
    assert.equal(checkBrep(after.brep, { strict: true }).topology[0].shells, 2);
    const volume = 5 * (72 + 20 * Math.PI);
    for (const mass of [massPropertiesOf(after), brepMassProperties(after.brep, 1)])
      assert.ok(Math.abs(mass.volume - volume) <= 1e-7);
    const reopened = await readStudioFile(encodeStudioFile(edited));
    assert.ok('doc' in reopened);
    assert.deepEqual(reopened.doc, edited);
    assert.deepEqual(partSnapshot(reopened.doc).outputs[0].brep, after.brep);
  }
});

test('a refused candidate retains its field and can be corrected against the same accepted source', () => {
  const doc = fixture(), field = rectangularSweepCavityWidthField(doc.nodes, 1);
  assert.ok(field?.kind === 'number');
  for (const invalid of [0, -1, NaN, Infinity]) assert.deepEqual(field.set(doc.nodes, invalid), doc.nodes);
  const contact = field.set(doc.nodes, 4);
  assert.equal(field.get(contact), 4);
  assert.throws(() => partSnapshot({ ...doc, nodes: contact }), /positive wall clearance/);
  assert.equal(field.get(doc.nodes), 2);
  const repaired = field.set(contact, 3.5);
  assert.equal(field.get(repaired), 3.5);
  assert.equal(checkBrep(partSnapshot({ ...doc, nodes: repaired }).outputs[0].brep, { strict: true }).valid, true);
});

test('only the current exact racetrack with one literal centered rectangular cavity exposes the History field', () => {
  const doc = fixture(), sketch = doc.nodes[0] as Rectangle;
  const sweep = doc.nodes[1] as Extract<ModelNode, { kind: 'sweep-curve' }>;
  const field = rectangularSweepCavityWidthField(doc.nodes, 1);
  assert.ok(field?.kind === 'number');
  const hole = sketch.holes![0];
  for (const nodes of [
    [sketch, { ...sweep, mode: 'exact-straight' }],
    [sketch, { ...sweep, path: { ...path, weights: path.weights.map(() => 1) } }],
    [{ ...sketch, holes: [] }, sweep],
    [{ ...sketch, holes: [hole, hole] }, sweep],
    [{ ...sketch, holes: [[...hole.slice(0, 3), { kind: 'line', start: [5.25, 6.5] }]] }, sweep],
    [{ ...sketch, holes: [hole.map(segment => ({ ...segment, start: [{ parameter: 'X' }, segment.start[1]] }))] }, sweep],
    [...doc.nodes, { id: 'other', kind: 'extrude', sketch: 0, height: 5 }],
  ] as ModelNode[][]) assert.equal(rectangularSweepCavityWidthField(nodes, 1), undefined);
  const replaced = [sketch, { ...sweep, name: 'Other copy' }];
  assert.ok(Number.isNaN(field.get(replaced)));
  assert.deepEqual(field.set(replaced, 3), replaced);
});
