import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCompositeLaminateClt,
  evaluateCompositeLaminateAbd,
  buildCompositePlyDropOffSchedule,
  analyzeKinematicDrapingShear,
  simulatePinJointedDraping,
  exportPlyFlatPatternsDxf,
  exportLaserProjectionContours,
  renderCompositeDrapingHeatmapSvg,
  solveAcTrunnionIk,
  generateFiveAxisSwarfToolpath,
  synthesize321FixturePlan,
  generateCmmDmisAndFai,
  evaluateManikinServiceability,
} from '../src/index.ts';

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

test('#1581 Pin-Jointed Net Draping (<500ms), Dart Wrinkle Relief, <1% Flat-Pattern Area Conservation, DXF & Laser Projection', () => {
  const plies = [0, 45, -45, 90, 0, 45, -45, 90, 90, -45, 45, 0, 90, -45, 45, 0].map((angleDeg, i) => ({
    plyId: `CFRP_P${i + 1}`,
    angleDeg,
    thicknessMM: 0.25,
    zoneId: i < 4 || i >= 12 ? 'ZONE-CROWN' : 'ZONE-ROOT',
  }));
  const abd = evaluateCompositeLaminateAbd(plies);
  assert.equal(abd.symmetric, true);
  assert.equal(abd.balanced, true);
  assert.equal(abd.BMaxAbs, 0, 'symmetric laminate must have zero [B] coupling matrix');
  assert.ok(abd.D[0] > 0 && abd.arealDensityGPerM2 > 6000);

  const zones = buildCompositePlyDropOffSchedule([
    { zoneId: 'ZONE-ROOT', label: 'Root Mounting Flange (16-ply)', anglesDeg: [0, 45, -45, 90, 0, 45, -45, 90, 90, -45, 45, 0, 90, -45, 45, 0], plyThicknessMM: 0.25, rampLengthMM: 45 },
    { zoneId: 'ZONE-MID', label: 'Mid Aero Fairing (10-ply)', anglesDeg: [0, 45, -45, 90, 0, 0, 90, -45, 45, 0], plyThicknessMM: 0.25, rampLengthMM: 35 },
    { zoneId: 'ZONE-CROWN', label: 'Nose Crown Shell (6-ply)', anglesDeg: [0, 45, -45, -45, 45, 0], plyThicknessMM: 0.25, rampLengthMM: 25 },
  ]);
  assert.equal(zones.every(z => z.dropOffValid), true);

  // Steep doubly-curved fairing without dart relief triggers >35 deg locking-angle wrinkles
  const rawSteep = simulatePinJointedDraping({
    halfLengthMM: 160,
    halfWidthMM: 120,
    domeHeightMM: 115,
    gridHalfSteps: 8,
    rosetteAngleDeg: 0,
    lockAngleDeg: 35,
    dartReliefEnabled: false,
  });
  assert.ok(rawSteep.elapsedMs < 500, `draping elapsed ${rawSteep.elapsedMs}ms >= 500ms`);
  assert.ok(rawSteep.areaConservationErrorPct < 1.0, `area error ${rawSteep.areaConservationErrorPct}% >= 1%`);
  assert.ok(rawSteep.maxShearAngleDeg > 35 && rawSteep.wrinkledCellCount > 0, 'steep dome without darts must flag wrinkles');
  assert.ok(rawSteep.dartProposals.length >= 2, 'must propose automatic dart relief cuts');

  // With automatic Dart/Splice relief cuts enabled -> wrinkles eliminated (0 wrinkled cells)
  const relieved = simulatePinJointedDraping({
    halfLengthMM: 160,
    halfWidthMM: 120,
    domeHeightMM: 115,
    gridHalfSteps: 8,
    rosetteAngleDeg: 0,
    lockAngleDeg: 35,
    dartReliefEnabled: true,
  });
  assert.ok(relieved.elapsedMs < 500);
  assert.equal(relieved.drapingFeasible, true);
  assert.equal(relieved.wrinkledCellCount, 0);
  assert.ok(relieved.areaConservationErrorPct < 1.0, `relieved area err ${relieved.areaConservationErrorPct}% >= 1%`);

  // CNC DXF & Overhead Laser Projection export + Heatmap SVG
  const dxf = exportPlyFlatPatternsDxf([
    { plyId: 'CFRP_P1', angleDeg: 0, boundary2D: relieved.flatBoundary2D },
    { plyId: 'CFRP_P2', angleDeg: 45, boundary2D: relieved.flatBoundary2D },
  ]);
  assert.equal(dxf.plyCount, 2);
  assert.ok(dxf.dxfText.includes('LWPOLYLINE') && dxf.totalCutPerimeterMM > 1000);

  const laser = exportLaserProjectionContours(plies, { originMM: [0, 0, 115], warpAxis: [1, 0, 0], normalAxis: [0, 0, 1] }, relieved);
  assert.equal(laser.length, 16);
  assert.ok(laser[0].boundary3D.length >= 32);

  const svg = renderCompositeDrapingHeatmapSvg(rawSteep);
  assert.ok(svg.startsWith('<svg') && svg.includes('DRAPING SHEAR MAP') && svg.includes('2D CNC FLAT PATTERN'));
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


test('#5170: composite laminate, pin-jointed draping, and 5-axis swarf entrypoints throw RangeError on null inputs', () => {
  assert.throws(() => evaluateCompositeLaminateAbd(null), RangeError);
  assert.throws(() => simulatePinJointedDraping(null), RangeError);
  assert.throws(() => generateFiveAxisSwarfToolpath(null, null), RangeError);
});

test('#5167 evaluateCompositeLaminateAbd includes Qbar16/Qbar26 coupling, full 6x6 compliance inversion, and exact balanced/symmetric invariants', () => {
  const cfrp = { e1MPa: 135000, e2MPa: 10000, g12MPa: 5000, nu12: 0.3 };

  // 1) Unidirectional [30]_4: exact off-axis Ex(30 deg) = 21238.9 MPa, unbalanced
  const uni30 = evaluateCompositeLaminateAbd([
    { plyId: 'p1', angleDeg: 30, thicknessMM: 1.0, ...cfrp },
    { plyId: 'p2', angleDeg: 30, thicknessMM: 1.0, ...cfrp },
    { plyId: 'p3', angleDeg: 30, thicknessMM: 1.0, ...cfrp },
    { plyId: 'p4', angleDeg: 30, thicknessMM: 1.0, ...cfrp },
  ]);
  assert.equal(uni30.balanced, false);
  assert.equal(uni30.symmetric, true);
  assert.ok(Math.abs(uni30.effectiveExMPa - 21238.9) < 0.2, `expected Ex=21238.9 MPa, got ${uni30.effectiveExMPa}`);

  // 2) Antisymmetric [+45 / -45] (1 mm each): |B16|=|B26|=31459.7 N, balanced=true, symmetric=false
  const anti45 = evaluateCompositeLaminateAbd([
    { plyId: 'p1', angleDeg: 45, thicknessMM: 1.0, ...cfrp },
    { plyId: 'p2', angleDeg: -45, thicknessMM: 1.0, ...cfrp },
  ]);
  assert.equal(anti45.balanced, true);
  assert.equal(anti45.symmetric, false);
  assert.ok(Math.abs(anti45.BMaxAbs - 31459.732) < 0.2, `expected BMaxAbs=31459.732 N, got ${anti45.BMaxAbs}`);

  // 3) Unequal-thickness [+45 (1.0 mm), -45 (0.1 mm)] is NOT balanced
  const unequal45 = evaluateCompositeLaminateAbd([
    { plyId: 'p1', angleDeg: 45, thicknessMM: 1.0, ...cfrp },
    { plyId: 'p2', angleDeg: -45, thicknessMM: 0.1, ...cfrp },
  ]);
  assert.equal(unequal45.balanced, false);
  assert.equal(unequal45.symmetric, false);

  // 4) Bi-material hybrid [0_CFRP, 0_GFRP] has non-zero [B] -> symmetric: false
  const biMat = evaluateCompositeLaminateAbd([
    { plyId: 'c', angleDeg: 0, thicknessMM: 1.0, e1MPa: 135000, e2MPa: 10000 },
    { plyId: 'g', angleDeg: 0, thicknessMM: 1.0, e1MPa: 40000, e2MPa: 10000 },
  ]);
  assert.equal(biMat.symmetric, false);
  assert.ok(biMat.BMaxAbs > 47000, `expected BMaxAbs > 47000, got ${biMat.BMaxAbs}`);

  // 5) Physically symmetric [+90, 0, 0, -90] (180-deg fiber periodicity) -> symmetric: true, BMaxAbs = 0
  const sym90 = evaluateCompositeLaminateAbd([
    { plyId: 'p1', angleDeg: 90, thicknessMM: 0.5, ...cfrp },
    { plyId: 'p2', angleDeg: 0, thicknessMM: 0.5, ...cfrp },
    { plyId: 'p3', angleDeg: 0, thicknessMM: 0.5, ...cfrp },
    { plyId: 'p4', angleDeg: -90, thicknessMM: 0.5, ...cfrp },
  ]);
  assert.equal(sym90.symmetric, true);
  assert.equal(sym90.balanced, true);
  assert.equal(sym90.BMaxAbs, 0);

  // 6) Non-finite angleDeg / thermodynamically invalid Poisson ratio refused cleanly
  assert.throws(
    () => evaluateCompositeLaminateAbd([{ plyId: 'bad', angleDeg: Number.NaN, thicknessMM: 1.0 }]),
    RangeError,
  );
  assert.throws(
    () => evaluateCompositeLaminateAbd([{ plyId: 'bad_nu', angleDeg: 0, thicknessMM: 1.0, e1MPa: 10000, e2MPa: 10000, nu12: 1.5 }]),
    RangeError,
  );
});
