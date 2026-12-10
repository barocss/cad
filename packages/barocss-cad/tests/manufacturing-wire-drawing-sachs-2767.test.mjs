import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeWireDrawingSachs } from '../dist/index.js';

describe('Wave 84-2: Metal Forming Axisymmetric Wire Drawing Sachs Mechanics (#2767)', () => {
  const basePass = {
    entryDiameterMm: 4.0,
    exitDiameterMm: 3.4, // ~27.75% area reduction
    dieSemiAngleDeg: 8.0,
    frictionCoeffMu: 0.08,
    meanFlowStressMpa: 320,
    exitYieldStrengthMpa: 380,
    exitWireSpeedMPerS: 8.0,
  };

  it('computes Sachs slab + redundant shear stress, optimal die angle, drawing force, and capstan power', () => {
    const res = analyzeWireDrawingSachs(basePass);

    assert.ok(res.areaReductionPercent > 27 && res.areaReductionPercent < 28.5);
    assert.ok(res.totalDrawingStressMpa > res.idealDrawingStressMpa);
    assert.ok(res.totalDrawingStressMpa < basePass.exitYieldStrengthMpa);
    assert.equal(res.isPassFeasible, true);
    assert.ok(res.optimalDieSemiAngleDeg > 5 && res.optimalDieSemiAngleDeg < 13);
    assert.ok(res.minDrawingStressAtOptAngleMpa <= res.totalDrawingStressMpa + 1e-6);
    assert.ok(res.maxSinglePassReductionFraction > 0.35 && res.maxSinglePassReductionFraction < 0.7);
    assert.ok(res.drawingForceKn > 1.5 && res.drawingForceKn < 3.5);
    assert.ok(Math.abs(res.capstanPowerKw - res.drawingForceKn * 8.0) < 1e-9);
  });

  it('proves optimal die angle minimizes stress vs overly shallow or steep dies and catches wire breakage', () => {
    const shallowDie = analyzeWireDrawingSachs({ ...basePass, dieSemiAngleDeg: 2.0 });
    const optSearch = analyzeWireDrawingSachs(basePass);
    const steepDie = analyzeWireDrawingSachs({ ...basePass, dieSemiAngleDeg: 24.0 });
    const excessivePass = analyzeWireDrawingSachs({
      ...basePass,
      exitDiameterMm: 2.0, // 75% reduction in one pass -> wire breaks!
    });

    assert.ok(optSearch.minDrawingStressAtOptAngleMpa < shallowDie.totalDrawingStressMpa);
    assert.ok(optSearch.minDrawingStressAtOptAngleMpa < steepDie.totalDrawingStressMpa);
    assert.equal(excessivePass.isPassFeasible, false);
    assert.ok(excessivePass.drawingStressRatio > 1.0);

    assert.throws(() =>
      analyzeWireDrawingSachs({ ...basePass, exitDiameterMm: 4.5 })
    );
  });
});
