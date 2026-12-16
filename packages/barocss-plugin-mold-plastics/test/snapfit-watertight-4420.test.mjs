import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoxBrep } from '@barocss/cad/api';
import { assertValidBrep } from '@barocss/cad/brep';
import { coTessellateBrepWatertight } from '@barocss/cad';
import { plasticSnapFit } from '../src/index.ts';

test('#4420 [P1]: plasticSnapFit annular with reliefSlotCount >= 2 produces watertight manifold mesh with tJunctionCount === 0', () => {
  const plate = createBoxBrep(80, 80, 4);
  const topPlane = { origin: [0, 0, 4], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] };

  for (const reliefSlotCount of [0, 2, 3, 4, 6]) {
    const { brep } = plasticSnapFit(plate, {
      style: 'annular',
      plane: topPlane,
      center: [40, 40],
      innerRadius: 10,
      wallThickness: 2,
      beamLength: 12,
      hookUndercut: 0.8,
      reliefSlotCount,
    });
    assertValidBrep(brep, { strict: true });
    const { verification } = coTessellateBrepWatertight(brep);
    assert.equal(verification.isWatertight, true, `reliefSlotCount=${reliefSlotCount} not watertight`);
    assert.equal(verification.isManifold, true, `reliefSlotCount=${reliefSlotCount} not manifold`);
    assert.equal(verification.tJunctionCount, 0, `reliefSlotCount=${reliefSlotCount} had ${verification.tJunctionCount} T-junctions`);
  }
});
