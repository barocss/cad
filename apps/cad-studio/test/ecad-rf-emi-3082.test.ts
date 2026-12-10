import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EMI_ENCLOSURE_PRESETS,
  RF_LINE_PRESETS,
  runEmiEnclosureShieldingCalc,
  runRfTransmissionLineCalc,
} from '../src/ui/ecadRfEmiPanelModel';

test('RF microstrip & stripline solver computes ~50 Ohm impedance, delay & loss (#3082)', () => {
  for (const preset of RF_LINE_PRESETS) {
    const res = runRfTransmissionLineCalc(preset);
    assert.ok(
      res.characteristicImpedanceOhm > 42 && res.characteristicImpedanceOhm < 58,
      `preset ${preset.id} Z0=${res.characteristicImpedanceOhm}`,
    );
    assert.ok(res.propagationDelayPsPerMM > 4 && res.propagationDelayPsPerMM < 9);
    assert.ok(res.totalLossDbPerM > 0);
  }
});

test('Schelkunoff EMI enclosure shielding evaluates solid wall, slot & honeycomb vent (#3082)', () => {
  const avionics = runEmiEnclosureShieldingCalc(EMI_ENCLOSURE_PRESETS[0]);
  assert.ok(avionics.solidWall.totalSolidShieldingDB > 80);
  assert.equal(avionics.governingMechanism, 'slot-aperture');
  assert.ok(avionics.overallShieldingDB > 15);
  assert.ok(avionics.worstVentCutoffFreqHz !== null && avionics.worstVentCutoffFreqHz > 1e10);
});
