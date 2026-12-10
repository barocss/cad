import test from 'node:test';
import assert from 'node:assert/strict';

import { planExplodedAssembly } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';

function makeBox(x0, y0, x1, y1, h) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id: 'b', kind: 'extrude', sketch: 's', height: h },
    ],
  });
  return outputOf(snap, 'b').brep;
}

function makePocketHousing() {
  // 60 x 40 x 20 enclosure housing with top pocket [5,55] x [5,35] x [5,20]
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sBase', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'base', kind: 'extrude', sketch: 'sBase', height: 20 },
      {
        id: 'sCav',
        kind: 'sketch',
        profile: 'rectangle',
        plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        min: [5, 5],
        max: [55, 35],
      },
      { id: 'cav', kind: 'extrude', sketch: 'sCav', height: 20 },
      { id: 'housing', kind: 'difference', target: 'base', tool: 'cav' },
    ],
  });
  return outputOf(snap, 'housing').brep;
}

test('Exploded Assembly & Disassembly Sequence: enforces topLid -> innerPcb extraction order and non-overlapping exploded gaps', () => {
  const housing = makePocketHousing(); // z in [0, 20], pocket z in [5, 20]
  const pcb = makeBox(6, 6, 54, 34, 6); // placed at z = 6..12 strictly inside pocket!
  const lid = makeBox(0, 0, 60, 40, 5); // placed at z = 20..25 capping the pocket!

  const plan = planExplodedAssembly(
    [
      { id: 'baseHousing', brep: housing, transform: { translation: [0, 0, 0] } },
      { id: 'innerPcb', brep: pcb, transform: { translation: [0, 0, 6] } },
      { id: 'topLid', brep: lid, transform: { translation: [0, 0, 20] } },
    ],
    { baseComponentId: 'baseHousing', explodeGapMM: 25 },
  );

  assert.equal(plan.fullyDisassemblable, true);
  assert.equal(plan.interlockedIds.length, 0);
  assert.equal(plan.disassemblySteps.length, 2);

  // Step 1 MUST remove topLid first because innerPcb is blocked in all 6 directions until topLid is removed!
  assert.equal(plan.disassemblySteps[0].componentId, 'topLid');
  assert.equal(plan.disassemblySteps[0].directionLabel, '+Z');

  // Step 2 removes innerPcb along +Z, recording that topLid previously blocked it!
  assert.equal(plan.disassemblySteps[1].componentId, 'innerPcb');
  assert.equal(plan.disassemblySteps[1].directionLabel, '+Z');
  assert.ok(plan.disassemblySteps[1].unblockedBy.includes('topLid'));

  // Assembly order is exact reverse: baseHousing -> innerPcb -> topLid!
  assert.deepEqual(plan.assemblyOrder, ['baseHousing', 'innerPcb', 'topLid']);

  // Non-overlapping exploded Z positions:
  // baseHousing occupies z=[0,20]; innerPcb exploded rear >= 20+25=45 (z=[45,51]); topLid exploded rear >= 51+25=76!
  const pcbZ = 6 + plan.explodedOffsets.innerPcb[2];
  const lidZ = 20 + plan.explodedOffsets.topLid[2];
  assert.ok(pcbZ >= 44.9, `innerPcb exploded Z ${pcbZ} must clear baseHousing (20) + 25 gap`);
  assert.ok(lidZ >= pcbZ + 6 + 24.9, `topLid exploded Z ${lidZ} must clear innerPcb top (${pcbZ + 6}) + 25 gap`);
});

test('Exploded Assembly Interlock Detection: flags a trapped inner core surrounded on all 6 sides', () => {
  // Surround an inner 10x10x10 core on all 6 sides using 1 outer hollow enclosure (bottom housing + fixed top cap?
  // Even simpler: a closed hollow shell made by subtracting an inner box cavity from a larger box!)
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sOut', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'out', kind: 'extrude', sketch: 'sOut', height: 40 },
      {
        id: 'sIn',
        kind: 'sketch',
        profile: 'rectangle',
        plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        min: [8, 8],
        max: [32, 32],
      },
      { id: 'inn', kind: 'extrude', sketch: 'sIn', height: 24 },
      { id: 'shell', kind: 'difference', target: 'out', tool: 'inn' },
    ],
  });
  const closedShell = outputOf(snap, 'shell').brep;
  const trappedCore = makeBox(15, 15, 25, 25, 10); // sits at z=15..25 inside the [8,32]^3 sealed cavity!

  const plan = planExplodedAssembly(
    [
      { id: 'closedShell', brep: closedShell, transform: { translation: [0, 0, 0] } },
      { id: 'trappedCore', brep: trappedCore, transform: { translation: [0, 0, 15] } },
    ],
    { baseComponentId: 'closedShell' },
  );

  assert.equal(plan.fullyDisassemblable, false);
  assert.deepEqual(plan.interlockedIds, ['trappedCore']);
  assert.equal(plan.disassemblySteps.length, 0);
});
