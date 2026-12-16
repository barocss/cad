import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, coTessellateBrepWatertight } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';

registerCadFramesOperations();

test('#4584: coTessellateBrepWatertight produces manifold watertight mesh on mitred angle frame members (0 non-manifold chords, chi=2)', () => {
  const doc = {
    format: 'barocss-cad-part' as const,
    version: 1 as const,
    units: 'mm' as const,
    parameters: {},
    features: [
      {
        id: 'fr_angle',
        kind: 'frame' as const,
        points: [
          [0, 0, 0],
          [200, 0, 0],
          [200, 150, 0],
          [0, 150, 0],
        ] as [number, number, number][],
        segments: [
          [0, 1],
          [1, 2],
          [2, 3],
        ] as [number, number][],
        section: {
          kind: 'angle' as const,
          legX: 40,
          legY: 40,
          thickness: 4,
          rootRadius: 2,
          toeRadius: 1,
        },
        roll: 90,
        corners: { default: 'mitre' as const },
      },
    ],
  };

  const outputs = Object.values(evaluateCadPart(doc).outputs);
  assert.equal(outputs.length, 3);
  for (let i = 0; i < outputs.length; i++) {
    const brep = outputs[i].brep;
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `member ${i} strict valid`);
    const v = coTessellateBrepWatertight(brep).verification;
    assert.equal(v.isWatertight, true, `member ${i} must be watertight (nm=${v.nonManifoldEdgeCount}, open=${v.openBoundaryEdgeCount}, chi=${v.eulerCharacteristic})`);
    assert.equal(v.isManifold, true, `member ${i} must be manifold`);
    assert.equal(v.nonManifoldEdgeCount, 0, `member ${i} nonManifoldEdgeCount`);
    assert.equal(v.openBoundaryEdgeCount, 0, `member ${i} openBoundaryEdgeCount`);
    assert.equal(v.eulerCharacteristic, 2, `member ${i} eulerCharacteristic`);
  }
});
