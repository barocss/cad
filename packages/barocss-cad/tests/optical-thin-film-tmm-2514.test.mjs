import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateThinFilmStack,
  buildBraggMirrorStack,
  sweepThinFilmSpectrum,
} from '../dist/index.js';

test('Fresnel bare glass, Brewster angle zero TM reflection, and exact ideal quarter-wave AR coating', () => {
  // Bare air (n=1.0) -> BK7 glass (n=1.52) at normal incidence: R = ((1 - 1.52)/(1 + 1.52))^2 = 0.04258
  const bare = evaluateThinFilmStack({
    incidentIndex: 1.0,
    substrateIndex: 1.52,
    layers: [],
    wavelengthNm: 550,
    incidenceAngleDeg: 0,
  });
  const expectedBareR = Math.pow((1.0 - 1.52) / (1.0 + 1.52), 2);
  assert.ok(Math.abs(bare.reflectanceUnpolarized - expectedBareR) < 1e-12);
  assert.ok(Math.abs(bare.reflectanceTE + bare.transmittanceTE - 1.0) < 1e-12);

  // At Brewster angle theta_B = atan(1.52 / 1.0) = 56.659 deg, p-polarized (TM) reflectance vanishes!
  const thetaB = (Math.atan(1.52) * 180) / Math.PI;
  const brewster = evaluateThinFilmStack({
    incidentIndex: 1.0,
    substrateIndex: 1.52,
    layers: [],
    wavelengthNm: 550,
    incidenceAngleDeg: thetaB,
  });
  assert.ok(brewster.reflectanceTM < 1e-10);
  assert.ok(brewster.reflectanceTE > 0.14);

  // Ideal quarter-wave AR coating: n_1 = sqrt(n_0 * n_s) = sqrt(1.52), d = 550 / (4 * n_1) -> R = 0 exactly!
  const nIdeal = Math.sqrt(1.52);
  const ar = evaluateThinFilmStack({
    incidentIndex: 1.0,
    substrateIndex: 1.52,
    layers: [{ refractiveIndex: nIdeal, thicknessNm: 550 / (4 * nIdeal) }],
    wavelengthNm: 550,
  });
  assert.ok(ar.reflectanceUnpolarized < 1e-12);
  assert.ok(Math.abs(ar.transmittanceUnpolarized - 1.0) < 1e-12);
});

test('10-pair TiO2/SiO2 Distributed Bragg Reflector achieves > 99.9% reflectance stopband at 550 nm', () => {
  const braggLayers = buildBraggMirrorStack(2.35, 1.46, 10, 550, true);
  assert.equal(braggLayers.length, 21);

  const center = evaluateThinFilmStack({
    incidentIndex: 1.0,
    substrateIndex: 1.52,
    layers: braggLayers,
    wavelengthNm: 550,
  });
  assert.ok(center.reflectanceUnpolarized > 0.999);
  assert.ok(Math.abs(center.reflectanceUnpolarized + center.transmittanceUnpolarized - 1.0) < 1e-12);

  const spec = sweepThinFilmSpectrum(
    { incidentIndex: 1.0, substrateIndex: 1.52, layers: braggLayers },
    400,
    700,
    60,
  );
  assert.equal(spec.points.length, 61);
  assert.ok(spec.maxReflectanceUnpolarized > 0.999);
  assert.ok(Math.abs(spec.wavelengthAtMaxReflectanceNm - 550) <= 15);
});
