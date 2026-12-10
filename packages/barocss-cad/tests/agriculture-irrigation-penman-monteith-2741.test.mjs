import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeIrrigationPenmanMonteith } from '../dist/index.js';

describe('Wave 80-2: FAO-56 Penman-Monteith Evapotranspiration & Irrigation Sizing (#2741)', () => {
  it('reproduces FAO-56 Penman-Monteith daily ET_0 and field irrigation pump sizing', () => {
    const res = analyzeIrrigationPenmanMonteith({
      meanTempC: 25,
      relativeHumidityPercent: 55,
      windSpeed2mMPerS: 2.0,
      netRadiationMjPerM2Day: 15.0,
      elevationM: 100,
      cropCoefficientKc: 1.15,
      effectiveRainfallMmPerDay: 1.0,
      irrigatedAreaHa: 50,
      applicationEfficiency: 0.85,
      pumpingHoursPerDay: 16,
    });

    assert.ok(res.atmosphericPressureKpa > 99 && res.atmosphericPressureKpa < 101);
    assert.ok(res.saturationVaporPressureKpa > 3.1 && res.saturationVaporPressureKpa < 3.25);
    assert.ok(res.vaporPressureDeficitKpa > 1.3 && res.vaporPressureDeficitKpa < 1.5);
    assert.ok(res.referenceEt0MmPerDay > 4.5 && res.referenceEt0MmPerDay < 6.5);
    assert.ok(Math.abs(res.cropEtcMmPerDay - 1.15 * res.referenceEt0MmPerDay) < 1e-9);
    assert.ok(res.grossIrrigationDepthMmPerDay > res.netIrrigationDepthMmPerDay);
    assert.ok(res.dailyWaterVolumeM3PerDay > 2000);
    assert.ok(res.requiredPumpFlowLPerS > 35 && res.requiredPumpFlowLPerS < 90);
  });

  it('increases ET_0 under hotter/drier/windier weather and zeros irrigation when rainfall exceeds ET_c', () => {
    const mild = analyzeIrrigationPenmanMonteith({
      meanTempC: 18,
      relativeHumidityPercent: 75,
      windSpeed2mMPerS: 1.2,
      netRadiationMjPerM2Day: 11,
    });
    const arid = analyzeIrrigationPenmanMonteith({
      meanTempC: 35,
      relativeHumidityPercent: 25,
      windSpeed2mMPerS: 4.0,
      netRadiationMjPerM2Day: 19,
    });
    const rainy = analyzeIrrigationPenmanMonteith({
      meanTempC: 20,
      relativeHumidityPercent: 80,
      windSpeed2mMPerS: 1.5,
      netRadiationMjPerM2Day: 10,
      effectiveRainfallMmPerDay: 15,
    });

    assert.ok(arid.referenceEt0MmPerDay > mild.referenceEt0MmPerDay * 2.0);
    assert.equal(rainy.netIrrigationDepthMmPerDay, 0);
    assert.equal(rainy.requiredPumpFlowLPerS, 0);

    assert.throws(() =>
      analyzeIrrigationPenmanMonteith({
        meanTempC: 25,
        relativeHumidityPercent: 120,
        windSpeed2mMPerS: 2,
        netRadiationMjPerM2Day: 15,
      })
    );
  });
});
