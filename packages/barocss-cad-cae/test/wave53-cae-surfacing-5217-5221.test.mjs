import assert from 'node:assert/strict';
import test from 'node:test';
import { surfaceEvaluator } from '@barocss/cad';
import {
  analyzeActiveMagneticBearing,
  analyzeMagneticCoupling,
  analyzeBondedElastomerPad,
  solveFourBarKinematics,
  solveSliderCrankKinematics,
  analyzeVortexSheddingViv,
  analyzeCopvFilamentWinding,
  analyzePlateGirderShear,
  analyzeAluminumColumnAdm,
  analyzeEccentricColumnSecant,
  analyzeLateralTorsionalBuckling,
  approximateCurveWithBiarcs2D,
  computeCurveFairingComb,
  buildGordonSurface,
} from '../src/index.ts';

test('#5217: AMB core saturation cap, magnetic coupling pole-slip power cutoff, and elastomer crush/signed-load handling', () => {
  // 1. AMB driven past B_sat=1.5 T caps net electromagnetic force at saturationLoadCapacityN
  const amb = analyzeActiveMagneticBearing({
    turnsPerPolePair: 200,
    poleFaceAreaMm2: 400,
    nominalAirgapMm: 0.5,
    biasCurrentA: 6,
    controlCurrentA: 6,
    rotorDisplacementMm: 1 / 6,
    poleHalfAngleDeg: 22.5,
    saturationFluxDensityT: 1.5,
  });
  assert.equal(amb.withinLinearFluxRegion, false);
  assert.ok(
    amb.netForceN <= amb.saturationLoadCapacityN + 1e-9,
    `netForceN (${amb.netForceN}) must not exceed core saturation capacity (${amb.saturationLoadCapacityN})`,
  );
  assert.ok(Math.abs(amb.netForceN - amb.saturationLoadCapacityN) < 1e-6);

  // 2. Magnetic coupling beyond pull-out torque cuts synchronous shaft power & efficiency to zero
  const coup = analyzeMagneticCoupling({
    polePairs: 6,
    airGapMeanRadiusM: 0.06,
    magnetAxialLengthM: 0.04,
    magnetThicknessM: 0.008,
    radialAirGapM: 0.003,
    magnetRemanenceT: 1.25,
    loadTorqueNm: 450,
    speedRpm: 1800,
    shroudMaterial: 'hastelloy-c276',
    shroudThicknessM: 0.0012,
  });
  assert.equal(coup.synchronousSlipFree, false);
  assert.equal(coup.transmittedShaftPowerKw, 0);
  assert.equal(coup.couplingEfficiency, 0);

  // 3. Elastomer pad: hyperelastic bottom-out lock (< 100% thickness), negative peel/shear loads, & consistent Lindley k
  const crushedPad = analyzeBondedElastomerPad({
    geometry: { shape: 'circular', diameterMm: 50 },
    layerThicknessMm: 10,
    shoreA: 40,
    staticAxialLoadN: 25_000,
  });
  assert.ok(crushedPad.axialStrainPercent !== null && crushedPad.axialStrainPercent < 100);
  assert.ok(crushedPad.axialDeflectionMm !== null && crushedPad.axialDeflectionMm < 10);
  assert.equal(crushedPad.staticStrainSafe, false);

  const negativeLoadedPad = analyzeBondedElastomerPad({
    geometry: { shape: 'circular', diameterMm: 50 },
    layerThicknessMm: 10,
    shoreA: 55,
    staticAxialLoadN: -12_000,
    staticShearLoadN: -4_000,
  });
  assert.ok(negativeLoadedPad.axialStrainPercent !== null && negativeLoadedPad.axialStrainPercent < 0);
  assert.ok(negativeLoadedPad.shearDeflectionMm !== null && negativeLoadedPad.shearDeflectionMm < 0);
  assert.ok(negativeLoadedPad.shearStrainPercent !== null && negativeLoadedPad.shearStrainPercent > 50);
  assert.equal(negativeLoadedPad.staticStrainSafe, false);

  // Overriding shearModulusMpa=2.8 (~78 Shore A) matches explicit ~78A stiffness closely rather than 55A k=0.721
  const overrideG = analyzeBondedElastomerPad({
    geometry: { shape: 'circular', diameterMm: 100 },
    layerThicknessMm: 10,
    shearModulusMpa: 2.8,
  });
  const matchedShore = analyzeBondedElastomerPad({
    geometry: { shape: 'circular', diameterMm: 100 },
    layerThicknessMm: 10,
    shoreA: 78.2,
  });
  assert.ok(
    Math.abs(overrideG.compressionStiffnessNPerMm - matchedShore.compressionStiffnessNPerMm) /
      matchedShore.compressionStiffnessNPerMm <
      0.02,
  );
});

test('#5218: four-bar rockerSweepDeg unwraps +-180 deg branch cut and slider-crank guards NaN + exposes offset TDC/BDC', () => {
  const fb = solveFourBarKinematics({
    groundL1MM: 100,
    crankL2MM: 30,
    couplerL3MM: 75,
    rockerL4MM: 50,
    crankAnglesDeg: Array.from({ length: 121 }, (_, i) => 120 + i),
  });
  assert.ok(
    Math.abs(fb.rockerSweepDeg - 40.95) < 0.2,
    `expected unwrapped rockerSweepDeg ~40.95 deg, got ${fb.rockerSweepDeg}`,
  );

  assert.throws(
    () =>
      solveSliderCrankKinematics({
        crankRadiusMM: 40,
        conRodLengthMM: 160,
        offsetMM: 20,
        crankRpm: Number.NaN,
        pistonForceN: 5000,
        crankAnglesDeg: [0, 90],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      solveSliderCrankKinematics({
        crankRadiusMM: 40,
        conRodLengthMM: 160,
        crankAnglesDeg: [0, Number.POSITIVE_INFINITY],
      }),
    RangeError,
  );

  // Offset slider-crank: exact zero piston velocity and stroke extremum at tdcAngleDeg & bdcAngleDeg
  const probe = solveSliderCrankKinematics({
    crankRadiusMM: 50,
    conRodLengthMM: 150,
    offsetMM: 40,
    crankRpm: 1200,
    crankAnglesDeg: [0],
  });
  assert.ok(Math.abs(probe.tdcAngleDeg - (Math.asin(40 / 200) * 180) / Math.PI) < 1e-9);
  assert.ok(Math.abs(probe.bdcAngleDeg - (180 + (Math.asin(40 / 100) * 180) / Math.PI)) < 1e-9);

  const deadCenters = solveSliderCrankKinematics({
    crankRadiusMM: 50,
    conRodLengthMM: 150,
    offsetMM: 40,
    crankRpm: 1200,
    crankAnglesDeg: [probe.tdcAngleDeg, probe.bdcAngleDeg],
  });
  assert.ok(Math.abs(deadCenters.poses[0].sliderVelocityMPerS) < 1e-12);
  assert.ok(Math.abs(deadCenters.poses[1].sliderVelocityMPerS) < 1e-12);
  assert.ok(
    Math.abs(deadCenters.poses[0].sliderPositionMM - deadCenters.poses[1].sliderPositionMM - deadCenters.strokeMM) <
      1e-9,
  );
});

test('#5219: VIV 4*pi Scruton threshold & upper-branch cross-flow lock-in + COPV high-angle hoop crush & boss dome mass', () => {
  // 1. High-pressure steam thermowell (Sc = 2.86 < 10.0, f_s/f_n = 0.55) flagged as inline-lockin-risk
  const vivSteam = analyzeVortexSheddingViv({
    diameterM: 0.025,
    exposedLengthM: 0.4,
    flowVelocityMs: 16.5,
    naturalFrequencyHz: 240,
    structuralMassPerLengthKgM: 2.8,
    fluidDensityKgM3: 90,
    dynamicViscosityPaS: 2.5e-5,
    dampingRatio: 0.0045,
  });
  assert.equal(vivSteam.lockInStatus, 'inline-lockin-risk');
  assert.equal(vivSteam.asmeFrequencySafe, false);

  // 2. Super-resonant upper lock-in branch (f_s/f_n = 1.35, U_r = 6.75 in [4, 10]) flagged as crossflow-lockin-risk
  const vivUpper = analyzeVortexSheddingViv({
    diameterM: 0.05,
    exposedLengthM: 1.2,
    flowVelocityMs: 3.375,
    naturalFrequencyHz: 10,
    structuralMassPerLengthKgM: 4.5,
    fluidDensityKgM3: 998.2,
    dynamicViscosityPaS: 1e-3,
    dampingRatio: 0.004,
  });
  assert.equal(vivUpper.lockInStatus, 'crossflow-lockin-risk');
  assert.equal(vivUpper.asmeFrequencySafe, false);

  // 3. COPV high-angle winding (r0=135, R=150 => alpha=64.16 deg > 54.74 deg) reports unbalanced inward hoop compression
  const highAngleCopv = analyzeCopvFilamentWinding({
    innerRadiusMm: 150,
    cylinderLengthMm: 600,
    polarBossRadiusMm: 135,
    operatingPressureMpa: 35,
    burstSafetyFactor: 2.0,
  });
  assert.equal(highAngleCopv.nettingBalancedOrHoopReinforced, false);
  assert.ok(highAngleCopv.unbalancedHoopCompressionNPerMm > 10_000);

  // Polar boss opening size modifies truncated dome mass and internal volume
  const smallBoss = analyzeCopvFilamentWinding({
    innerRadiusMm: 150,
    cylinderLengthMm: 600,
    polarBossRadiusMm: 20,
    helicalAngleDeg: 35,
    operatingPressureMpa: 35,
  });
  const largeBoss = analyzeCopvFilamentWinding({
    innerRadiusMm: 150,
    cylinderLengthMm: 600,
    polarBossRadiusMm: 140,
    helicalAngleDeg: 35,
    operatingPressureMpa: 35,
  });
  assert.ok(largeBoss.compositeShellMassKg < smallBoss.compositeShellMassKg);
  assert.ok(largeBoss.internalVolumeLiters < smallBoss.internalVolumeLiters);
});

test('#5220: AISC G2.2(a) plate girder slenderness TFA limit, ADM welded_ends_only HAZ constants, and LTB/Secant NaN guards', () => {
  // 1. Slender web h/tw = 300 with a/h = 2.0 > (260/300)^2 = 0.7511 must NOT activate TFA
  const pg = analyzePlateGirderShear({
    webDepthMm: 2400,
    webThicknessMm: 8,
    stiffenerSpacingMm: 4800,
    compFlangeWidthMm: 500,
    compFlangeThicknessMm: 35,
    yieldStressMpa: 345,
    enableTensionFieldAction: true,
    appliedShearVuKn: 900,
  });
  assert.equal(pg.tensionFieldEligible, false);
  assert.equal(pg.tensionFieldContributionKn, 0);
  assert.ok(Math.abs(pg.designShearPhiVnKn - 220.57) < 0.5);
  assert.equal(pg.passesAllChecks, false);

  // 2. Aluminum ADM 6063-T6 welded_ends_only at KL/r = 60 uses HAZ Table B.4.1 buckling curve (~76.13 kN)
  const adm = analyzeAluminumColumnAdm({
    alloy: '6063-T6',
    grossAreaMm2: 1800,
    radiusOfGyrationMm: 30,
    unbracedLengthM: 1.8, // KL/r = 60
    weldCondition: 'welded_ends_only',
    factoredAxialLoadKn: 80,
  });
  assert.equal(adm.effectiveFcyMpa, 55);
  assert.equal(adm.governingRegime, 'inelastic_buckling');
  assert.ok(Math.abs(adm.designAxialCapacityKn - 76.13) < 0.1);
  assert.equal(adm.isAdequate, false);
  assert.throws(
    () =>
      analyzeAluminumColumnAdm({
        alloy: '6061-T6',
        grossAreaMm2: 1200,
        radiusOfGyrationMm: 24,
        unbracedLengthM: 2.4,
        weldCondition: 'invalid_weld_mode',
        factoredAxialLoadKn: 100,
      }),
    RangeError,
  );

  // 3. LTB & Secant reject NaN inputs with RangeError instead of returning safetyFactor: Infinity
  assert.throws(
    () =>
      analyzeLateralTorsionalBuckling({
        sectionDepthMM: 400,
        flangeWidthMM: 180,
        flangeThicknessMM: 16,
        webThicknessMM: 10,
        unbracedLengthMM: 4000,
        elasticModulusMPa: 200000,
        yieldStrengthMPa: 345,
        appliedMomentNmm: Number.NaN,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeEccentricColumnSecant({
        areaMM2: 4000,
        inertiaMM4: 1.5e7,
        extremeFiberDistanceMM: 60,
        lengthMM: 3000,
        eccentricityMM: Number.NaN,
        axialLoadN: 200_000,
        elasticModulusMPa: 200000,
        yieldStrengthMPa: 345,
      }),
    RangeError,
  );
});

test('#5221: G1 biarc finite-arc sweep on 2.25-turn circle, 3D XZ curvature comb invariance, and slanted Gordon network', () => {
  // 1. 2.25-turn (810 deg, R=50 mm) circular toolpath preserves full 706.86 mm arc length within 0.001 mm tolerance
  const expectedSpiralLen = 50 * 4.5 * Math.PI;
  const biarc = approximateCurveWithBiarcs2D(
    (t) => {
      const a = 4.5 * Math.PI * t;
      return {
        point: [50 * Math.cos(a), 50 * Math.sin(a)],
        tangent: [-Math.sin(a), Math.cos(a)],
      };
    },
    { toleranceMM: 0.001 },
  );
  assert.ok(
    Math.abs(biarc.totalArcLength - expectedSpiralLen) < 1e-3,
    `expected full 2.25-turn arc length ${expectedSpiralLen}, got ${biarc.totalArcLength}`,
  );
  assert.ok(biarc.maxDeviationMM <= 0.001);

  // 2. 41-point 90-deg circular arc (R=100 mm) in XZ plane with +-1e-15 Y floating-point jitter has 0 inflections & ~0 jerk
  const arcXZ = Array.from({ length: 41 }, (_, i) => {
    const th = (Math.PI / 2) * (i / 40);
    return [100 * Math.cos(th), (i % 2 === 0 ? 1 : -1) * 1e-15, 100 * Math.sin(th)];
  });
  const combXZ = computeCurveFairingComb(arcXZ);
  assert.equal(combXZ.inflectionCount, 0);
  assert.ok(combXZ.jerkEnergy < 1e-8, `expected ~0 jerkEnergy on exact XZ circle, got ${combXZ.jerkEnergy}`);
  assert.ok(Math.abs(combXZ.maxCurvature - 0.01) < 1e-4);

  // 3. Slanted V-rib Gordon network on quadratic dome z(x,y) = 30*(1 - ((x-50)/50)^2 - ((y-50)/50)^2)
  const domeZ = (x, y) => 30 * (1 - Math.pow((x - 50) / 50, 2) - Math.pow((y - 50) / 50, 2));
  const makeDomeQuadCurve = (id, x0, y0, x1, y1) => {
    const xm = 0.5 * (x0 + x1);
    const ym = 0.5 * (y0 + y1);
    const z0 = domeZ(x0, y0);
    const z1 = domeZ(x1, y1);
    const zm = domeZ(xm, ym);
    const cp1z = 2 * zm - 0.5 * (z0 + z1);
    return {
      kind: 'curve',
      id,
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [
        [x0, y0, z0],
        [xm, ym, cp1z],
        [x1, y1, z1],
      ],
      weights: [1, 1, 1],
    };
  };

  const uCurves = [
    makeDomeQuadCurve('u0', 0, 0, 100, 0),
    makeDomeQuadCurve('u1', 0, 50, 100, 50),
    makeDomeQuadCurve('u2', 0, 100, 100, 100),
  ];
  const vCurves = [
    makeDomeQuadCurve('v0', 0, 0, 0, 100),
    makeDomeQuadCurve('v1_slanted', 20, 0, 80, 100),
    makeDomeQuadCurve('v2', 100, 0, 100, 100),
  ];

  const gordon = buildGordonSurface(uCurves, vCurves, { surfaceId: 'slanted_dome' });
  assert.ok(gordon.maxIntersectionGapMM < 1e-6);
  assert.ok(
    gordon.maxUCurveErrorMM < 1e-3,
    `expected maxUCurveErrorMM < 1e-3 mm, got ${gordon.maxUCurveErrorMM}`,
  );
  assert.ok(
    gordon.maxVCurveErrorMM < 1e-3,
    `expected slanted maxVCurveErrorMM < 1e-3 mm, got ${gordon.maxVCurveErrorMM}`,
  );

  const evalS = surfaceEvaluator(gordon.surface);
  const midPt = evalS(0.35, 0.65);
  assert.ok(Math.abs(midPt[2] - domeZ(midPt[0], midPt[1])) < 0.05);
});
