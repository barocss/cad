import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateBioreactorOxygenTransfer } from '../dist/index.js';

describe('Wave 37 Item 4 (#2481) — Stirred-Tank Bioreactor Mixing & Oxygen Transfer kLa', () => {
  it('computes Rushton impeller ungassed/gassed power, Van t Riet kLa & OTR for 1000 L fermenter', () => {
    // 1.0 m diameter x 1.273 m liquid height (~1000 L) microbial fermenter, Rushton Di = 0.35 m, 300 rpm, 1 vvm (1000 L/min)
    const res = evaluateBioreactorOxygenTransfer({
      tankDiameterM: 1.0,
      liquidHeightM: 1.2732,
      impellerDiameterM: 0.35,
      impellerType: 'rushton-turbine',
      impellerCount: 2,
      agitationRpm: 300,
      spargeAirFlowLpm: 1000,
      cellOxygenDemandMgPerLh: 800,
    });

    assert.ok(Math.abs(res.liquidVolumeLiters - 1000) < 2);
    assert.ok(Math.abs(res.aerationRateVvm - 1.0) < 0.01);
    assert.ok(res.impellerReynolds > 5e5);
    assert.ok(res.gassedPowerW < res.ungassedPowerW);
    assert.ok(res.powerPerVolumeWPerM3 > 1500 && res.powerPerVolumeWPerM3 < 7000, `P/V=${res.powerPerVolumeWPerM3}`);
    // High-power dual-Rushton ionic microbial fermenter: Van't Riet kLa ~ 500-1100 h^-1
    assert.ok(res.klaPerHour > 500 && res.klaPerHour < 1100, `kLa=${res.klaPerHour}`);
    assert.equal(res.meetsOxygenDemand, true);
    assert.ok(res.kolmogorovScaleUm > 10 && res.kolmogorovScaleUm < 60);
  });

  it('shows gentle marine propeller produces larger Kolmogorov scale than high-shear Rushton turbine', () => {
    const common = {
      tankDiameterM: 0.6,
      liquidHeightM: 0.8,
      impellerDiameterM: 0.2,
      agitationRpm: 150,
      spargeAirFlowLpm: 50,
    };
    const rushton = evaluateBioreactorOxygenTransfer({ ...common, impellerType: 'rushton-turbine' });
    const marine = evaluateBioreactorOxygenTransfer({ ...common, impellerType: 'marine-propeller' });

    assert.ok(marine.ungassedPowerW < rushton.ungassedPowerW * 0.15);
    assert.ok(marine.kolmogorovScaleUm > rushton.kolmogorovScaleUm);
    assert.equal(marine.lowShearSafeForMammalianCells, true);
  });

  it('rejects impeller diameter >= tank diameter', () => {
    assert.throws(
      () =>
        evaluateBioreactorOxygenTransfer({
          tankDiameterM: 0.5,
          liquidHeightM: 0.8,
          impellerDiameterM: 0.55,
          impellerType: 'pitched-blade',
          agitationRpm: 200,
          spargeAirFlowLpm: 20,
        }),
      /tankDiameterM/,
    );
  });
});
