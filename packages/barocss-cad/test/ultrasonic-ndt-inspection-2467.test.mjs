import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateUltrasonicNdtProbe } from '../dist/index.js';

describe('Wave 35 Item 3 (#2467) — Ultrasonic NDT Weld Inspection & Snell Wedge Acoustics', () => {
  it('computes acrylic-on-steel critical angles, 60-deg shear wave beam, skip distance & 2nd-leg flaw depth', () => {
    // Acrylic (2730 m/s) -> Carbon steel (cL=5920, cS=3240):
    // 1st critical angle = asin(2730/5920) = 27.46 deg; 2nd critical = asin(2730/3240) = 57.41 deg
    // For 60-deg shear beam in steel: sin(theta_i) = (2730/3240)*sin(60 deg) -> theta_i = 46.87 deg
    const res = evaluateUltrasonicNdtProbe({
      frequencyMHz: 4.0,
      elementDiameterMM: 10,
      wedgeMaterial: 'acrylic-wedge',
      testMaterial: 'carbon-steel',
      wedgeIncidentAngleDeg: 46.87,
      plateThicknessMM: 20,
      flawSoundPathMM: 60, // half-skip path = 20 / cos(60) = 40 mm -> 60 mm is 2nd leg!
    });

    assert.ok(Math.abs(res.firstCriticalAngleDeg - 27.46) < 0.1);
    assert.ok(Math.abs(res.secondCriticalAngleDeg - 57.41) < 0.1);
    assert.equal(res.pureShearZone, true);
    assert.equal(res.activeWaveMode, 'shear');
    assert.ok(Math.abs(res.refractedShearAngleDeg - 60) < 0.1);
    // Half skip = 20 * tan(60) = 34.64 mm, full skip = 69.28 mm
    assert.ok(Math.abs(res.halfSkipSurfaceMM - 34.641) < 0.2);
    assert.ok(Math.abs(res.fullSkipSurfaceMM - 69.282) < 0.4);
    // Flaw at S = 60 mm: rawZ = 60*cos(60) = 30 mm -> 2nd leg, depth = 2*20 - 30 = 10 mm from top!
    assert.equal(res.flawLocation.legNumber, 2);
    assert.ok(Math.abs(res.flawLocation.depthFromTopMM - 10) < 0.15);
    assert.ok(Math.abs(res.flawLocation.surfaceDistanceMM - 51.96) < 0.2);
    // Near field N = 10^2 / (4 * (3240/4000)) = 30.86 mm
    assert.ok(Math.abs(res.nearFieldLengthMM - 30.86) < 0.2);
  });

  it('evaluates normal-incidence longitudinal probe and acoustic impedance reflection', () => {
    const straight = evaluateUltrasonicNdtProbe({
      frequencyMHz: 5.0,
      elementDiameterMM: 12,
      wedgeMaterial: 'acrylic-wedge',
      testMaterial: 'carbon-steel',
      wedgeIncidentAngleDeg: 0,
      plateThicknessMM: 50,
    });
    assert.equal(straight.activeWaveMode, 'longitudinal');
    assert.equal(straight.pureShearZone, false);
    // Z_acrylic ~ 3.22 MRayl, Z_steel ~ 46.47 MRayl -> R_I ~ ((46.47-3.22)/(46.47+3.22))^2 = 0.757
    assert.ok(Math.abs(straight.normalReflectionCoeffIntensity - 0.757) < 0.01);
    assert.ok(
      Math.abs(
        straight.normalReflectionCoeffIntensity + straight.normalTransmissionCoeffIntensity - 1,
      ) < 1e-12,
    );
  });

  it('detects surface-wave regime beyond 2nd critical angle', () => {
    const rayleigh = evaluateUltrasonicNdtProbe({
      frequencyMHz: 2.25,
      elementDiameterMM: 12,
      testMaterial: 'carbon-steel',
      wedgeIncidentAngleDeg: 65, // > 57.41 deg
      plateThicknessMM: 25,
    });
    assert.equal(rayleigh.activeWaveMode, 'surface-wave');
    assert.equal(rayleigh.refractedShearAngleDeg, null);
  });
});
