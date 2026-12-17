import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  oneClickDeleteAndPatch,
} from '../dist/index.js';

test('#4350: oneClickDeleteAndPatch removes entire through counterbore hole from any single seed face (lower bore, upper bore, or step shoulder)', () => {
  const b0 = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'extrude1', kind: 'extrude', sketch: 'sk', height: 20 },
      {
        id: 'cb1',
        kind: 'hole',
        target: 'extrude1',
        face: 'extrude1.top',
        center: [25, 20],
        radius: 3,
        counterbore: { diameter: 10, depth: 5 },
      },
    ],
  }).outputs.at(-1).brep;

  for (const seedFace of ['cb1.side0#2', 'cb1.counterbore.side0#2', 'cb1.counterbore.top']) {
    const res = oneClickDeleteAndPatch(b0, [seedFace]);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true, `seed ${seedFace} must produce strict-valid solid`);
    assert.equal(res.brep.faces.length, 6, `seed ${seedFace} must restore 6-face box, got ${res.brep.faces.length}`);
    assert.equal(res.resolvedFaceIds.length, 5, `seed ${seedFace} must expand to all 5 counterbore faces`);
    const vol = brepMassProperties(res.brep, 1).volume;
    assert.ok(Math.abs(vol - 40000) < 1e-2, `seed ${seedFace} expected volume 40000, got ${vol}`);
  }
});

test('#4350: oneClickDeleteAndPatch removes blind counterbore cleanly while preserving unrelated rectangular pocket when deleting a sub-hole inside the pocket floor', () => {
  // 1. Blind counterbore (6 faces: 2 upper walls, 1 annular shoulder, 2 lower walls, 1 circular bottom)
  const blindCb = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'extrude1', kind: 'extrude', sketch: 'sk', height: 20 },
      {
        id: 'cb_blind',
        kind: 'hole',
        target: 'extrude1',
        face: 'extrude1.top',
        center: [25, 20],
        radius: 3,
        depth: 14,
        counterbore: { diameter: 10, depth: 5 },
      },
    ],
  }).outputs.at(-1).brep;

  for (const seedFace of ['cb_blind.side0#2', 'cb_blind.counterbore.side0#2']) {
    const res = oneClickDeleteAndPatch(blindCb, [seedFace]);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
    assert.equal(res.brep.faces.length, 6);
    assert.ok(Math.abs(brepMassProperties(res.brep, 1).volume - 40000) < 1e-2);
  }

  // 2. Rectangular pocket [15,35]x[10,30] depth 5 (vol removed = 20*20*5 = 2000) with a small blind hole r=2 depth 6 in its floor
  const baseBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  }).outputs[0].brep;
  const pocketTool = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'psk', kind: 'sketch', profile: 'rectangle', min: [15, 10], max: [35, 30] },
      { id: 'ptool', kind: 'extrude', sketch: 'psk', height: 6, from: 15 },
    ],
  }).outputs[0].brep;
  const withPocket = booleanAnalytic(baseBox, pocketTool, 'difference', { id: 'pock' });
  const subHoleTool = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'hsk', kind: 'sketch', profile: 'circle', center: [25, 20], radius: 2 },
      { id: 'htool', kind: 'extrude', sketch: 'hsk', height: 7, from: 9 },
    ],
  }).outputs[0].brep;
  const pocketWithSubHole = booleanAnalytic(withPocket, subHoleTool, 'difference', { id: 'subh' });
  const cylSeed = pocketWithSubHole.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(cylSeed, 'expected sub-hole cylindrical face');

  // Deleting the small sub-hole must heal ONLY the sub-hole, keeping the 20x20x5 rectangular pocket intact (vol = 38000)
  const onlyHoleRemoved = oneClickDeleteAndPatch(pocketWithSubHole, [cylSeed.id]);
  assert.equal(checkBrep(onlyHoleRemoved.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(onlyHoleRemoved.brep, 1).volume - 38000) < 1e-1);
});
