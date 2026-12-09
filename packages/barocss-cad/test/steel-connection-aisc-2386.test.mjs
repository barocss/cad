import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeAiscBoltBearing,
  analyzeAiscBlockShear,
  analyzeAiscFilletWeld,
  analyzeColumnBasePlateAisc,
} from '../dist/index.js';

test('Wave 22 Item 1 (#2386) — AISC 360-22 Bolted/Welded Steel Connections & Column Base Plate', async (t) => {
  await t.test('evaluates AISC J3.10 bolt bearing/tearout, J4.3 block shear, and J2.4 directional fillet welds', () => {
    const bearing = analyzeAiscBoltBearing({
      boltDiameterMm: 20,
      holeDiameterMm: 22,
      plateThicknessMm: 12,
      plateFuMpa: 450,
      edgeDistanceMm: 35, // lc = 24 mm -> tearout = 1.2*24*12*450 = 155.52 kN < bearing 2.4*20*12*450 = 259.2 kN
      boltSpacingMm: 65, // lc = 43 mm -> tearout = 278.64 kN > bearing 259.2 kN
      edgeBoltCount: 2,
      interiorBoltCount: 4,
      factoredDemandKn: 900,
    });
    assert.ok(Math.abs(bearing.perEdgeBoltNominalKn - 155.52) < 0.01);
    assert.ok(Math.abs(bearing.perInteriorBoltNominalKn - 259.2) < 0.01);
    // Nominal = 2*155.52 + 4*259.2 = 1347.84 kN, LRFD = 0.75 * 1347.84 = 1010.88 kN
    assert.ok(Math.abs(bearing.designCapacityLrfdKn - 1010.88) < 0.05);
    assert.equal(bearing.passes, true);

    const block = analyzeAiscBlockShear({
      grossShearAreaMm2: 2400,
      netShearAreaMm2: 1740,
      netTensionAreaMm2: 960,
      plateFyMpa: 345,
      plateFuMpa: 450,
      ubsFactor: 1.0,
      factoredDemandKn: 650,
    });
    // Rupture path: 0.6*450*1740 + 450*960 = 469.8 + 432 = 901.8 kN
    // Yield path: 0.6*345*2400 + 432 = 496.8 + 432 = 928.8 kN
    assert.equal(block.governingMode, 'shear-rupture');
    assert.ok(Math.abs(block.designCapacityLrfdKn - 0.75 * 901.8) < 0.05);
    assert.equal(block.passes, true);

    const longWeld = analyzeAiscFilletWeld({
      weldLegMm: 8,
      weldLengthMm: 200,
      electrodeFexxMpa: 480,
      loadAngleDeg: 0,
    });
    const transWeld = analyzeAiscFilletWeld({
      weldLegMm: 8,
      weldLengthMm: 200,
      electrodeFexxMpa: 480,
      loadAngleDeg: 90,
    });
    assert.ok(Math.abs(transWeld.directionalStrengthFactor - 1.5) < 1e-12);
    assert.ok(Math.abs(transWeld.designCapacityLrfdKn / longWeld.designCapacityLrfdKn - 1.5) < 1e-12);
  });

  await t.test('sizes an AISC Design Guide 1 wide-flange column base plate on confined concrete pedestal', () => {
    const bp = analyzeColumnBasePlateAisc({
      factoredAxialLoadKn: 2000,
      plateLengthNMm: 450,
      plateWidthBMm: 400,
      providedPlateThicknessMm: 32,
      columnDepthMm: 310,
      columnFlangeWidthMm: 305,
      plateFyMpa: 250,
      concreteFcMpa: 28,
      concreteSupportAreaMm2: 450 * 400 * 4, // A2/A1 = 4 => confinement = 2.0
    });

    assert.equal(bp.confinementFactor, 2.0);
    // phi_c * P_p = 0.65 * 0.85 * 28 * 180000 * 2 / 1000 = 5569.2 kN
    assert.ok(Math.abs(bp.concreteBearingDesignCapacityKn - 5569.2) < 0.5);
    assert.equal(bp.concreteBearingPass, true);
    assert.ok(bp.requiredThicknessMm > 20 && bp.requiredThicknessMm < 32);
    assert.equal(bp.thicknessPass, true);
    assert.equal(bp.overallPass, true);
  });
});
