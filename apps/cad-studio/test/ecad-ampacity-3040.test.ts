import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatSkinDepth,
  runBusbarAmpacityCalc,
  runPcbTraceAmpacityCalc,
} from '../src/ui/ecadAmpacityPanelModel';

test('IPC-2221A PCB copper trace ampacity gives higher ΔT for internal layers than external layers (#3040)', () => {
  const ext = runPcbTraceAmpacityCalc({
    layer: 'external',
    copperWeightOz: 2,
    traceWidthMM: 2.0,
    currentA: 5.0,
    traceLengthMM: 80,
    maxTempRiseC: 15,
  });
  const intl = runPcbTraceAmpacityCalc({
    layer: 'internal',
    copperWeightOz: 2,
    traceWidthMM: 2.0,
    currentA: 5.0,
    traceLengthMM: 80,
    maxTempRiseC: 15,
  });
  assert.ok(ext.allowableCurrentA > intl.allowableCurrentA);
  assert.ok(intl.predictedTempRiseC > ext.predictedTempRiseC);
  assert.ok(ext.voltageDropV > 0 && ext.powerDissipationW > 0);
});

test('Power busbar ampacity computes AC skin-effect penalty and short-circuit Lorentz force (#3040)', () => {
  const dc = runBusbarAmpacityCalc({
    conductor: 'copper-c110',
    widthMM: 40,
    thicknessMM: 5,
    lengthM: 1.0,
    currentA: 450,
    frequencyHz: 0,
    ambientTempC: 35,
    parallelSpacingMM: 50,
    peakFaultCurrentKA: 25,
  });
  const ac400 = runBusbarAmpacityCalc({
    conductor: 'copper-c110',
    widthMM: 40,
    thicknessMM: 5,
    lengthM: 1.0,
    currentA: 450,
    frequencyHz: 400,
    ambientTempC: 35,
    parallelSpacingMM: 50,
    peakFaultCurrentKA: 25,
  });
  assert.equal(formatSkinDepth(dc.skinDepthMM), '∞ (DC)');
  assert.ok(ac400.acResistanceFactor > dc.acResistanceFactor);
  assert.ok(ac400.steadyStateTempC > dc.steadyStateTempC);
  assert.ok((dc.shortCircuitForceNPerM ?? 0) > 1000);
});
