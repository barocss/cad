import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAluminumColumnAdm } from '../dist/index.js';

describe('Wave 82-1: Aluminum Association ADM Structural Aluminum Column (#2754)', () => {
  it('matches ADM Table B.4.2 buckling constants for 6061-T6 and captures Euler vs inelastic regimes', () => {
    const inelastic = analyzeAluminumColumnAdm({
      alloy: '6061-T6',
      grossAreaMm2: 2400,
      radiusOfGyrationMm: 45,
      unbracedLengthM: 2.0, // lambda = 44.4 < C_c ~ 65.8
      factoredAxialLoadKn: 300,
    });
    const slender = analyzeAluminumColumnAdm({
      alloy: '6061-T6',
      grossAreaMm2: 2400,
      radiusOfGyrationMm: 30,
      unbracedLengthM: 3.0, // lambda = 100 > C_c ~ 65.8
      factoredAxialLoadKn: 100,
    });

    assert.ok(Math.abs(inelastic.slendernessLimitCc - 65.8) < 0.8);
    assert.equal(inelastic.governingRegime, 'inelastic_buckling');
    assert.equal(inelastic.isAdequate, true);

    assert.equal(slender.governingRegime, 'elastic_euler_buckling');
    const expectedEulerMpa = (Math.PI * Math.PI * 69600) / (100 * 100);
    assert.ok(Math.abs(slender.nominalCriticalStressMpa - expectedEulerMpa) < 1e-6);
    assert.ok(slender.designAxialCapacityKn < inelastic.designAxialCapacityKn);
  });

  it('captures severe weld HAZ softening in 6061-T6 vs moderate HAZ retention in 5083-H116', () => {
    const unwelded6061 = analyzeAluminumColumnAdm({
      alloy: '6061-T6',
      grossAreaMm2: 2000,
      radiusOfGyrationMm: 50,
      unbracedLengthM: 1.5,
      weldCondition: 'unwelded',
      factoredAxialLoadKn: 250,
    });
    const welded6061 = analyzeAluminumColumnAdm({
      alloy: '6061-T6',
      grossAreaMm2: 2000,
      radiusOfGyrationMm: 50,
      unbracedLengthM: 1.5,
      weldCondition: 'welded_interior_or_full',
      factoredAxialLoadKn: 250,
    });
    const welded5083 = analyzeAluminumColumnAdm({
      alloy: '5083-H116',
      grossAreaMm2: 2000,
      radiusOfGyrationMm: 50,
      unbracedLengthM: 1.5,
      weldCondition: 'welded_interior_or_full',
      factoredAxialLoadKn: 250,
    });

    // Welding drops 6061-T6 column capacity by > 50%, whereas marine 5083-H116 retains much higher welded strength
    assert.ok(welded6061.designAxialCapacityKn < unwelded6061.designAxialCapacityKn * 0.55);
    assert.equal(welded6061.isAdequate, false);
    assert.ok(welded5083.designAxialCapacityKn > welded6061.designAxialCapacityKn * 1.4);

    assert.throws(() =>
      analyzeAluminumColumnAdm({
        alloy: '6063-T6',
        grossAreaMm2: -100,
        radiusOfGyrationMm: 40,
        unbracedLengthM: 2,
        factoredAxialLoadKn: 50,
      })
    );
  });
});
