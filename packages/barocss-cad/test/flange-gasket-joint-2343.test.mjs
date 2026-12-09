import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ASME_GASKET_MATERIALS,
  analyzeAsmeBoltedFlange,
} from '../dist/index.js';

describe('Wave 15 Item 3 (#2343) — ASME BPVC Sec. VIII Div. 1 App. 2 Bolted Flange & Gasket Seating', () => {
  it('computes exact ASME App. 2 narrow-gasket (b0 <= 6.35mm) and wide-gasket (b0 > 6.35mm) bolt loads, areas, and flange moments', () => {
    // 1. Narrow spiral-wound gasket (N = 12 mm -> b0 = 6 mm <= 6.35 -> b = 6 mm, G = mean diameter)
    const narrow = analyzeAsmeBoltedFlange({
      gasket: 'spiral-wound-graphite',
      gasketInnerDiameterMM: 160,
      gasketOuterDiameterMM: 184,
      boltCircleDiameterMM: 240,
      boltCount: 12,
      boltNominalDiameterMM: 20,
      singleBoltRootAreaMM2: 245, // M20 tensile stress area
      designPressureMPa: 4.0, // 40 bar
      boltAllowableAmbientMPa: 172,
      boltAllowableOperatingMPa: 172,
    });
    assert.equal(narrow.gasketWidthNMM, 12);
    assert.equal(narrow.basicSeatingWidthB0MM, 6);
    assert.equal(narrow.effectiveSeatingWidthBMM, 6);
    assert.equal(narrow.gasketReactionDiameterGMM, 172);

    const g = ASME_GASKET_MATERIALS['spiral-wound-graphite'];
    const expectedH = 0.25 * Math.PI * 172 * 172 * 4.0;
    const expectedHp = 2 * Math.PI * 6 * 172 * g.gasketFactorM * 4.0;
    const expectedWm2 = Math.PI * 6 * 172 * g.minSeatingStressMPa;
    assert.ok(Math.abs(narrow.hydrostaticEndForceN - expectedH) < 1e-6);
    assert.ok(Math.abs(narrow.gasketOperatingForceHpN - expectedHp) < 1e-6);
    assert.ok(Math.abs(narrow.operatingBoltLoadWm1N - (expectedH + expectedHp)) < 1e-6);
    assert.ok(Math.abs(narrow.seatingBoltLoadWm2N - expectedWm2) < 1e-6);
    assert.equal(narrow.governingBoltLoadCase, 'seating-Wm2');
    assert.equal(narrow.passesBoltAreaCheck, true);
    assert.equal(narrow.passesGasketCrushCheck, true);
    assert.ok(narrow.targetTorquePerBoltNm > 50);

    // 2. Wide gasket (N = 20 mm -> b0 = 10 mm > 6.35 -> b = 2.52*sqrt(10), G = dgo - 2*b)
    const wide = analyzeAsmeBoltedFlange({
      gasket: 'compressed-fiber',
      gasketInnerDiameterMM: 200,
      gasketOuterDiameterMM: 240,
      boltCircleDiameterMM: 300,
      boltCount: 16,
      boltNominalDiameterMM: 20,
      singleBoltRootAreaMM2: 245,
      designPressureMPa: 5.0,
      boltAllowableAmbientMPa: 172,
    });
    const expectedB = 2.52 * Math.sqrt(10);
    assert.ok(Math.abs(wide.effectiveSeatingWidthBMM - expectedB) < 1e-12);
    assert.ok(Math.abs(wide.gasketReactionDiameterGMM - (240 - 2 * expectedB)) < 1e-12);
    assert.equal(wide.governingBoltLoadCase, 'operating-Wm1');
    assert.ok(wide.operatingFlangeMomentNmm > 0 && wide.seatingFlangeMomentNmm > 0);
  });

  it('detects under-bolted flange failure and excessive gasket crushing on soft elastomers', () => {
    // Under-bolted high-pressure flange -> fails bolt area check
    const underBolted = analyzeAsmeBoltedFlange({
      gasket: 'ring-joint-metallic',
      gasketInnerDiameterMM: 150,
      gasketOuterDiameterMM: 170,
      boltCircleDiameterMM: 220,
      boltCount: 4,
      boltNominalDiameterMM: 12,
      singleBoltRootAreaMM2: 84.3,
      designPressureMPa: 10.0,
      boltAllowableAmbientMPa: 150,
    });
    assert.equal(underBolted.passesBoltAreaCheck, false);
    assert.ok(underBolted.boltAreaUtilization > 1.0);

    // Over-bolted soft EPDM gasket -> seating bolt load W = 0.5*(Am+Ab)*Sa exceeds 15 MPa crush limit
    const crushed = analyzeAsmeBoltedFlange({
      gasket: 'epdm-elastomer',
      gasketInnerDiameterMM: 100,
      gasketOuterDiameterMM: 120,
      boltCircleDiameterMM: 160,
      boltCount: 12,
      boltNominalDiameterMM: 20,
      singleBoltRootAreaMM2: 245,
      designPressureMPa: 0.5,
      boltAllowableAmbientMPa: 172,
    });
    assert.equal(crushed.passesBoltAreaCheck, true);
    assert.equal(crushed.passesGasketCrushCheck, false);
    assert.ok(crushed.gasketCrushSafetyFactor < 1.0);
  });
});
