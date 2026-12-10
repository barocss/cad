import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAdditiveBracketStudioDoc, ADDITIVE_LATTICE_PRESETS } from '@barocss/cad-model/app';
import {
  LPBF_ALLOY_OPTIONS,
  evaluateLiveDocBuildOrientations,
  runLpbfProcessAnalysis,
} from '../src/ui/additiveLpbfPanelModel';

test('Metal LPBF Rosenthal process window solves all 5 industrial metal alloys (#3032)', () => {
  for (const alloy of LPBF_ALLOY_OPTIONS) {
    const res = runLpbfProcessAnalysis({
      alloy: alloy.id,
      laserPowerW: alloy.defaultPowerW,
      scanSpeedMMPerSec: alloy.defaultScanMMPerSec,
      hatchSpacingMM: alloy.defaultHatchMM,
      layerThicknessMM: alloy.defaultLayerMM,
      preheatTempC: 150,
    });
    assert.ok(res.volumetricEnergyDensityJPerMM3 > 0, `${alloy.id} Ev must be positive`);
    assert.ok(res.meltPoolWidthUM > 0 && res.meltPoolDepthUM > 0, `${alloy.id} melt pool must be positive`);
    assert.ok(res.buildRateCm3PerHour > 0, `${alloy.id} build rate must be positive`);
    assert.equal(res.defectRegime, 'optimal-conduction', `${alloy.id} defaults should be in optimal conduction window`);
  }
});

test('Live Viewport Build Orientation Ranker scores all 6 axes on an active StudioDoc solid (#3032)', () => {
  const doc = buildAdditiveBracketStudioDoc(ADDITIVE_LATTICE_PRESETS[0]);
  const audit = evaluateLiveDocBuildOrientations(doc, 45);
  assert.ok(audit !== null, 'must extract mesh from active StudioDoc');
  assert.ok(audit.triangleCount > 10);
  assert.equal(audit.rankings.length, 6);
  assert.equal(audit.rankings[0].rank, 1);
  assert.ok(audit.rankings[0].score <= audit.rankings[5].score);
});
