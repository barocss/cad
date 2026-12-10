import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCompositeSteelDeckSdi } from '../dist/index.js';

describe('Wave 77-2: SDI C-2017 Composite Steel Metal Deck Slab (#2723)', () => {
  const baseDeck = {
    clearSpanM: 3.0,
    numberOfSpans: 2,
    deckRibHeightMm: 51,
    concreteCoverAboveFluteMm: 65,
    deckSteelAreaPerMMm2: 1150,
    deckBareInertiaPerMMm4: 4.8e5,
    deckYieldStrengthMpa: 275,
    concreteFcMpa: 28,
    concreteDensityKgPerM3: 2400,
    superimposedDeadLoadKpa: 1.5,
    liveLoadKpa: 3.8,
  };

  it('passes all SDI construction, flexure, shear-bond, and serviceability checks on a 3 m span', () => {
    const res = analyzeCompositeSteelDeckSdi(baseDeck);

    assert.equal(res.totalSlabDepthMm, 116);
    assert.ok(res.slabSelfWeightKpa > 1.8 && res.slabSelfWeightKpa < 2.6);
    assert.equal(res.meetsUnshoredDeflection, true);
    assert.ok(res.unshoredWetDeflectionMm < res.unshoredDeflectionLimitMm);
    assert.ok(res.flexuralUtilization > 0 && res.flexuralUtilization < 1.0);
    assert.ok(res.shearBondUtilization > 0 && res.shearBondUtilization < 1.0);
    assert.ok(res.uncrackedInertiaMm4PerM > res.crackedInertiaMm4PerM);
    assert.ok(
      Math.abs(
        res.averageDesignInertiaMm4PerM -
          0.5 * (res.crackedInertiaMm4PerM + res.uncrackedInertiaMm4PerM)
      ) < 1e-6
    );
    assert.equal(res.meetsLiveDeflection, true);
    assert.ok(res.fundamentalFrequencyHz > 8);
    assert.equal(res.allSdiChecksPass, true);
  });

  it('flags unshored wet deflection failure when span grows excessively or continuity is lost', () => {
    const singleSpan = analyzeCompositeSteelDeckSdi({
      ...baseDeck,
      numberOfSpans: 1,
    });
    const twoSpan = analyzeCompositeSteelDeckSdi({
      ...baseDeck,
      numberOfSpans: 2,
    });
    const overSpanned = analyzeCompositeSteelDeckSdi({
      ...baseDeck,
      clearSpanM: 4.8,
      numberOfSpans: 1,
    });

    // Single-span bare deck deflects more than 2-span continuous deck under wet concrete
    assert.ok(singleSpan.unshoredWetDeflectionMm > twoSpan.unshoredWetDeflectionMm * 2.0);
    assert.equal(overSpanned.meetsUnshoredDeflection, false);
    assert.equal(overSpanned.allSdiChecksPass, false);

    assert.throws(() =>
      analyzeCompositeSteelDeckSdi({ ...baseDeck, clearSpanM: 0 })
    );
  });
});
