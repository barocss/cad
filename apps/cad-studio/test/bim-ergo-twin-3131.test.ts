import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BIM_PROJECT_PRESETS,
  DIGITAL_TWIN_PRESETS,
  evaluateBimPanel,
  evaluateDigitalTwinPanel,
  evaluateErgonomicsPanel,
  runEvServiceBayBenchmarkPanel,
} from '../src/ui/bimErgoTwinPanelModel';

test('BIM, Ergo & Twin Lab (#3131): BIM IFC 4.3 floating-origin, storey clip & MEP clash detection', () => {
  const plant = evaluateBimPanel(BIM_PROJECT_PRESETS[0], 0, 4500, 5);
  assert.equal(plant.clippedElements.length, 4, 'Level 01 slice excludes Level 02 slab');
  assert.ok(plant.floatingOrigin.maxFloat32UlpsErrorMM < 0.01, 'Floating origin keeps sub-mm precision');
  assert.equal(plant.clashReport.clashCount, 1, 'Should detect HVAC duct vs structural beam hard clash');
  assert.ok(plant.ifcSnippetPreview.includes('IFC4X3_ADD2'));

  const cleanroom = evaluateBimPanel(BIM_PROJECT_PRESETS[1], 3000, 7500, 5);
  assert.equal(cleanroom.clashReport.clashCount, 1);
});

test('BIM, Ergo & Twin Lab (#3131): ergonomics manikin RULA/REBA, EV service bay & Digital Twin IoT overlay', () => {
  const ergo = evaluateErgonomicsPanel(
    '50th-male',
    {
      trunkFlexionDeg: 15,
      neckFlexionDeg: 10,
      shoulderFlexionDeg: 35,
      shoulderAbductionDeg: 15,
      elbowFlexionDeg: 85,
      wristDeviationDeg: 5,
    },
    2.0,
    false,
  );
  assert.ok(ergo.anthropometry.armReachRadiusMM > 600);
  assert.ok(ergo.rulaReba.rulaScore >= 1 && ergo.rulaReba.rulaScore <= 7);

  const bench = runEvServiceBayBenchmarkPanel();
  assert.equal(bench.reachAccuracyPct, 100);
  assert.equal(bench.toolSwingAccuracyPct, 100);
  assert.equal(bench.visionAccuracyPct, 100);
  assert.equal(bench.meets60FpsIkBudget, true);

  const nominalTwin = evaluateDigitalTwinPanel(DIGITAL_TWIN_PRESETS[0], 0);
  assert.equal(nominalTwin.state.alertSensorIds.length, 0);
  assert.equal(nominalTwin.state.gpuUniformData.length, 16);

  const overloadTwin = evaluateDigitalTwinPanel(DIGITAL_TWIN_PRESETS[0], 30);
  assert.ok(overloadTwin.state.alertSensorIds.length >= 1, '+30% load should trigger thermal alert');
});
