import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ELASTOMER_PRESETS,
  FLANGE_GASKET_PRESETS,
  GAS_SPRING_PRESETS,
  HYDROSTATIC_PRESETS,
  evaluateElastomerPanel,
  evaluateFlangeGasketPanel,
  evaluateGasSpringPanel,
  evaluateHydrostaticPanel,
} from '../src/ui/mountsSealsPanelModel';

test('Mounts & Seals Lab (#3119): Gent-Lindley elastomer mounts & ASME bolted flange presets', () => {
  for (const preset of ELASTOMER_PRESETS) {
    const res = evaluateElastomerPanel(preset.input);
    assert.equal(res.staticStrainSafe, true, `${preset.id} elastomer strain should be safe`);
    assert.ok(res.compressionStiffnessNPerMm > res.shearStiffnessNPerMm);
    assert.ok((res.axialNaturalFreqHz ?? 0) > 2);
  }

  for (const preset of FLANGE_GASKET_PRESETS) {
    const res = evaluateFlangeGasketPanel(preset.spec);
    assert.equal(res.passesBoltAreaCheck, true, `${preset.id} bolt area should pass ASME App. 2`);
    assert.equal(res.passesGasketCrushCheck, true, `${preset.id} gasket crush check should pass`);
    assert.ok(res.targetTorquePerBoltNm > 15);
  }
});

test('Mounts & Seals Lab (#3119): hydrostatic thrust pad bearing & N2 gas spring / ISO 6358 flow presets', () => {
  for (const preset of HYDROSTATIC_PRESETS) {
    const res = evaluateHydrostaticPanel(preset.input);
    assert.ok(res.loadCapacityN > 5_000, `${preset.id} load capacity should exceed 5 kN`);
    assert.ok(res.filmStiffnessNPerUm > 100);
    assert.ok(res.oilFlowRateLpm > 0);
  }

  for (const preset of GAS_SPRING_PRESETS) {
    const res = evaluateGasSpringPanel(preset.gasSpring, preset.valve);
    assert.ok(res.gasSpring.compressedForceF2N > res.gasSpring.extendedForceF1N);
    assert.ok(res.gasSpring.curve.length >= 10);
    assert.ok(res.valve.standardFlowSlpm > 100);
  }
  const choked = evaluateGasSpringPanel(
    GAS_SPRING_PRESETS[0].gasSpring,
    GAS_SPRING_PRESETS[0].valve,
  );
  assert.equal(choked.valve.regime, 'choked');
});
