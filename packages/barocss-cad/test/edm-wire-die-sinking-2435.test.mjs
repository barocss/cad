import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWireEdmPass, evaluateDieSinkerEdm } from '../dist/index.js';

describe('Wave 30 Item 3 (#2435) — Wire EDM & Die-Sinking EDM Process Planner', () => {
  it('computes roughing vs skim-pass kerf, feedrate, Ra, and 4-axis UV taper geometry', () => {
    const rough = evaluateWireEdmPass({
      material: 'tool-steel',
      workpieceThicknessMM: 50,
      wireDiameterMM: 0.25,
      peakCurrentA: 12,
      pulseOnUs: 6,
      pulseOffUs: 18,
      gapVoltageV: 60,
      profileLengthMM: 120,
      wireTensionN: 12,
      taperAngleDeg: 10,
      upperGuideZMM: 65,
      lowerGuideZMM: -15,
    });

    const skim = evaluateWireEdmPass({
      material: 'tool-steel',
      workpieceThicknessMM: 50,
      wireDiameterMM: 0.25,
      peakCurrentA: 3,
      pulseOnUs: 1,
      pulseOffUs: 15,
      gapVoltageV: 60,
      profileLengthMM: 120,
      wireTensionN: 12,
    });

    assert.ok(Math.abs(rough.dutyFactor - 0.25) < 1e-9);
    assert.ok(rough.kerfWidthMM > 0.28 && rough.kerfWidthMM < 0.36, `kerf=${rough.kerfWidthMM}`);
    assert.ok(Math.abs(rough.toolpathOffsetMM - rough.kerfWidthMM / 2) < 1e-9);
    assert.ok(rough.estimatedRaUm > 2.0 && rough.estimatedRaUm < 3.5);
    assert.ok(skim.estimatedRaUm < 1.0 && skim.estimatedRaUm < rough.estimatedRaUm);
    assert.ok(skim.sparkGapMM < rough.sparkGapMM);
    assert.equal(rough.wireBreakRisk, false);

    // 4-axis UV taper at 10 deg across 80 mm guide span: 80 * tan(10 deg) = 14.106 mm
    const expectedSpan = 80 * Math.tan((10 * Math.PI) / 180);
    assert.ok(Math.abs(rough.totalUvSpanMM - expectedSpan) < 1e-6);
    assert.ok(rough.upperGuideUvShiftMM > 0 && rough.lowerGuideUvShiftMM < 0);
  });

  it('flags wire breakage risk on excessive wire tension with thin wire', () => {
    const overloaded = evaluateWireEdmPass({
      material: 'carbide',
      workpieceThicknessMM: 40,
      wireDiameterMM: 0.1,
      peakCurrentA: 10,
      pulseOnUs: 5,
      pulseOffUs: 10,
      profileLengthMM: 50,
      wireTensionN: 6, // 764 MPa on 0.1 mm wire
    });
    assert.equal(overloaded.wireBreakRisk, true);
    assert.ok(overloaded.wireSafetyFactor < 1.5);
  });

  it('evaluates die-sinking EDM burn time and electrode wear volume', () => {
    const sinker = evaluateDieSinkerEdm({
      material: 'aluminum',
      cavityVolumeMM3: 2500,
      peakCurrentA: 25,
      pulseOnUs: 40,
      pulseOffUs: 20,
      electrodeWearRatioPct: 2.0,
    });
    assert.ok(sinker.volumetricMrrMM3PerMin > 1000);
    assert.ok(Math.abs(sinker.electrodeWearVolumeMM3 - 50) < 1e-9);
    assert.ok(sinker.estimatedBurnTimeMin > 0 && sinker.estimatedBurnTimeMin < 5);
  });
});
