import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  INDUCTION_HEATING_PRESETS,
  JOMINY_STEEL_PRESETS,
  ULTRASONIC_HORN_PRESETS,
  buildUltrasonicHornStudioDoc,
  evaluateInductionPanel,
  evaluateJominyPanel,
  evaluateUltrasonicHornPanel,
} from '../src/ui/thermalUltrasonicPanelModel';

test('Thermal & Ultrasonic Lab (#3108): ultrasonic horn presets solve & build watertight 3D revolved sonotrode', () => {
  for (const preset of ULTRASONIC_HORN_PRESETS) {
    const evalRes = evaluateUltrasonicHornPanel(preset.input);
    assert.ok(evalRes.result.resonantLengthMm > 40, `${preset.id} length should be > 40 mm`);
    assert.ok(evalRes.result.amplitudeGainM > 1, `${preset.id} gain should exceed 1x`);
    assert.ok(evalRes.result.fatigueSafe, `${preset.id} preset should be fatigue-safe`);
    assert.ok(evalRes.contour.length >= 6, `${preset.id} contour should have >= 6 points`);

    // Verify 1-click 3D revolved sonotrode StudioDoc evaluates to a watertight solid
    const doc = buildUltrasonicHornStudioDoc(preset.input, evalRes.result);
    const ev = evaluateDoc(doc, 0);
    assert.equal(ev.ok, true, `${preset.id} 3D revolve doc failed: ${ev.ok ? '' : JSON.stringify(ev)}`);
    if (ev.ok) {
      assert.ok(ev.bodies.length >= 1, `${preset.id} should produce at least 1 3D solid body`);
    }
  }
});

test('Thermal & Ultrasonic Lab (#3108): induction heating coil & ASTM A255 Grossmann hardenability presets', () => {
  const forging = evaluateInductionPanel(INDUCTION_HEATING_PRESETS[0].input);
  assert.equal(forging.heatingRegime, 'through-heating');
  assert.ok(forging.skinDepthMM > 5 && forging.skinDepthMM < 20);
  assert.ok(forging.requiredInverterInputKW > forging.requiredWorkpiecePowerKW);

  const caseHarden = evaluateInductionPanel(INDUCTION_HEATING_PRESETS[1].input);
  assert.equal(caseHarden.heatingRegime, 'surface-hardening');
  assert.ok(caseHarden.diameterToSkinDepthRatio >= 10);

  const alBillet = evaluateInductionPanel(INDUCTION_HEATING_PRESETS[2].input);
  assert.ok(alBillet.workpieceMassKg > 1);
  assert.ok(alBillet.coilElectricalEfficiency > 0.3 && alBillet.coilElectricalEfficiency < 1);

  const s4140 = evaluateJominyPanel(JOMINY_STEEL_PRESETS[0].input);
  assert.equal(s4140.achievesThroughHardening, true);
  assert.ok(s4140.idealCriticalDiameterMm > s4140.actualCriticalDiameterMm);
  assert.equal(s4140.weldabilityClass, 'high_preheat_and_pwht');

  const s355 = evaluateJominyPanel(JOMINY_STEEL_PRESETS[3].input);
  assert.equal(s355.weldabilityClass, 'good');
  assert.ok(s355.carbonEquivalentIiw <= 0.4);
});
