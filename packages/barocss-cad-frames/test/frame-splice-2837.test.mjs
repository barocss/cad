import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';
registerCadFramesOperations();

function beamFeatures() {
  return [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-100, -25], max: [100, 25] },
    { id: 'beam', kind: 'extrude', sketch: 'sk', height: 50 },
  ];
}

test('frame-splice creates exact strict watertight 8-bolt chamfered separate splice plate (#2837)', () => {
  const evaluated = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...beamFeatures(),
      {
        id: 'sp',
        kind: 'frame-splice',
        target: 'beam',
        face: 'beam.top',
        center: [0, 0],
        length: 120,
        width: 44,
        thickness: 6,
        chamfer: 4,
        boltDiameter: 8.4,
        boltsPerSide: 2,
        boltRows: 2,
        seamSpan: 32,
        boltPitch: 24,
        rowGauge: 24,
        join: false,
      },
    ],
  });

  const sp = outputOf(evaluated, 'sp');
  assert.ok(sp, 'expected splice output');
  const check = checkBrep(sp.brep, { strict: true });
  assert.equal(check.valid, true, check.issues.join('; '));

  // Analytical volume = (L * W - 2 * c^2 - 8 * pi * r^2) * t
  const r = 8.4 / 2;
  const expectedVol = (120 * 44 - 2 * 4 * 4 - 8 * Math.PI * r * r) * 6;
  const actualVol = brepMassProperties(sp.brep, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-4, `volume ${actualVol} vs expected ${expectedVol}`);
});

test('frame-splice joins 2-bolt single-row plate onto beam as single strict manifold solid (#2837)', () => {
  const evaluated = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...beamFeatures(),
      {
        id: 'sp',
        kind: 'frame-splice',
        target: 'beam',
        face: 'beam.top',
        center: [0, 0],
        length: 80,
        width: 30,
        thickness: 5,
        chamfer: 0,
        boltDiameter: 8,
        boltsPerSide: 1,
        boltRows: 1,
        seamSpan: 40,
        join: true,
      },
    ],
  });

  assert.equal(evaluated.outputs.length, 1);
  const check = checkBrep(evaluated.outputs[0].brep, { strict: true });
  assert.equal(check.valid, true, check.issues.join('; '));
  assert.equal(evaluated.outputs[0].brep.bodies.length, 1);
});

test('frame-splice refuses overlapping holes or chamfer interference (#2837)', () => {
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...beamFeatures(),
      {
        id: 'sp',
        kind: 'frame-splice',
        target: 'beam',
        face: 'beam.top',
        center: [0, 0],
        length: 60,
        width: 30,
        thickness: 5,
        chamfer: 4,
        boltDiameter: 10,
        boltsPerSide: 3,
        boltRows: 1,
        seamSpan: 24,
        boltPitch: 20,
      },
    ],
  }), /exceeds plate length/);
});
