import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUSBAR_SC_PRESETS,
  MOSFET_PRESETS,
  VACUUM_PRESETS,
  evaluateBusbarScPanel,
  evaluateMosfetPanel,
  evaluateVacuumPanel,
} from '../src/ui/powerVacuumPanelModel';

test('evaluates all SiC/Si MOSFET switching thermal presets without thermal runaway (#3102)', () => {
  for (const preset of MOSFET_PRESETS) {
    const res = evaluateMosfetPanel(preset.input);
    assert.equal(res.thermalRunaway, false);
    assert.equal(
      res.withinThermalLimit,
      true,
      `${preset.id}: Tj=${res.junctionTempC.toFixed(1)}C vs max=${preset.input.maxJunctionTempC}C`,
    );
    assert.ok(res.totalDieThermalLossW > 5);
    assert.ok(res.effectiveRdsOnMOhm > preset.input.rdsOn25CMOhm);
  }
});

test('evaluates IEC 60865 HV busbar short-circuit and vacuum chamber pump-down presets (#3102)', () => {
  for (const preset of BUSBAR_SC_PRESETS) {
    const res = evaluateBusbarScPanel(preset.input);
    assert.equal(
      res.allIec60865ChecksPass,
      true,
      `${preset.id}: stressUtil=${res.conductorStressUtilization.toFixed(2)}, insUtil=${res.insulatorUtilization.toFixed(2)}, T=${res.finalShortCircuitTempC.toFixed(0)}`,
    );
    assert.ok(res.peakElectromagneticForceKn > 0.5);
  }

  for (const preset of VACUUM_PRESETS) {
    const res = evaluateVacuumPanel(preset.tube, preset.chamber);
    assert.ok(res.tube.totalConductanceLs > 1);
    assert.equal(
      res.chamber.targetReachable,
      true,
      `${preset.id}: ult=${res.chamber.ultimatePressurePa.toExponential(2)} vs target=${preset.chamber.targetPressurePa.toExponential(2)}`,
    );
    assert.ok((res.chamber.pumpdownTimeS ?? 0) > 0);
  }
});
