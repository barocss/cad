import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateMichaelisMentenRate,
  analyzeEnzymeMichaelisMenten,
} from '../dist/index.js';

describe('Wave 83-3: Michaelis-Menten Enzyme Kinetics, Inhibition & CSTR vs PFR Sizing (#2761)', () => {
  const baseReactor = {
    vMaxMolPerLMin: 0.05,
    kmMolPerL: 0.02,
    initialSubstrateMolPerL: 0.1,
    targetConversion: 0.9,
    volumetricFlowRateLPerMin: 20,
  };

  it('satisfies exact Michaelis-Menten half-max rate and proves V_CSTR > V_PFR for positive-order kinetics', () => {
    assert.ok(Math.abs(evaluateMichaelisMentenRate(0.02, 0.05, 0.02) - 0.025) < 1e-12);

    const res = analyzeEnzymeMichaelisMenten(baseReactor);

    const expectedTauPfr = (0.1 * 0.9 + 0.02 * Math.log(10)) / 0.05;
    assert.ok(Math.abs(res.batchOrPfrResidenceTimeMin - expectedTauPfr) < 1e-9);
    assert.ok(Math.abs(res.outletSubstrateMolPerL - 0.01) < 1e-12);
    assert.ok(res.cstrResidenceTimeMin > res.batchOrPfrResidenceTimeMin * 1.5);
    assert.ok(res.cstrReactorVolumeL > res.pfrReactorVolumeL * 1.5);
    assert.ok(res.cstrToPfrVolumeRatio > 1.5);
  });

  it('accurately models competitive, uncompetitive, and non-competitive enzyme inhibition', () => {
    const uninhibited = analyzeEnzymeMichaelisMenten(baseReactor);
    const competitive = analyzeEnzymeMichaelisMenten({
      ...baseReactor,
      inhibitionMode: 'competitive',
      inhibitorConcMolPerL: 0.04,
      inhibitionConstantKiMolPerL: 0.02, // alpha_I = 3
    });
    const uncompetitive = analyzeEnzymeMichaelisMenten({
      ...baseReactor,
      inhibitionMode: 'uncompetitive',
      inhibitorConcMolPerL: 0.04,
      inhibitionConstantKiMolPerL: 0.02,
    });
    const nonCompetitive = analyzeEnzymeMichaelisMenten({
      ...baseReactor,
      inhibitionMode: 'non_competitive',
      inhibitorConcMolPerL: 0.04,
      inhibitionConstantKiMolPerL: 0.02,
    });

    assert.ok(Math.abs(competitive.apparentKmMolPerL - 0.06) < 1e-9);
    assert.ok(Math.abs(competitive.apparentVmaxMolPerLMin - 0.05) < 1e-9);
    assert.ok(Math.abs(uncompetitive.apparentKmMolPerL - 0.02 / 3) < 1e-9);
    assert.ok(Math.abs(uncompetitive.apparentVmaxMolPerLMin - 0.05 / 3) < 1e-9);
    assert.ok(Math.abs(nonCompetitive.apparentKmMolPerL - 0.02) < 1e-9);
    assert.ok(Math.abs(nonCompetitive.apparentVmaxMolPerLMin - 0.05 / 3) < 1e-9);

    // Non-competitive inhibition triples required PFR residence time exactly
    assert.ok(
      Math.abs(nonCompetitive.batchOrPfrResidenceTimeMin - 3 * uninhibited.batchOrPfrResidenceTimeMin) < 1e-9
    );
    assert.ok(competitive.batchOrPfrResidenceTimeMin > uninhibited.batchOrPfrResidenceTimeMin);

    assert.throws(() =>
      analyzeEnzymeMichaelisMenten({ ...baseReactor, targetConversion: 1.0 })
    );
  });
});
