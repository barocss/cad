import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ndsLoadDurationFactor,
  computeNdsBeamStabilityCL,
  computeNdsColumnStabilityCP,
  analyzeTimberMemberNds,
} from '../dist/index.js';

const DF_GLULAM_24F = {
  name: 'Douglas Fir Glulam 24F-V4',
  productKind: 'glulam',
  fbMPa: 16.5,
  fvMPa: 1.83,
  fcMPa: 11.4,
  fcPerpMPa: 4.48,
  eMPa: 12400,
  eMinMPa: 6410,
  glulamVolumeExponentX: 10,
};

test('NDS 2018 glulam beam adjustment factors (CD, CV, CL), flexural/shear/bearing & creep deflection', () => {
  assert.equal(ndsLoadDurationFactor('two-month-snow'), 1.15);
  assert.equal(ndsLoadDurationFactor('ten-minute-wind-seismic'), 1.6);

  // 130 mm x 450 mm Douglas Fir glulam beam spanning 7.0 m, continuously braced top edge (lu = 0)
  const braced = analyzeTimberMemberNds({
    material: DF_GLULAM_24F,
    widthBMM: 130,
    depthDMM: 450,
    spanM: 7.0,
    unbracedLengthM: 0,
    loadDuration: 'two-month-snow',
    deadLoadKNPerM: 3.0,
    liveLoadKNPerM: 6.0,
    bearingLengthMM: 120,
  });

  assert.equal(braced.loadDurationCD, 1.15);
  assert.equal(braced.beamStabilityCL, 1.0);
  // Large glulam beam volume factor C_V < 1.0
  assert.ok(braced.volumeFactorCV > 0.85 && braced.volumeFactorCV < 1.0);
  assert.ok(braced.maxMomentKNM > 54 && braced.maxMomentKNM < 56); // 9 * 49 / 8 = 55.125 kN*m
  assert.ok(braced.bendingUtilization < 0.8);
  assert.ok(braced.shearUtilization < 0.5);
  assert.ok(braced.liveDeflectionRatio > 360);
  assert.equal(braced.overallCompliant, true);

  // Removing lateral bracing (unbraced full 7.0 m span) gives exact NDS C_L ≈ 0.878 < C_V ≈ 0.909
  const unbraced = analyzeTimberMemberNds({
    material: DF_GLULAM_24F,
    widthBMM: 130,
    depthDMM: 450,
    spanM: 7.0,
    unbracedLengthM: 7.0,
    loadDuration: 'two-month-snow',
    deadLoadKNPerM: 3.0,
    liveLoadKNPerM: 6.0,
    bearingLengthMM: 120,
  });
  assert.ok(unbraced.beamStabilityCL > 0.80 && unbraced.beamStabilityCL < 0.90);
  assert.ok(unbraced.bendingUtilization > braced.bendingUtilization);

  // Narrow slender unbraced beam (80 mm x 450 mm, lu = 7.0 m) experiences severe LTB reduction
  const clSlender = computeNdsBeamStabilityCL(80, 450, 7.0, 18.975, 6410);
  assert.ok(clSlender > 0.35 && clSlender < 0.55);
});

test('NDS 2018 Ylinen column stability C_P and combined axial-flexural interaction', () => {
  const cpShort = computeNdsColumnStabilityCP(140, 1.2, 11.4, 6410, 'sawn-lumber');
  const cpSlender = computeNdsColumnStabilityCP(140, 4.5, 11.4, 6410, 'sawn-lumber');
  assert.ok(cpShort > 0.9);
  assert.ok(cpSlender < 0.45 && cpSlender > 0.15);

  const clBraced = computeNdsBeamStabilityCL(130, 450, 0, 16.5, 6410);
  assert.equal(clBraced, 1.0);

  const beamCol = analyzeTimberMemberNds({
    material: DF_GLULAM_24F,
    widthBMM: 175,
    depthDMM: 300,
    spanM: 4.0,
    unbracedLengthM: 0,
    columnEffectiveLengthM: 4.0,
    loadDuration: 'ten-year',
    deadLoadKNPerM: 2.0,
    liveLoadKNPerM: 3.0,
    axialCompressionKN: 180,
  });
  assert.ok(beamCol.columnStabilityCP > 0.5 && beamCol.columnStabilityCP < 0.95);
  assert.ok(beamCol.combinedInteractionRatio > beamCol.bendingUtilization);
  assert.equal(beamCol.strengthCompliant, true);
});
