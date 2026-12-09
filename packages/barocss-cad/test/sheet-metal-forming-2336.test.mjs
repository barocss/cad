import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SHEET_FORMING_MATERIALS,
  analyzeSheetBendSpringback,
  analyzeDeepDrawingCup,
} from '../dist/index.js';

describe('Wave 14 Item 1 (#2336) — Sheet-Metal Deep-Drawing, Blank Sizing, LDR & Bend Springback', () => {
  it('computes exact Gardiner plane-strain bend springback, overbend compensation, Datsko-Yang R_min, and air V-die tonnage', () => {
    // 1. DC04 mild steel: 2 mm sheet, Ri = 4 mm, 90 deg bend, 500 mm bend length
    const dc04 = analyzeSheetBendSpringback({
      material: 'dc04-mild-steel',
      thicknessMM: 2,
      insideRadiusMM: 4,
      targetBendAngleDeg: 90,
      bendLengthMM: 500,
    });
    const mat = SHEET_FORMING_MATERIALS['dc04-mild-steel'];
    const ePrime = mat.elasticModulusMPa / (1 - mat.poissonsRatio ** 2);
    const u = (mat.yieldStrengthMPa * (4 + 1)) / (ePrime * 2);
    const expectedKs = 4 * u ** 3 - 3 * u + 1;
    assert.ok(Math.abs(dc04.springbackFactorKs - expectedKs) < 1e-12);
    assert.ok(dc04.springbackAngleDeg > 0 && dc04.requiredOverbendAngleDeg > 90);
    assert.ok(dc04.unloadedInsideRadiusMM > 4);
    assert.ok(dc04.compensatedPunchRadiusMM < 4);
    assert.equal(dc04.passesMinBendRadius, true);
    assert.equal(dc04.purelyElasticWarning, false);

    // Exact V-die air bending force F = 1.33 * 310 * 500 * 4 / 16 = 51537.5 N
    const expectedF = (1.33 * mat.ultimateTensileMPa * 500 * 4) / 16;
    assert.ok(Math.abs(dc04.bendingForceN - expectedF) < 1e-9);

    // 2. High-strength Ti-6Al-4V has dramatically larger springback than mild DC04 steel at the same geometry
    const ti = analyzeSheetBendSpringback({
      material: 'ti6al4v-annealed',
      thicknessMM: 2,
      insideRadiusMM: 4,
      targetBendAngleDeg: 90,
      bendLengthMM: 500,
    });
    assert.ok(ti.springbackAngleDeg > dc04.springbackAngleDeg * 5);
    assert.ok(ti.minBendRadiusMM > dc04.minBendRadiusMM * 3);

    // 3. Tight inside radius on low-ductility 6061-T6 flags min-bend-radius failure
    const tightAl = analyzeSheetBendSpringback({
      material: 'al6061-t6',
      thicknessMM: 3,
      insideRadiusMM: 1.0,
      targetBendAngleDeg: 90,
      bendLengthMM: 200,
    });
    assert.equal(tightAl.passesMinBendRadius, false);
  });

  it('computes exact equal-area deep-drawing blank diameter, single-draw feasibility, multi-stage redraw schedule, and press forces', () => {
    // 1. Sharp-corner cup (rc = 0, no flange): exact formula D0 = sqrt(d^2 + 4*d*h)
    const sharp = analyzeDeepDrawingCup({
      material: 'dc04-mild-steel',
      cupDiameterMM: 100,
      cupHeightMM: 50,
      thicknessMM: 1.0,
      bottomCornerRadiusMM: 0,
    });
    const expectedD0 = Math.sqrt(100 * 100 + 4 * 100 * 50); // sqrt(30000) ~= 173.205
    assert.ok(Math.abs(sharp.blankDiameterMM - expectedD0) < 1e-9);
    assert.ok(Math.abs(sharp.totalDrawRatio - expectedD0 / 100) < 1e-9);
    assert.equal(sharp.feasibleInSingleDraw, true);
    assert.equal(sharp.stages.length, 1);
    assert.ok(sharp.maxPunchDrawForceN > 0);
    assert.ok(sharp.blankHolderForceN > 0);
    assert.ok(sharp.wallTearingSafetyFactor > 0.9);

    // 2. Rounded bottom corner reduces blank diameter vs sharp corner of same height; adding flange increases blank diameter
    const rounded = analyzeDeepDrawingCup({
      material: 'dc04-mild-steel',
      cupDiameterMM: 100,
      cupHeightMM: 50,
      thicknessMM: 1.0,
      bottomCornerRadiusMM: 10,
    });
    assert.ok(rounded.blankDiameterMM < sharp.blankDiameterMM);

    const flanged = analyzeDeepDrawingCup({
      material: 'dc04-mild-steel',
      cupDiameterMM: 100,
      cupHeightMM: 50,
      thicknessMM: 1.0,
      bottomCornerRadiusMM: 10,
      flangeDiameterMM: 130,
    });
    assert.ok(flanged.blankDiameterMM > rounded.blankDiameterMM);

    // 3. Tall narrow deep-drawn stainless cup (beta > 2.0) automatically schedules multi-stage redraws
    const tall = analyzeDeepDrawingCup({
      material: 'ss304-stainless',
      cupDiameterMM: 60,
      cupHeightMM: 110,
      thicknessMM: 1.2,
      bottomCornerRadiusMM: 6,
    });
    assert.equal(tall.feasibleInSingleDraw, false);
    assert.ok(tall.stages.length >= 2);
    assert.ok(Math.abs(tall.stages[0].inputDiameterMM - tall.blankDiameterMM) < 1e-9);
    assert.ok(Math.abs(tall.stages[tall.stages.length - 1].outputDiameterMM - 60) < 1e-9);
    assert.equal(tall.stages[1].annealRecommendedBeforeStage, true, 'high-n SS304 recommends inter-stage anneal');
    assert.ok(tall.totalPressTonnageMetricTonnes > 10);
  });
});
