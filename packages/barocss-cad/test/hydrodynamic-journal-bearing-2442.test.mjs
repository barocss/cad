import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHydrodynamicJournalBearing } from '../dist/index.js';

describe('Wave 31 Item 4 (#2442) — Raimondi-Boyd Finite-Length Hydrodynamic Journal Bearing', () => {
  it('reproduces Shigley Table 12-1 benchmark at L/D = 0.5 and S = 0.319 (eps = 0.60)', () => {
    // d = 60 mm, l = 30 mm (L/D = 0.5), c = 0.03 mm (r/c = 1000), W = 3200 N, N = 1800 rpm (30 rev/s)
    // P = 3200 / (0.03 * 0.06) = 1.7778 MPa, S = 1000^2 * 0.0189 * 30 / 1.7778e6 = 0.31894
    const res = evaluateHydrodynamicJournalBearing({
      journalDiameterMM: 60,
      bearingLengthMM: 30,
      radialClearanceMM: 0.03,
      radialLoadN: 3200,
      speedRpm: 1800,
      viscosityPaS: 0.0189,
      inletTempC: 45,
      compositeRoughnessUm: 1.5,
    });

    assert.ok(Math.abs(res.lengthToDiameterRatio - 0.5) < 1e-9);
    assert.ok(Math.abs(res.sommerfeldNumber - 0.31894) < 0.002, `S=${res.sommerfeldNumber}`);
    assert.ok(Math.abs(res.eccentricityRatio - 0.60) < 0.005, `eps=${res.eccentricityRatio}`);
    assert.ok(Math.abs(res.minFilmThicknessUm - 12.0) < 0.2, `h0=${res.minFilmThicknessUm}`);
    assert.ok(Math.abs(res.frictionVariable - 8.10) < 0.1, `fRC=${res.frictionVariable}`);
    assert.ok(Math.abs(res.sideLeakageRatio - 0.730) < 0.01);
    assert.ok(Math.abs(res.attitudeAngleDeg - 48.14) < 0.5);
    assert.ok(res.filmThicknessLambda > 7.5);
    assert.equal(res.hydrodynamicRegime, true);
    assert.ok(res.oilTempRiseC > 5 && res.oilTempRiseC < 35, `dT=${res.oilTempRiseC}`);
  });

  it('shows higher radial load reduces Sommerfeld number and minimum film thickness', () => {
    const light = evaluateHydrodynamicJournalBearing({
      journalDiameterMM: 50,
      bearingLengthMM: 50,
      radialClearanceMM: 0.025,
      radialLoadN: 2000,
      speedRpm: 1500,
      viscosityPaS: 0.02,
      compositeRoughnessUm: 1.0,
    });
    const heavy = evaluateHydrodynamicJournalBearing({
      journalDiameterMM: 50,
      bearingLengthMM: 50,
      radialClearanceMM: 0.025,
      radialLoadN: 15000,
      speedRpm: 1500,
      viscosityPaS: 0.02,
      compositeRoughnessUm: 1.0,
    });

    assert.ok(heavy.sommerfeldNumber < light.sommerfeldNumber);
    assert.ok(heavy.eccentricityRatio > light.eccentricityRatio);
    assert.ok(heavy.minFilmThicknessUm < light.minFilmThicknessUm);
    assert.ok(heavy.maxFilmPressureMPa > light.maxFilmPressureMPa);
  });

  it('rejects non-positive geometry, speed, load, or viscosity', () => {
    assert.throws(
      () =>
        evaluateHydrodynamicJournalBearing({
          journalDiameterMM: 50,
          bearingLengthMM: 50,
          radialClearanceMM: 0,
          radialLoadN: 2000,
          speedRpm: 1500,
          viscosityPaS: 0.02,
        }),
      /positive/i,
    );
  });
});
