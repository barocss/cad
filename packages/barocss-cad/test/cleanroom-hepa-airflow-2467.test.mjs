import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  iso14644MaxParticleCount,
  evaluateCleanroomHepaAirflow,
} from '../dist/index.js';

describe('Wave 35 Item 4 (#2467) — ISO 14644-1 Cleanroom & HEPA Airflow Sizing', () => {
  it('matches ISO 14644-1 particle concentration limits for Class 5 (3520) and Class 7 (352000) at 0.5 um', () => {
    const c5 = iso14644MaxParticleCount(5, 0.5);
    const c7 = iso14644MaxParticleCount(7, 0.5);
    // ISO 14644-1 Table 1: Class 5 @ 0.5 um = 3520 /m^3, Class 7 @ 0.5 um = 352,000 /m^3
    assert.ok(Math.abs(c5 - 3520) < 20, `c5=${c5}`);
    assert.ok(Math.abs(c7 - 352000) < 2000, `c7=${c7}`);
  });

  it('sizes an ISO Class 7 semiconductor/pharma cleanroom with pressurization leakage & HEPA count', () => {
    // 10 m x 8 m x 3 m (240 m^3) ISO Class 7 cleanroom, 50 ACH, 15 Pa positive pressure
    const res = evaluateCleanroomHepaAirflow({
      isoClass: 7,
      lengthM: 10,
      widthM: 8,
      heightM: 3,
      airChangesPerHour: 50,
      differentialPressurePa: 15,
      crackLeakageAreaM2: 0.04,
      processExhaustM3PerH: 800,
    });

    assert.equal(res.roomVolumeM3, 240);
    assert.equal(res.supplyAirflowM3PerH, 12000);
    assert.ok(res.crackLeakageM3PerH > 400 && res.crackLeakageM3PerH < 550, `leak=${res.crackLeakageM3PerH}`);
    assert.ok(res.requiredMakeupAirM3PerH > 1200);
    assert.ok(res.recirculationRatioPct > 85 && res.recirculationRatioPct < 92);
    // 12000 m^3/h = 3.333 m^3/s; at 0.7442 m^2 * 0.45 m/s = 0.3349 m^3/s per 2x4 HEPA -> 10 filters
    assert.equal(res.requiredHepaFilterCount, 10);
    assert.equal(res.meetsCeilingCoverageLimit, true);
    // 100:1 recovery time at 50 ACH = ln(100)/50 * 60 = 5.526 min
    assert.ok(Math.abs(res.recoveryTime100To1Min - 5.526) < 0.02);
    assert.ok(res.fanElectricalPowerKW > 2.5 && res.fanElectricalPowerKW < 4.0);
  });

  it('requires far higher ceiling HEPA coverage for ISO Class 5 than ISO Class 7', () => {
    const iso5 = evaluateCleanroomHepaAirflow({ isoClass: 5, lengthM: 10, widthM: 8, heightM: 3 });
    const iso7 = evaluateCleanroomHepaAirflow({ isoClass: 7, lengthM: 10, widthM: 8, heightM: 3 });
    assert.ok(iso5.ceilingCoveragePct > iso7.ceilingCoveragePct * 5);
    assert.ok(iso5.recoveryTime100To1Min < iso7.recoveryTime100To1Min / 5);
  });
});
