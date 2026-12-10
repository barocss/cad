import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluatePumpOperating,
  PUMP_ARRANGEMENT_OPTIONS,
  PUMP_OPERATING_DEFAULTS,
} from '../src/ui/pumpOperatingPanelModel.ts';
import {
  ECAD_NAILBOARD_DEFAULTS,
  evaluateEcadNailboard,
} from '../src/ui/ecadClearanceNailboardPanelModel.ts';

test('Centrifugal pump operating point compares single/parallel/series and affinity scaling (#3241)', () => {
  assert.equal(PUMP_ARRANGEMENT_OPTIONS.length, 3);
  const single = evaluatePumpOperating({
    ...PUMP_OPERATING_DEFAULTS,
    arrangement: 'single',
  });
  const parallel = evaluatePumpOperating({
    ...PUMP_OPERATING_DEFAULTS,
    arrangement: 'parallel-2',
  });
  const series = evaluatePumpOperating({
    ...PUMP_OPERATING_DEFAULTS,
    arrangement: 'series-2',
  });
  assert.equal(single.valid, true);
  assert.equal(parallel.valid, true);
  assert.equal(series.valid, true);
  assert.ok(parallel.totalFlowM3PerH > single.totalFlowM3PerH);
  assert.ok(
    (series.operating?.operatingHeadM ?? 0) >
      (single.operating?.operatingHeadM ?? 0),
  );
  assert.match(parallel.curveSvg, /PUMP H–Q CURVE/);
  assert.equal(/>[^<]*#\d+/.test(parallel.curveSvg), false);

  // Batch 16 polish: ECAD nailboard default preset now passes thermal via check cleanly
  const ecad = evaluateEcadNailboard(ECAD_NAILBOARD_DEFAULTS);
  assert.equal(ecad.valid, true);
  assert.equal(ecad.allClear, true);
  assert.equal(ecad.thermal?.pass, true);
});
