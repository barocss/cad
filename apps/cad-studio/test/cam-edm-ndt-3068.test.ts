import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ULTRASONIC_NDT_PRESETS,
  WIRE_EDM_PRESETS,
  runUltrasonicNdtCalc,
  runWireEdmCalc,
} from '../src/ui/manufactureEdmNdtModel';

test('Wire EDM 4-axis taper planner computes kerf, UV guide shift, Ra & wire safety (#3068)', () => {
  const rough = runWireEdmCalc(WIRE_EDM_PRESETS[0]);
  assert.ok(rough.kerfWidthMM > WIRE_EDM_PRESETS[0].wireDiameterMM);
  assert.ok(rough.toolpathOffsetMM > 0.125);
  assert.ok(rough.totalUvSpanMM > 1.0, '2° taper produces non-zero UV guide shift');
  assert.equal(rough.wireBreakRisk, false);

  const skim = runWireEdmCalc(WIRE_EDM_PRESETS[1]);
  assert.ok(skim.estimatedRaUm < rough.estimatedRaUm, 'fine skim pass achieves smoother Ra');
});

test('ASME Sec V Ultrasonic NDT probe computes Snell critical angles, skip & flaw depth (#3068)', () => {
  const shear45 = runUltrasonicNdtCalc(ULTRASONIC_NDT_PRESETS[0]);
  assert.equal(shear45.pureShearZone, true);
  assert.equal(shear45.activeWaveMode, 'shear');
  assert.ok(shear45.halfSkipSurfaceMM !== null && shear45.halfSkipSurfaceMM > 15);
  assert.ok(shear45.flawLocation !== null && shear45.flawLocation.depthFromTopMM > 0);

  const straight = runUltrasonicNdtCalc(ULTRASONIC_NDT_PRESETS[2]);
  assert.equal(straight.activeWaveMode, 'longitudinal');
});
