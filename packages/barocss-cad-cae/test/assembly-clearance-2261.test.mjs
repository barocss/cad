import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeAssemblyClearanceMatrix, sweepMotionClearance } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';

function makeBox(w, d, h) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'b', kind: 'extrude', sketch: 's', height: h },
    ],
  });
  return outputOf(snap, 'b').brep;
}

test('Assembly Clearance Matrix: distinguishes clash (overlap & 100% nesting), flush mating touch, clearance-violation, clear, and ignorePairs', () => {
  const block20 = makeBox(20, 20, 20);
  const cube6 = makeBox(6, 6, 6);

  const report = analyzeAssemblyClearanceMatrix(
    [
      { id: 'base', brep: block20, transform: { translation: [0, 0, 0] } },
      { id: 'matedFlush', brep: block20, transform: { translation: [20, 0, 0] } }, // exact flush touch at x=20
      { id: 'tooClose', brep: block20, transform: { translation: [-20.3, 0, 0] } }, // 0.3 mm gap < 1.0 minClearance
      { id: 'overlapping', brep: block20, transform: { translation: [0, 18, 0] } }, // 2 mm overlap along Y
      { id: 'nestedInside', brep: cube6, transform: { translation: [7, 7, 7] } }, // 100% contained inside base!
      { id: 'farAway', brep: block20, transform: { translation: [0, 0, 25] } }, // 5.0 mm clear gap along Z
    ],
    { minClearanceMM: 1.0, touchToleranceMM: 1e-2 },
  );

  const pair = (a, b) =>
    report.pairs.find((p) => (p.idA === a && p.idB === b) || (p.idA === b && p.idB === a));

  // 1. Flush mating contact => 'touch', NOT 'clash'!
  const flush = pair('base', 'matedFlush');
  assert.equal(flush.status, 'touch');
  assert.equal(flush.volumetricOverlap, false);
  assert.ok(flush.distanceMM < 1e-4);

  // 2. 0.3 mm tight gap => 'clearance-violation' with exact 0.3 mm distance
  const close = pair('base', 'tooClose');
  assert.equal(close.status, 'clearance-violation');
  assert.ok(Math.abs(close.distanceMM - 0.3) < 1e-3, `expected 0.3 mm gap, got ${close.distanceMM}`);

  // 3. 2 mm overlap => 'clash'
  const ov = pair('base', 'overlapping');
  assert.equal(ov.status, 'clash');
  assert.equal(ov.volumetricOverlap, true);

  // 4. 100% nested inner cube (zero surface contact!) => STILL 'clash'!
  const nested = pair('base', 'nestedInside');
  assert.equal(nested.status, 'clash');
  assert.equal(nested.volumetricOverlap, true);

  // 5. 5.0 mm clear gap => 'clear'
  const far = pair('base', 'farAway');
  assert.equal(far.status, 'clear');
  assert.ok(Math.abs(far.distanceMM - 5.0) < 1e-3);

  // 6. Symmetric distance matrix & ignorePairs support
  assert.equal(report.distanceMatrixMM[0][5], report.distanceMatrixMM[5][0]);
  const ignoredReport = analyzeAssemblyClearanceMatrix(
    [
      { id: 'base', brep: block20, transform: { translation: [0, 0, 0] } },
      { id: 'overlapping', brep: block20, transform: { translation: [0, 18, 0] } },
    ],
    { ignorePairs: [['base', 'overlapping']] },
  );
  assert.equal(ignoredReport.collisionFree, true);
  assert.equal(ignoredReport.pairs.length, 0);
});

test('Dynamic Motion Clearance Sweep: detects minimum dynamic clearance on safe pass and exact first collision timestamp on colliding pass', () => {
  const pillar = makeBox(10, 10, 20); // occupies x in [45, 55], y in [0, 10], z in [0, 20]
  const carriage = makeBox(10, 10, 10); // slides along X from x=0 to x=100

  const baseComponents = [
    { id: 'pillar', brep: pillar, transform: { translation: [45, 0, 0] } },
    { id: 'carriage', brep: carriage, transform: { translation: [0, 15, 5] } },
  ];

  // 1. Safe trajectory at y = 15 => closest approach at t = 0.5 (x = 45..55 vs pillar x = 45..55, y gap = 15 - 10 = 5.0 mm!)
  const safeFrames = Array.from({ length: 11 }, (_, i) => {
    const t = i / 10;
    return {
      time: t,
      transforms: { carriage: { translation: [t * 90, 15, 5] } },
    };
  });
  const safeSweep = sweepMotionClearance(baseComponents, safeFrames, { minClearanceMM: 2.0 });
  assert.equal(safeSweep.collisionFree, true);
  assert.equal(safeSweep.clearancePassed, true);
  assert.equal(safeSweep.firstClashTime, null);
  assert.ok(Math.abs(safeSweep.minDynamicClearanceMM - 5.0) < 1e-3, `expected 5.0 mm min clearance, got ${safeSweep.minDynamicClearanceMM}`);
  // At t=0.4 carriage x=[36,46] first enters pillar x=[45,55], reaching the 5.0 mm Y-clearance plateau!
  assert.equal(safeSweep.minClearanceTime, 0.4);

  // 2. Colliding trajectory at y = 5 => carriage hits pillar at t = 0.4 (x = 36..46 overlaps pillar x = 45..55 by 1 mm!)
  const crashFrames = Array.from({ length: 11 }, (_, i) => {
    const t = i / 10;
    return {
      time: t,
      transforms: { carriage: { translation: [t * 90, 5, 5] } },
    };
  });
  const crashSweep = sweepMotionClearance(baseComponents, crashFrames, { minClearanceMM: 2.0 });
  assert.equal(crashSweep.collisionFree, false);
  assert.equal(crashSweep.firstClashTime, 0.4);
  assert.deepEqual(crashSweep.firstClashPair, ['pillar', 'carriage']);
});
