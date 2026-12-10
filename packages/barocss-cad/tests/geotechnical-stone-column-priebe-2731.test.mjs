import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStoneColumnPriebe } from '../dist/index.js';

describe('Wave 78-2: Geotechnical Priebe (1995) Vibro-Replacement Stone Columns (#2731)', () => {
  it('reproduces Priebe (1995) chart benchmark n_0 ~ 2.18 at A/Ac = 5, phi_c = 40 deg', () => {
    // Choose square grid spacing s so that A / A_c = 5 => s = d_c * sqrt(5 * pi / 4)
    const dc = 1.0;
    const sSquare = dc * Math.sqrt((5 * Math.PI) / 4);
    const res = analyzeStoneColumnPriebe({
      columnDiameterM: dc,
      columnSpacingM: sSquare,
      gridPattern: 'square',
      columnFrictionAngleDeg: 40,
      soilPoissonRatio: 1 / 3,
      modularRatioDcToDs: 20,
      soilConstrainedModulusMpa: 3.0,
      compressibleLayerThicknessM: 8.0,
      appliedBearingPressureKpa: 100,
      soilUndrainedShearStrengthKpa: 35,
    });

    assert.ok(Math.abs(res.inverseAreaRatio - 5.0) < 1e-6);
    assert.ok(Math.abs(res.basicImprovementFactorN0 - 2.18) < 0.02);
    assert.ok(res.correctedImprovementFactorN1 < res.basicImprovementFactorN0);
    assert.ok(res.correctedImprovementFactorN1 > 1.5);
    assert.ok(res.designImprovementFactorN2 >= res.correctedImprovementFactorN1);
    assert.ok(res.treatedSettlementMm < res.untreatedSettlementMm * 0.6);
    assert.ok(res.settlementReductionPercent > 40);
    assert.ok(res.columnBulgingUltimateKpa > 600);
    assert.equal(res.meetsBearingCapacity, true);
  });

  it('improves settlement reduction with tighter spacing / triangular grid and catches bearing overload', () => {
    const looseSquare = analyzeStoneColumnPriebe({
      columnDiameterM: 0.9,
      columnSpacingM: 2.4,
      gridPattern: 'square',
      columnFrictionAngleDeg: 40,
      soilConstrainedModulusMpa: 2.5,
      compressibleLayerThicknessM: 10,
      appliedBearingPressureKpa: 100,
      soilUndrainedShearStrengthKpa: 25,
    });
    const tightTri = analyzeStoneColumnPriebe({
      columnDiameterM: 0.9,
      columnSpacingM: 1.8,
      gridPattern: 'triangular',
      columnFrictionAngleDeg: 42,
      soilConstrainedModulusMpa: 2.5,
      compressibleLayerThicknessM: 10,
      appliedBearingPressureKpa: 100,
      soilUndrainedShearStrengthKpa: 25,
    });
    const overloaded = analyzeStoneColumnPriebe({
      columnDiameterM: 0.8,
      columnSpacingM: 2.5,
      gridPattern: 'square',
      columnFrictionAngleDeg: 38,
      soilConstrainedModulusMpa: 2.0,
      compressibleLayerThicknessM: 10,
      appliedBearingPressureKpa: 300,
      soilUndrainedShearStrengthKpa: 15,
    });

    assert.ok(tightTri.areaReplacementRatio > looseSquare.areaReplacementRatio);
    assert.ok(tightTri.designImprovementFactorN2 > looseSquare.designImprovementFactorN2);
    assert.ok(tightTri.treatedSettlementMm < looseSquare.treatedSettlementMm);
    assert.equal(overloaded.meetsBearingCapacity, false);

    assert.throws(() =>
      analyzeStoneColumnPriebe({
        columnDiameterM: 1.0,
        columnSpacingM: 0.9,
        columnFrictionAngleDeg: 40,
        soilConstrainedModulusMpa: 3,
        compressibleLayerThicknessM: 5,
        appliedBearingPressureKpa: 100,
        soilUndrainedShearStrengthKpa: 30,
      })
    );
  });
});
