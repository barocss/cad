import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateGasValveAndPrv,
  GAS_MEDIA_OPTIONS,
  GAS_VALVE_PRV_DEFAULTS,
} from '../src/ui/pipingGasPrvPanelModel.ts';

test('ISA-75.01 compressible gas valve and API 520/526 relief orifice sizing (#3240)', () => {
  assert.ok(GAS_MEDIA_OPTIONS.length >= 6);
  const subsonic = evaluateGasValveAndPrv(GAS_VALVE_PRV_DEFAULTS);
  assert.equal(subsonic.valid, true);
  assert.ok(subsonic.gasValve);
  assert.ok(subsonic.prv);
  assert.equal(subsonic.gasValve.isChokedSonic, false);
  assert.ok(subsonic.gasValve.valveCv > 0);
  assert.ok(subsonic.prv.requiredAreaMM2 > 0);
  assert.notEqual(subsonic.prv.selectedOrifice, 'exceeds-T');
  assert.match(subsonic.chartSvg, /API 526 Orifice/);
  assert.equal(/>[^<]*#\d+/.test(subsonic.chartSvg), false);

  const sonic = evaluateGasValveAndPrv({
    ...GAS_VALVE_PRV_DEFAULTS,
    p1BarAbs: 14,
    p2BarAbs: 2,
  });
  assert.equal(sonic.valid, true);
  assert.equal(sonic.gasValve?.isChokedSonic, true);
});
