import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FEA_MATERIALS,
  analyzeColdFormedSteelCSection,
  analyzeCraneRunwayGirder,
  analyzeCurvedBeamWinklerBach,
  analyzeFlatPlateBending,
  analyzeMultiCellBredtTorsion,
  evaluateVariableAmplitudeFatigue,
  generateHexBoxFeaMesh,
  rainflowCountCycles,
  solveLinearBuckling,
  solveStructuralModal,
} from '../src/index.ts';

// ============================================================================
// #3798: Directional Rectangular Plate Uniaxial Buckling (No (a, b) Swap!)
// ============================================================================

test('#3798: analyzeFlatPlateBending uses true directional (aLoad=lengthMM, bLoad=widthMM) for uniaxial buckling without 3.70x overestimation', () => {
  const E = 200000;
  const nu = 0.3;
  const t = 10;
  // Wide short plate: widthMM = 1000 (loaded edge bLoad), lengthMM = 200 (load direction aLoad)
  const wideShort = analyzeFlatPlateBending({
    shape: 'rectangular',
    support: 'simply-supported',
    widthMM: 1000,
    lengthMM: 200,
    thicknessMM: t,
    pressureMPa: 0.01,
    inPlaneCompressionMPa: 100,
    elasticModulusMPa: E,
    poissonsRatio: nu,
  });

  // Exact Bryan formula: aLoad/bLoad = 200/1000 = 0.2 -> m=1 -> k = (5 + 0.2)^2 = 27.04
  // sigma_cr = k * pi^2 * E * (t / bLoad)^2 / (12 * (1 - nu^2))
  const expectedK = Math.pow(1000 / 200 + 200 / 1000, 2); // 27.04
  const expectedSigmaCr = (expectedK * Math.PI * Math.PI * E * (t / 1000) * (t / 1000)) / (12 * (1 - nu * nu));
  assert.ok(Math.abs(wideShort.bucklingCoefficientK - expectedK) < 1e-9, `k=${wideShort.bucklingCoefficientK} vs ${expectedK}`);
  assert.ok(Math.abs(wideShort.bucklingCriticalStressMPa - expectedSigmaCr) / expectedSigmaCr < 1e-9);
  assert.ok(Math.abs(wideShort.bucklingSafetyFactor - expectedSigmaCr / 100) < 1e-9);

  // Swapped dimensions (widthMM = 200, lengthMM = 1000): aLoad/bLoad = 5 -> k = 4.0, bLoad = 200
  // Transverse bending deflection & stress MUST remain identical (symmetric), while buckling MUST differ by ~3.70x!
  const narrowLong = analyzeFlatPlateBending({
    shape: 'rectangular',
    support: 'simply-supported',
    widthMM: 200,
    lengthMM: 1000,
    thicknessMM: t,
    pressureMPa: 0.01,
    inPlaneCompressionMPa: 100,
    elasticModulusMPa: E,
    poissonsRatio: nu,
  });
  assert.ok(Math.abs(wideShort.maxDeflectionMM - narrowLong.maxDeflectionMM) < 1e-12);
  assert.ok(Math.abs(wideShort.maxBendingStressMPa - narrowLong.maxBendingStressMPa) < 1e-12);
  const ratio = narrowLong.bucklingCriticalStressMPa / wideShort.bucklingCriticalStressMPa;
  assert.ok(Math.abs(ratio - (4 / 200 ** 2) / (27.04 / 1000 ** 2)) < 1e-9, `expected ratio ~3.698, got ${ratio}`);

  // Clamped wide-short plate (aLoad/bLoad = 0.2 < 0.5) approaches exact clamped wide-strip limit 4*pi^2*D/(t*aLoad^2)
  const clampedWide = analyzeFlatPlateBending({
    shape: 'rectangular',
    support: 'clamped',
    widthMM: 1000,
    lengthMM: 200,
    thicknessMM: t,
    pressureMPa: 0.01,
    inPlaneCompressionMPa: 500,
    elasticModulusMPa: E,
    poissonsRatio: nu,
  });
  const clampedStripLimit = (4 * Math.PI * Math.PI * E * (t / 200) * (t / 200)) / (12 * (1 - nu * nu));
  assert.ok(clampedWide.bucklingCriticalStressMPa > clampedStripLimit, 'all-edges-clamped must exceed infinite clamped strip');
  assert.ok(clampedWide.bucklingCriticalStressMPa < clampedStripLimit * 1.15);

  // Extreme aspect ratio (aLoad / bLoad = 1e8) solves in O(1) and equals exact long-plate asymptote k = 4.0
  const ultraLong = analyzeFlatPlateBending({
    shape: 'rectangular',
    support: 'simply-supported',
    widthMM: 10,
    lengthMM: 1e9,
    thicknessMM: 1,
    pressureMPa: 0.001,
    elasticModulusMPa: E,
    poissonsRatio: nu,
  });
  assert.ok(Math.abs(ultraLong.bucklingCoefficientK - 4.0) < 1e-12);
});

// ============================================================================
// #3799: Winkler-Bach Large Curvature Radius Straight-Beam Limit Convergence
// ============================================================================

test('#3799: analyzeCurvedBeamWinklerBach converges smoothly to straight-beam bending stress at large innerRadiusMM (no collapse to 0 MPa)', () => {
  const M = 100000; // N*mm
  const b = 10;
  const h = 20;
  const I = (b * h * h * h) / 12;
  const expectedStraight = (M * (h / 2)) / I; // +150 MPa

  for (const ri of [1e5, 1e6, 1e7, 1e9, 1e12]) {
    const res = analyzeCurvedBeamWinklerBach({
      innerRadiusMM: ri,
      section: { kind: 'rectangular', widthMM: b, heightMM: h },
      bendingMomentNmm: M,
      axialForceN: 0,
      yieldStrengthMPa: 250,
    });
    assert.ok(
      Math.abs(res.innerFiberStressMPa - expectedStraight) / expectedStraight < 1e-3,
      `ri=${ri}: inner=${res.innerFiberStressMPa} MPa should approach +${expectedStraight} MPa`,
    );
    assert.ok(
      Math.abs(res.outerFiberStressMPa - (-expectedStraight)) / expectedStraight < 1e-3,
      `ri=${ri}: outer=${res.outerFiberStressMPa} MPa should approach -${expectedStraight} MPa`,
    );
    assert.ok(Math.abs(res.innerStressFactorKi - 1.0) < 1e-3, `ri=${ri}: Ki=${res.innerStressFactorKi}`);
    assert.ok(Number.isFinite(res.yieldSafetyFactor) && Math.abs(res.yieldSafetyFactor - 250 / 150) < 1e-2);
    assert.ok(res.eccentricityMM > 0 && Number.isFinite(res.eccentricityMM));
  }

  // Also verify circular, trapezoidal, and T-section large-radius straight-beam convergence
  const circ = analyzeCurvedBeamWinklerBach({
    innerRadiusMM: 1e8,
    section: { kind: 'circular', diameterMM: 20 },
    bendingMomentNmm: 100000,
    yieldStrengthMPa: 300,
  });
  const circStraight = (100000 * 10) / ((Math.PI / 4) * 10 ** 4);
  assert.ok(Math.abs(circ.innerFiberStressMPa - circStraight) / circStraight < 1e-4);
  assert.ok(Math.abs(circ.innerStressFactorKi - 1.0) < 1e-4);
  assert.ok(Number.isFinite(circ.yieldSafetyFactor));

  const tSec = analyzeCurvedBeamWinklerBach({
    innerRadiusMM: 1e8,
    section: { kind: 't-section', innerFlangeWidthMM: 40, innerFlangeThicknessMM: 6, webThicknessMM: 6, webHeightMM: 24 },
    bendingMomentNmm: 200000,
    yieldStrengthMPa: 300,
  });
  assert.ok(Math.abs(tSec.innerFiberStressMPa - tSec.straightBeamInnerBendingMPa) / Math.abs(tSec.straightBeamInnerBendingMPa) < 1e-4);
  assert.ok(Math.abs(tSec.innerStressFactorKi - 1.0) < 1e-4);

  // Trapezoidal section across transitional & extreme radii (cancellation-free log1p integral + straight fallback)
  for (const ri of [1e5, 1e6, 1e8, 1e12]) {
    const trap = analyzeCurvedBeamWinklerBach({
      innerRadiusMM: ri,
      section: { kind: 'trapezoidal', innerWidthMM: 20, outerWidthMM: 10, heightMM: 20 },
      bendingMomentNmm: 100000,
      yieldStrengthMPa: 250,
    });
    assert.ok(
      Math.abs(trap.innerFiberStressMPa - trap.straightBeamInnerBendingMPa) / Math.abs(trap.straightBeamInnerBendingMPa) < 1e-3,
      `trapezoidal ri=${ri}: inner=${trap.innerFiberStressMPa} vs straight=${trap.straightBeamInnerBendingMPa}`,
    );
    assert.ok(Math.abs(trap.innerStressFactorKi - 1.0) < 1e-3, `trapezoidal ri=${ri}: Ki=${trap.innerStressFactorKi}`);
    assert.ok(Number.isFinite(trap.yieldSafetyFactor) && trap.eccentricityMM > 0);
  }
});

// ============================================================================
// #3800: Variable-Amplitude Fatigue Validation & Static Tensile Overload
// ============================================================================

test('#3800: evaluateVariableAmplitudeFatigue validates Sut & stressHistory finiteness and catches sa=0 static overload', () => {
  const baseSpec = {
    stressHistoryMPa: [0, 200, 0, -100, 150, 0],
    ultimateStrengthMPa: 500,
    basquinStrengthCoeffMPa: 900,
    basquinExponentB: -0.085,
  };

  // 1. ultimateStrengthMPa <= 0 or non-finite in goodman/gerber MUST throw
  for (const method of ['goodman', 'gerber']) {
    for (const badSut of [0, -200, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => evaluateVariableAmplitudeFatigue({ ...baseSpec, meanStressCorrection: method, ultimateStrengthMPa: badSut }),
        /ultimateStrengthMPa/,
      );
    }
  }

  // 2. Non-finite entries in stressHistoryMPa & direct rainflowCountCycles MUST throw
  for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => evaluateVariableAmplitudeFatigue({ ...baseSpec, stressHistoryMPa: [0, badVal, 100] }),
      /stressHistoryMPa/,
    );
    assert.throws(
      () => rainflowCountCycles([0, badVal, 100]),
      /signal/,
    );
  }

  // 3. Static tensile overload with sa === 0 (smPos >= Sut) MUST fail immediately (damage = Infinity, blocksToFailure = 0)
  for (const hist of [[550, 550], [550, 550, 550], [500, 500]]) {
    for (const method of ['goodman', 'gerber']) {
      const res = evaluateVariableAmplitudeFatigue({
        ...baseSpec,
        meanStressCorrection: method,
        stressHistoryMPa: hist,
        ultimateStrengthMPa: 500,
      });
      assert.equal(res.damagePerBlock, Infinity, `${method} on ${JSON.stringify(hist)} must produce damage=Infinity`);
      assert.equal(res.blocksToFailure, 0);
      assert.ok(res.damagingCycleEntries >= 1);
    }
  }

  // 4. Constant sub-ultimate static stress [200, 200] causes zero fatigue damage
  const benignStatic = evaluateVariableAmplitudeFatigue({
    ...baseSpec,
    stressHistoryMPa: [200, 200],
    ultimateStrengthMPa: 500,
  });
  assert.equal(benignStatic.damagePerBlock, 0);
  assert.equal(benignStatic.blocksToFailure, Infinity);
});

// ============================================================================
// #3801: Modal & Linear Buckling FEA Scale-Invariant Convergence & nu=0.5 Guard
// ============================================================================

test('#3801: isotropicD rejects nu >= 0.5 / nu <= -1 / E <= 0 and solveLinearBuckling is invariant to tiny 1e-3 N / 1 N reference loads', () => {
  const box = generateHexBoxFeaMesh([[0, 0, 0], [160, 12, 12]], [8, 2, 2]);
  const fixed = box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
  const tipNodes = box.boundaryNodes.maxX;

  // 1. Unphysical material properties (nu = 0.5, nu = -1, E = 0, NaN) MUST throw immediately
  const badMaterials = [
    { ...FEA_MATERIALS['steel-a36'], poissonsRatio: 0.5 },
    { ...FEA_MATERIALS['steel-a36'], poissonsRatio: 0.55 },
    { ...FEA_MATERIALS['steel-a36'], poissonsRatio: -1.0 },
    { ...FEA_MATERIALS['steel-a36'], poissonsRatio: Number.NaN },
    { ...FEA_MATERIALS['steel-a36'], youngsModulusMPa: 0 },
    { ...FEA_MATERIALS['steel-a36'], youngsModulusMPa: Number.NaN },
  ];
  for (const badMat of badMaterials) {
    assert.throws(
      () => solveStructuralModal({ mesh: box.mesh, material: badMat, fixedConstraints: fixed, modeCount: 2 }),
      /modal-buckling-fea/,
    );
    assert.throws(
      () => solveLinearBuckling({
        mesh: box.mesh,
        material: badMat,
        fixedConstraints: fixed,
        referenceLoads: tipNodes.map(nodeIndex => ({ nodeIndex, forceN: [-1, 0, 0] })),
        modeCount: 2,
      }),
      /modal-buckling-fea/,
    );
  }

  // 2. Stiff steel column under tiny reference loads (1e-6 N, 1 N, 1000 N):
  //    P_cr = F_ref * criticalLoadFactor MUST be scale-invariant to < 1e-6 relative error!
  const steel = FEA_MATERIALS['steel-a36'];
  const pRefLarge = 1000;
  const pRefTiny = 1e-6; // drives unscaled mu ~ 1e-12..1e-13!
  const runAtLoad = (pRef) => solveLinearBuckling({
    mesh: box.mesh,
    material: steel,
    fixedConstraints: fixed,
    referenceLoads: tipNodes.map(nodeIndex => ({ nodeIndex, forceN: [-pRef / tipNodes.length, 0, 0] })),
    modeCount: 3,
    hexFormulation: 'sri',
  });

  const resLarge = runAtLoad(pRefLarge);
  const resTiny = runAtLoad(pRefTiny);
  assert.equal(resLarge.converged, true);
  assert.equal(resTiny.converged, true);
  assert.equal(resTiny.modes.length, 3);

  const pCrLarge = resLarge.criticalLoadFactor * pRefLarge;
  const pCrTiny = resTiny.criticalLoadFactor * pRefTiny;
  const relDiff = Math.abs(pCrTiny - pCrLarge) / pCrLarge;
  assert.ok(relDiff < 1e-6, `P_cr(1e-6 N)=${pCrTiny} vs P_cr(1000 N)=${pCrLarge} (relDiff=${relDiff})`);

  // 3. Pure tensile load produces 0 positive buckling modes -> converged MUST be false (never false-positive converged=true)
  const tensionRes = solveLinearBuckling({
    mesh: box.mesh,
    material: steel,
    fixedConstraints: fixed,
    referenceLoads: tipNodes.map(nodeIndex => ({ nodeIndex, forceN: [100 / tipNodes.length, 0, 0] })),
    modeCount: 2,
    maxIterations: 5,
  });
  assert.equal(tensionRes.converged, false);
});

// ============================================================================
// #3803: Multi-Cell Bredt Torsion torqueNmm === 0 Geometric Constant J > 0
// ============================================================================

test('#3803: analyzeMultiCellBredtTorsion returns exact positive geometric J_eff when torqueNmm === 0', () => {
  const baseWingbox = {
    cells: [
      { id: 'front', enclosedAreaMM2: 20000 },
      { id: 'rear', enclosedAreaMM2: 15000 },
    ],
    walls: [
      { id: 'front_skin', lengthMM: 300, thicknessMM: 2, leftCellIndex: 0 },
      { id: 'center_spar', lengthMM: 100, thicknessMM: 3, leftCellIndex: 0, rightCellIndex: 1 },
      { id: 'rear_skin', lengthMM: 260, thicknessMM: 2, leftCellIndex: 1 },
    ],
    shearModulusMPa: 26000,
    lengthMM: 1000,
    shearYieldMPa: 180,
  };

  const loaded = analyzeMultiCellBredtTorsion({ ...baseWingbox, torqueNmm: 1e6 });
  const zeroTorque = analyzeMultiCellBredtTorsion({ ...baseWingbox, torqueNmm: 0 });

  assert.ok(zeroTorque.effectiveTorsionalConstantJMM4 > 0, 'J_eff must be strictly positive at torqueNmm === 0');
  assert.ok(
    Math.abs(zeroTorque.effectiveTorsionalConstantJMM4 - loaded.effectiveTorsionalConstantJMM4) / loaded.effectiveTorsionalConstantJMM4 < 1e-12,
    `J_eff(0)=${zeroTorque.effectiveTorsionalConstantJMM4} must match J_eff(1e6)=${loaded.effectiveTorsionalConstantJMM4}`,
  );
  assert.equal(zeroTorque.twistRateRadPerMM, 0);
  assert.equal(zeroTorque.totalTwistDeg, 0);
  assert.equal(zeroTorque.maxShearStressMPa, 0);
  assert.equal(zeroTorque.shearSafetyFactor, Infinity);
  assert.ok(zeroTorque.cellShearFlowsNPerMM.every(c => c.shearFlowNPerMM === 0));

  // Negative torque still yields positive geometric J_eff with negative twist rate
  const negTorque = analyzeMultiCellBredtTorsion({ ...baseWingbox, torqueNmm: -1e6 });
  assert.ok(Math.abs(negTorque.effectiveTorsionalConstantJMM4 - loaded.effectiveTorsionalConstantJMM4) < 1e-6);
  assert.ok(Math.abs(negTorque.twistRateRadPerMM + loaded.twistRateRadPerMM) < 1e-12);
});

// ============================================================================
// #3804: Crane Runway Girder Exact 4-Wheel Influence-Line Envelope
// ============================================================================

test('#3804: analyzeCraneRunwayGirder wheelsOnGirder=4 evaluates exact 4-wheel moment, shear, lateral moment, and deflections', () => {
  const baseInput = {
    spanM: 12,
    maxStaticWheelLoadKN: 100,
    wheelSpacingM: 2,
    ratedCapacityKN: 200,
    trolleyWeightKN: 50,
    verticalImpactFactor: 0.25,
    girderSelfWeightKNPerM: 0,
    momentOfInertiaIxMM4: 1.5e9,
    sectionModulusSxMM3: 4.5e6,
    topFlangeInertiaIyMM4: 8e7,
    topFlangeModulusSyMM3: 5e5,
    elasticModulusMPa: 200000,
    yieldStrengthMPa: 345,
  };

  const twoWheel = analyzeCraneRunwayGirder({ ...baseInput, wheelsOnGirder: 2 });
  const fourWheel = analyzeCraneRunwayGirder({ ...baseInput, wheelsOnGirder: 4 });

  // Closed-form exact 4-wheel vertical moment (P_imp = 125 kN, offsets [0, 2, 4, 6] on L = 12 m):
  // Centroid dBar = 3 m; under inner wheel k=1 (d1 = 2 m): shift s = 0.5*(12 - 3 - 2) = 3.5 m
  // Wheels at [3.5, 5.5, 7.5, 9.5] m -> R_A = 500 * (12 - 6.5) / 12 = 229.1667 kN
  // M_max = R_A * 5.5 - 125 * 2 = 1010.416667 kN*m!
  const expectedM4 = ((4 * 125 * (12 - 6.5)) / 12) * 5.5 - 125 * 2;
  assert.ok(
    Math.abs(fourWheel.maxLiveMomentXKNM - expectedM4) < 1e-6,
    `4-wheel M_max=${fourWheel.maxLiveMomentXKNM} vs exact ${expectedM4}`,
  );
  assert.ok(fourWheel.maxLiveMomentXKNM > twoWheel.maxLiveMomentXKNM * 1.5);

  // Closed-form exact 4-wheel end shear: wheels at [0, 2, 4, 6] m on L = 12 m:
  // V_max = 125 * (1 + 10/12 + 8/12 + 6/12) = 125 * 3 = 375 kN (vs 229.167 kN for 2 wheels)
  const expectedV4 = 125 * (1 + 10 / 12 + 8 / 12 + 6 / 12);
  assert.ok(
    Math.abs(fourWheel.maxSupportShearKN - expectedV4) < 1e-6,
    `4-wheel V_max=${fourWheel.maxSupportShearKN} vs exact ${expectedV4}`,
  );
  assert.ok(fourWheel.maxSupportShearKN > twoWheel.maxSupportShearKN * 1.5);

  // Closed-form exact 4-wheel symmetric midspan vertical deflection (P = 100 kN, wheels at [3, 5, 7, 9] m on L = 12 m):
  const L = 12000;
  const P = 100000;
  const EI = 200000 * 1.5e9;
  const expectedDefl4 =
    (P * 3000 * (3 * L * L - 4 * 3000 * 3000)) / (24 * EI)
    + (P * 5000 * (3 * L * L - 4 * 5000 * 5000)) / (24 * EI);
  assert.ok(
    Math.abs(fourWheel.verticalDeflectionMM - expectedDefl4) < 1e-6,
    `4-wheel defl=${fourWheel.verticalDeflectionMM} vs exact ${expectedDefl4}`,
  );
  assert.ok(fourWheel.verticalDeflectionMM > twoWheel.verticalDeflectionMM * 1.5);

  // Lateral force per wheel is halved (4 wheels vs 2 wheels), while 4 wheels sum to higher total envelope than 2 wheels of half load:
  assert.equal(fourWheel.lateralForcePerWheelKN, twoWheel.lateralForcePerWheelKN / 2);
  const expectedLatM4 = (fourWheel.lateralForcePerWheelKN / 125) * expectedM4;
  assert.ok(Math.abs(fourWheel.maxLateralMomentYKNM - expectedLatM4) < 1e-6);

  // Partial-span 4-wheel bridge (spanM = 5 m, wheelSpacingM = 2 m -> at most 3 wheels on span [0, 2, 4]):
  // Symmetric 3-wheel placement [0.5, 2.5, 4.5] gives exact M_max = P*(0.5 + 2.5/2 + 0.5) = 125 * (2.5/2 + 0.5 + 0.5)?
  // Exact: R_A = 3*125/2 = 187.5 kN -> M(2.5) = 187.5*2.5 - 125*2 = 218.75 kN*m; shear [0, 2, 4] -> 125*(1 + 3/5 + 1/5) = 225 kN
  const partialSpan = analyzeCraneRunwayGirder({ ...baseInput, spanM: 5, wheelsOnGirder: 4 });
  assert.ok(Math.abs(partialSpan.maxLiveMomentXKNM - 218.75) < 1e-6, `partial 3-of-4 M=${partialSpan.maxLiveMomentXKNM}`);
  assert.ok(Math.abs(partialSpan.maxSupportShearKN - 225) < 1e-6, `partial 3-of-4 V=${partialSpan.maxSupportShearKN}`);

  // Invalid wheelsOnGirder refuses explicitly
  assert.throws(
    () => analyzeCraneRunwayGirder({ ...baseInput, wheelsOnGirder: 3 }),
    /wheelsOnGirder/,
  );

  // #5208: Combined live + dead moment must maximize M_live(x) + M_dead(x) and never drop below empty dead-load moment
  const heavyDead = analyzeCraneRunwayGirder({
    ...baseInput,
    spanM: 24,
    girderSelfWeightKNPerM: 45,
    wheelSpacingM: 9.6,
    maxStaticWheelLoadKN: 2,
    verticalImpactFactor: 0,
    wheelsOnGirder: 2,
  });
  // Empty midspan dead-load moment = 45 * 24^2 / 8 = 3240.00 kN*m
  assert.ok(Math.abs(heavyDead.deadLoadMomentXKNM - 3240) < 1e-6);
  assert.ok(
    heavyDead.totalMomentXKNM > heavyDead.deadLoadMomentXKNM + 14.0,
    `expected combined moment > 3254 kN*m (never < deadLoadMoment 3240), got ${heavyDead.totalMomentXKNM}`,
  );
  // Closed-form optimum x* = (4/24*(24 - 4.8) + 45*12) / (8/24 + 45) = 11.982353 m -> total = 3254.407059 kN*m
  assert.ok(Math.abs(heavyDead.totalMomentXKNM - 3254.407059) < 1e-3);
});

test('#5208: analyzeColdFormedSteelCSection evaluates signed hogging moment & negative FEM axial compression', () => {
  const pos = analyzeColdFormedSteelCSection({
    depthMm: 200,
    flangeWidthMm: 75,
    lipLengthMm: 20,
    thicknessMm: 2.0,
    appliedMomentKnM: 45,
    appliedAxialKn: 180,
  });
  const neg = analyzeColdFormedSteelCSection({
    depthMm: 200,
    flangeWidthMm: 75,
    lipLengthMm: 20,
    thicknessMm: 2.0,
    appliedMomentKnM: -45,
    appliedAxialKn: -180,
  });
  assert.ok(Math.abs(neg.flexuralUtilization - pos.flexuralUtilization) < 1e-12);
  assert.ok(Math.abs(neg.axialUtilization - pos.axialUtilization) < 1e-12);
  assert.ok(Math.abs(neg.combinedUtilization - pos.combinedUtilization) < 1e-12);
  assert.ok(neg.combinedUtilization > 4.0, `expected >400% utilization overload, got ${neg.combinedUtilization}`);
  assert.equal(neg.passesDesign, false);
});
