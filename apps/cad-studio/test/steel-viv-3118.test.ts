import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AISC_CONN_PRESETS,
  AL_COLUMN_PRESETS,
  PRYING_PRESETS,
  VIV_PRESETS,
  evaluateAiscConnPanel,
  evaluateAlColumnPanel,
  evaluatePryingPanel,
  evaluateVivPanel,
} from '../src/ui/steelVivPanelModel';

test('Steel & VIV Lab (#3118): AISC 360 connections & Thornton bolted prying presets', () => {
  for (const preset of AISC_CONN_PRESETS) {
    const res = evaluateAiscConnPanel(preset.bearing, preset.weld);
    assert.equal(res.bearing.passes, true, `${preset.id} bolt bearing should pass LRFD`);
    assert.equal(res.weld.passes, true, `${preset.id} fillet weld should pass LRFD`);
  }
  const transverse = evaluateAiscConnPanel(
    AISC_CONN_PRESETS[2].bearing,
    AISC_CONN_PRESETS[2].weld,
  );
  assert.ok(transverse.weld.directionalStrengthFactor > 1.45, '90° transverse fillet gains 1.5x strength');

  for (const preset of PRYING_PRESETS) {
    const res = evaluatePryingPanel(preset.input);
    assert.equal(res.isAdequate, true, `${preset.id} T-stub prying should be adequate`);
    assert.ok(res.availableTensionPerBoltKn > 0);
  }
  const stiff = evaluatePryingPanel(PRYING_PRESETS[1].input);
  assert.equal(stiff.actualPryingForceQKn, 0, 'Thick 28 mm flange eliminates prying force');
});

test('Steel & VIV Lab (#3118): ADM aluminum column HAZ derating & vortex-induced vibration presets', () => {
  const unwelded = evaluateAlColumnPanel(AL_COLUMN_PRESETS[0].input);
  const welded = evaluateAlColumnPanel(AL_COLUMN_PRESETS[1].input);
  assert.equal(unwelded.isAdequate, true);
  assert.equal(welded.isAdequate, true);
  assert.ok(unwelded.effectiveFcyMpa > welded.effectiveFcyMpa * 2, '6061-T6 HAZ derates Fcy strongly');

  const thermowell = evaluateVivPanel(VIV_PRESETS[0].input);
  assert.equal(thermowell.lockInStatus, 'safe');
  assert.equal(thermowell.asmeFrequencySafe, true);

  for (const preset of VIV_PRESETS) {
    const res = evaluateVivPanel(preset.input);
    assert.ok(res.sheddingFrequencyHz > 0);
    assert.ok(res.scrutonNumber > 0);
  }
});
