import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GAS_PRV_PRESETS,
  LIQUID_PRV_PRESETS,
  PIPE_EXPANSION_PRESETS,
  evaluateGasPrvPanel,
  evaluateLiquidPrvPanel,
  evaluatePipeExpansionPanel,
  getPipeExpansionPreset,
} from '../src/ui/pipeExpansionPrvPanelModel';

test('evaluates all ASME B31.3 pipe thermal expansion presets (#3094)', () => {
  for (const preset of PIPE_EXPANSION_PRESETS) {
    const res = evaluatePipeExpansionPanel(preset.spec);
    assert.ok(res.freeThermalExpansionMM > 30);
    assert.ok(res.rigidAnchorThrustN > 50_000);
    assert.ok(res.elbowInPlaneSifI >= 1.0);
    assert.equal(
      res.passesAsmeB313Code,
      true,
      `${preset.id}: SE=${res.intensifiedBendingStressMPa.toFixed(1)} vs SA=${res.allowableStressRangeSaMPa.toFixed(1)}, reqLeg=${res.minRequiredLegLengthM.toFixed(2)}m`,
    );
  }

  const steam = getPipeExpansionPreset('steam-header-a106');
  const uLoop = evaluatePipeExpansionPanel({ ...steam.spec, loopGeometry: 'u-loop' });
  const lBend = evaluatePipeExpansionPanel({ ...steam.spec, loopGeometry: 'l-bend' });
  assert.ok(lBend.minRequiredLegLengthM > uLoop.minRequiredLegLengthM);
});

test('evaluates all API 520 Gas & Liquid PRV sizing presets with API 526 orifice selection (#3094)', () => {
  for (const preset of GAS_PRV_PRESETS) {
    const res = evaluateGasPrvPanel(preset.input);
    assert.ok(res.requiredAreaMM2 > 10);
    assert.notEqual(res.selectedOrifice, 'exceeds-T');
    assert.ok((res.orificeUtilizationPct ?? 0) > 0 && (res.orificeUtilizationPct ?? 0) <= 100);
    assert.equal(res.flowRegime, 'critical');
  }

  for (const preset of LIQUID_PRV_PRESETS) {
    const res = evaluateLiquidPrvPanel(preset.input);
    assert.ok(res.requiredAreaMM2 > 10);
    assert.notEqual(res.selectedOrifice, 'exceeds-T');
    assert.ok(res.viscosityCorrectionKv > 0 && res.viscosityCorrectionKv <= 1.0);
  }
});
