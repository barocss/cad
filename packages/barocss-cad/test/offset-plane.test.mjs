import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  evaluateOffsetPlane,
  faceGeometry,
  outputOf,
} from '../dist/index.js';

test('evaluateOffsetPlane offsets along source normal and respects flip and signed distance', () => {
  const source = { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const pos = evaluateOffsetPlane({ source, offset: 25 });
  assert.deepEqual(pos.plane.origin, [0, 0, 35]);
  assert.deepEqual(pos.plane.normal, [0, 0, 1]);
  assert.equal(pos.offset, 25);

  const neg = evaluateOffsetPlane({ source, offset: -5 });
  assert.deepEqual(neg.plane.origin, [0, 0, 5]);
  assert.deepEqual(neg.plane.normal, [0, 0, 1]);

  const flipped = evaluateOffsetPlane({ source, offset: 15, flip: true });
  assert.deepEqual(flipped.plane.origin, [0, 0, -5]);
  assert.ok(Math.abs(flipped.plane.normal[0]) < 1e-12);
  assert.ok(Math.abs(flipped.plane.normal[1]) < 1e-12);
  assert.ok(Math.abs(flipped.plane.normal[2] + 1) < 1e-12);
});

test('evaluateCadPart evaluates offset-plane on planar solid face and chains a second offset-plane', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'boxSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
      { id: 'box', kind: 'extrude', sketch: 'boxSk', height: 12 },
      { id: 'p1', kind: 'offset-plane', source: { target: 'box', faces: ['box.top'] }, offset: 18 },
      { id: 'sk1', kind: 'sketch', profile: 'rectangle', planeRef: 'p1', min: [0, 0], max: [10, 10] },
      { id: 'plate1', kind: 'extrude', sketch: 'sk1', height: 4 },
      { id: 'p2', kind: 'offset-plane', source: { planeRef: 'p1' }, offset: 10, flip: true },
      { id: 'sk2', kind: 'sketch', profile: 'rectangle', planeRef: 'p2', min: [0, 0], max: [10, 10] },
      { id: 'plate2', kind: 'extrude', sketch: 'sk2', height: 4 },
    ],
  });

  const p1Base = faceGeometry(outputOf(snap, 'plate1').brep.faces.find(f => f.name === 'plate1.bottom'));
  assert.equal(p1Base.kind, 'plane');
  assert.ok(Math.abs(p1Base.o[2] - 30) < 1e-6, `expected plate1 bottom at Z=30, got ${p1Base.o[2]}`);

  const p2Base = faceGeometry(outputOf(snap, 'plate2').brep.faces.find(f => f.name === 'plate2.bottom'));
  assert.equal(p2Base.kind, 'plane');
  assert.ok(Math.abs(p2Base.o[2] - 20) < 1e-6, `expected plate2 bottom at Z=20, got ${p2Base.o[2]}`);
});
