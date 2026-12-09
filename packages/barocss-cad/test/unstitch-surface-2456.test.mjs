import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  unstitchSurfaceSheet,
} from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

const BOX_FEATURES = [
  { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
  { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
];

test('unstitch-surface explodes a 6-face solid box into 6 independent valid open sheet bodies', () => {
  const outputs = evalPart([
    ...BOX_FEATURES,
    { id: 'sheets', kind: 'unstitch-surface', target: 'box' },
  ]);
  assert.equal(outputs.length, 6);
  for (const out of outputs) {
    assert.equal(out.brep.bodies.length, 1);
    assert.equal(out.brep.bodies[0].kind, 'sheet');
    assert.equal(out.brep.faces.length, 1);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  }
  assert.equal(outputs[0].unstitchSurface?.sourceFaceCount, 6);
  assert.equal(outputs[0].unstitchSurface?.detachedFaceCount, 6);
  assert.equal(outputs[0].unstitchSurface?.sheetCount, 6);
});

test('unstitch-surface with a single named face detaches that face and keeps remaining 5 faces as one open sheet', () => {
  const [boxOut] = evalPart(BOX_FEATURES);
  const topName = boxOut.brep.faces[0].name ?? boxOut.brep.faces[0].id;

  const outputs = evalPart([
    ...BOX_FEATURES,
    { id: 'open', kind: 'unstitch-surface', target: 'box', faces: [topName] },
  ]);
  assert.equal(outputs.length, 2);
  const faceCounts = outputs.map(o => o.brep.faces.length).sort((a, b) => a - b);
  assert.deepEqual(faceCounts, [1, 5]);
  for (const out of outputs) {
    assert.equal(out.brep.bodies[0].kind, 'sheet');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  }
});

test('unstitch-surface explodes a 4-wall extruded open sheet into 4 single-face sheets', () => {
  const outputs = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'tube', kind: 'surface-extrude', sketch: 'sk', distance: 25 },
    { id: 'panels', kind: 'unstitch-surface', target: 'tube' },
  ]);
  assert.equal(outputs.length, 4);
  for (const out of outputs) {
    assert.equal(out.brep.bodies[0].kind, 'sheet');
    assert.equal(out.brep.faces.length, 1);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  }
});

test('unstitchSurfaceSheet refuses single-face sheets and unknown face names cleanly', () => {
  const [boxOut] = evalPart(BOX_FEATURES);
  const exploded = unstitchSurfaceSheet({ brep: boxOut.brep });
  assert.equal(exploded.breps.length, 6);
  assert.throws(() => unstitchSurfaceSheet({ brep: exploded.breps[0] }), /at least 2 faces/i);
  assert.throws(() => unstitchSurfaceSheet({ brep: boxOut.brep, faces: ['nonexistent_face'] }), /not found/i);
});
