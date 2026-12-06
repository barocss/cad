import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCompositeLaminateClt,
  analyzeKinematicDrapingShear,
  solveAcTrunnionIk,
  generateFiveAxisSwarfToolpath,
  synthesize321FixturePlan,
  generateCmmDmisAndFai,
  evaluateManikinServiceability,
} from '../dist/index.js';

test('#1581 Composite CLT evaluates quasi-isotropic laminate stiffness and detects draping shear wrinkles', () => {
  const plies = [0, 45, -45, 90, 90, -45, 45, 0].map((angleDeg, i) => ({
    plyId: `ply_${i}`,
    angleDeg,
    thicknessMM: 0.25,
  }));
  const clt = evaluateCompositeLaminateClt(plies);
  assert.equal(clt.plyCount, 8);
  assert.equal(clt.totalThicknessMM, 2);
  assert.equal(clt.symmetric, true);
  assert.ok(Math.abs(clt.effectiveExMPa - clt.effectiveEyMPa) < 1, 'quasi-isotropic [0/45/-45/90]s must have Ex == Ey');

  const okDrape = analyzeKinematicDrapingShear([0.0001, 0.0002], 500, 35);
  assert.equal(okDrape.drapingFeasible, true);
  const badDrape = analyzeKinematicDrapingShear([0.002], 500, 35);
  assert.equal(badDrape.drapingFeasible, false);
  assert.equal(badDrape.wrinkledCellCount, 1);
});

test('#1582 Simultaneous 5-Axis Swarf CAM solves A/C trunnion IK, verifies head clearance & emits G43.4 G-code', () => {
  const ik = solveAcTrunnionIk([0, 0, 1]);
  assert.equal(ik.aDeg, 0);

  const swarf = generateFiveAxisSwarfToolpath(
    [[0, 0, 10], [20, 0, 10], [40, 0, 10]],
    [[0, 5, 30], [20, 8, 30], [40, 5, 30]],
    { toolLengthMM: 60, minHeadClearanceZMM: 10 },
  );
  assert.equal(swarf.waypoints.length, 3);
  assert.equal(swarf.collisionFree, true);
  assert.ok(swarf.gcodeLines.includes('G43.4 H1'));
  assert.ok(swarf.gcodeLines.some(l => l.includes('A') && l.includes('C')));
});

test('#1590 Automated Workholding synthesizes 3-2-1 kinematic locators and verifies clamping deflection', () => {
  const plan = synthesize321FixturePlan(
    { minMM: [0, 0, 0], maxMM: [100, 60, 20] },
    { cuttingForceN: 300, maxAllowedDeflectionMM: 0.02 },
  );
  assert.equal(plan.deterministic321, true);
  assert.equal(plan.locators.length, 6);
  assert.equal(plan.clamps.length, 2);
  assert.equal(plan.withinTolerance, true);
});

test('#1591 CMM DMIS generator emits valid ISO 22093 probe paths and AS9102 FAI conformity report', () => {
  const res = generateCmmDmisAndFai(
    [
      {
        id: 'BORE_A',
        kind: 'bore',
        nominalMM: 20.0,
        upperTolMM: 0.05,
        lowerTolMM: -0.05,
        targetPoints: [
          { pointMM: [10, 0, 5], normal: [-1, 0, 0] },
          { pointMM: [-10, 0, 5], normal: [1, 0, 0] },
          { pointMM: [0, 10, 5], normal: [0, -1, 0] },
          { pointMM: [0, -10, 5], normal: [0, 1, 0] },
        ],
      },
    ],
    { BORE_A: 20.02 },
  );
  assert.match(res.dmisProgram, /DMISMN/);
  assert.match(res.dmisProgram, /PTMEAS\/CART/);
  assert.equal(res.allPassed, true);
  assert.equal(res.faiLines[0].deviationMM, 0.02);
});

test('#1592 Ergonomics Manikin evaluates 5th-female and 95th-male reach, FOV cone & hand access clearance', () => {
  const ok = evaluateManikinServiceability('5th-female', [0, 0, 0], [0, 1, 0], {
    id: 'FILTER_CAP',
    positionMM: [0, 450, 1300],
    accessApertureMM: 120,
  });
  assert.equal(ok.serviceable, true);

  const tight = evaluateManikinServiceability('95th-male', [0, 0, 0], [0, 1, 0], {
    id: 'TIGHT_SLOT',
    positionMM: [0, 450, 1500],
    accessApertureMM: 95, // 95th-male hand breadth 98 + 15 = 113 mm required
  });
  assert.equal(tight.handAccessClearanceOk, false);
  assert.equal(tight.serviceable, false);
});
