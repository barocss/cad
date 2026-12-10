import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  MUFFLER_PRESETS,
  WING_AERO_PRESETS,
  buildAcousticTlSpectrumSvg,
  buildAirfoilProfileSvg,
  buildNacaWingStudioDoc,
  runAcousticMufflerCalc,
  runWingAeroCalc,
} from '../src/ui/aeroAcousticsPanelModel';

test('NACA 4-digit airfoil & finite-wing aero polar + 3D watertight B-rep extrusion (#3080)', () => {
  const rep = runWingAeroCalc(WING_AERO_PRESETS[0]);
  assert.ok(rep.airfoil.zeroLiftAngleDeg < 0, 'cambered NACA 2412 has negative zero-lift AoA');
  assert.ok(rep.wing.liftToDragRatio > 10 && rep.wing.liftForceN > 50);
  const svg = buildAirfoilProfileSvg(rep.airfoil);
  assert.ok(svg.includes('<svg') && svg.includes('NACA 2412'));

  const wingDoc = buildNacaWingStudioDoc('2412', 120, 200);
  const evalRes = evaluateDoc(wingDoc, 0);
  assert.equal(evalRes.ok, true, '3D extruded NACA 2412 wing must evaluate cleanly');
  if (evalRes.ok) {
    assert.equal(evalRes.bodies.length, 1);
  }
});

test('Expansion chamber muffler & Helmholtz resonator compute TL spectrum SVG (#3080)', () => {
  const rep = runAcousticMufflerCalc(MUFFLER_PRESETS[0]);
  assert.ok(rep.chamber.maxTransmissionLossDb > 10);
  assert.ok(rep.helmholtz.resonanceFrequencyHz > 50 && rep.helmholtz.resonanceFrequencyHz < 1000);
  const svg = buildAcousticTlSpectrumSvg(rep);
  assert.ok(svg.includes('<svg') && svg.includes('TL(f)'));
});
