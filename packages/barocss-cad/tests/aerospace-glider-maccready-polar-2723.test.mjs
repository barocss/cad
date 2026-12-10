import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateQuadraticSinkPolar,
  analyzeGliderMacCready,
} from '../dist/index.js';

describe('Wave 77-1: Aerospace Glider MacCready Speed-to-Fly & Sink Polar (#2723)', () => {
  // Representative 18 m competition sailplane dry polar (~48:1 L/D around 30 m/s)
  const basePolar = {
    polarA: 0.00185,
    polarB: -0.088,
    polarC: 1.65,
    referenceWingLoadingKgPerM2: 35,
  };

  it('computes exact min-sink, best-glide L/D, and MacCready speed-to-fly in still air', () => {
    const mc0 = analyzeGliderMacCready({
      ...basePolar,
      macCreadyClimbRateMPerS: 0,
    });
    const mc2 = analyzeGliderMacCready({
      ...basePolar,
      macCreadyClimbRateMPerS: 2.0,
    });

    // At MC = 0 in still air, optimal speed-to-fly equals best glide speed sqrt(c/a)
    const expectedBestV = Math.sqrt(basePolar.polarC / basePolar.polarA);
    assert.ok(Math.abs(mc0.bestGlideSpeedMPerS - expectedBestV) < 1e-9);
    assert.ok(Math.abs(mc0.optimalSpeedToFlyMPerS - mc0.bestGlideSpeedMPerS) < 1e-9);
    assert.ok(mc0.minSinkSpeedMPerS < mc0.bestGlideSpeedMPerS);
    assert.ok(mc0.maxGlideRatioLD > 35 && mc0.maxGlideRatioLD < 60);

    // Direct quadratic polar evaluation matches internal sink at V_MC
    const wDirect = evaluateQuadraticSinkPolar(
      mc2.optimalSpeedToFlyMPerS,
      mc2.scaledPolarA,
      mc2.scaledPolarB,
      mc2.scaledPolarC
    );
    assert.ok(Math.abs(wDirect - mc2.gliderSinkAtVmcMPerS) < 1e-9);

    // Higher MacCready thermal strength demands faster inter-thermal cruise and higher V_xc
    assert.ok(mc2.optimalSpeedToFlyMPerS > mc0.optimalSpeedToFlyMPerS);
    assert.ok(mc2.crossCountrySpeedKph > 75 && mc2.crossCountrySpeedKph < 150);
    assert.ok(mc2.thermalTimeFraction > 0 && mc2.thermalTimeFraction < 1);
  });

  it('scales wing loading with water ballast and responds physically to headwind and airmass sink', () => {
    const dry = analyzeGliderMacCready({
      ...basePolar,
      actualWingLoadingKgPerM2: 35,
      macCreadyClimbRateMPerS: 2.5,
    });
    const ballasted = analyzeGliderMacCready({
      ...basePolar,
      actualWingLoadingKgPerM2: 52.5,
      macCreadyClimbRateMPerS: 2.5,
    });
    const headwindSink = analyzeGliderMacCready({
      ...basePolar,
      actualWingLoadingKgPerM2: 35,
      macCreadyClimbRateMPerS: 2.5,
      headwindSpeedMPerS: 6.0,
      airmassSinkRateMPerS: 1.0,
    });

    // Water ballast preserves peak L/D while shifting polar speed right by sqrt(W2/W1)
    assert.ok(Math.abs(ballasted.maxGlideRatioLD - dry.maxGlideRatioLD) < 1e-9);
    assert.ok(ballasted.bestGlideSpeedMPerS > dry.bestGlideSpeedMPerS);
    assert.ok(ballasted.crossCountrySpeedMPerS > dry.crossCountrySpeedMPerS);

    // Flying into headwind + sinking air increases optimal airspeed but lowers V_xc and ground L/D
    assert.ok(headwindSink.optimalSpeedToFlyMPerS > dry.optimalSpeedToFlyMPerS);
    assert.ok(headwindSink.crossCountrySpeedMPerS < dry.crossCountrySpeedMPerS);
    assert.ok(headwindSink.effectiveGroundGlideRatio < dry.effectiveGroundGlideRatio);

    assert.throws(() =>
      analyzeGliderMacCready({ ...basePolar, polarA: -0.001, macCreadyClimbRateMPerS: 1 })
    );
  });
});
