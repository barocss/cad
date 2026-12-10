import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AMB_PRESETS,
  FACE_SEAL_PRESETS,
  MAG_COUPLING_PRESETS,
  PIEZO_PRESETS,
  evaluateAmbPanel,
  evaluateFaceSealPanel,
  evaluateMagCouplingPanel,
  evaluatePiezoPanel,
} from '../src/ui/magneticPiezoPanelModel';

test('Magnetic & Piezo Lab (#3114): synchronous magnetic coupling & AMB presets solve cleanly', () => {
  for (const preset of MAG_COUPLING_PRESETS) {
    const res = evaluateMagCouplingPanel(preset.input);
    assert.equal(res.synchronousSlipFree, true, `${preset.id} should operate without slip`);
    assert.ok(res.pullOutTorqueNm > preset.input.loadTorqueNm!);
    assert.ok(res.couplingEfficiency > 0.7 && res.couplingEfficiency <= 1.0);
  }
  const ceramic = evaluateMagCouplingPanel(MAG_COUPLING_PRESETS[1].input);
  assert.equal(ceramic.eddyCurrentPowerLossW, 0, 'Ceramic shroud must have zero eddy loss');

  for (const preset of AMB_PRESETS) {
    const res = evaluateAmbPanel(preset.input);
    assert.equal(res.withinLinearFluxRegion, true, `${preset.id} should stay below core saturation`);
    assert.ok(res.currentStiffnessNPerA > 10);
    assert.ok(res.minStabilizingGainAPerMm > 0);
  }
});

test('Magnetic & Piezo Lab (#3114): multilayer PZT stack & API 682 mechanical face seal presets', () => {
  for (const preset of PIEZO_PRESETS) {
    const res = evaluatePiezoPanel(preset.input);
    assert.equal(res.withinFieldLimit, true, `${preset.id} should remain <= 2.0 kV/mm`);
    assert.ok(res.freeStrokeUm > 10);
    assert.ok(res.blockedForceN > 500);
    assert.ok(res.loadedStrokeUm > 0 && res.loadedStrokeUm < res.freeStrokeUm);
  }

  for (const preset of FACE_SEAL_PRESETS) {
    const res = evaluateFaceSealPanel(preset.input);
    assert.equal(res.pvPass, true, `${preset.id} should pass PV limit`);
    assert.equal(res.faceOpeningRisk, false, `${preset.id} should maintain positive closing pressure`);
    assert.ok(res.recommendedFlushFlowLpm > 0);
  }
  const balanced = evaluateFaceSealPanel(FACE_SEAL_PRESETS[0].input);
  assert.equal(balanced.isBalancedSeal, true);
  assert.ok(balanced.balanceRatioB < 0.85);
});
