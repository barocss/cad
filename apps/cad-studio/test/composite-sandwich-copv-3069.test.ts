import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COPV_PRESETS,
  SANDWICH_FAILURE_LABELS,
  SANDWICH_PRESETS,
  runCopvWindingCalc,
  runSandwichPanelCalc,
} from '../src/ui/compositeSandwichCopvModel';

test('Composite sandwich panel evaluates bending/shear deflection & all 5 failure modes (#3069)', () => {
  for (const preset of SANDWICH_PRESETS) {
    const res = runSandwichPanelCalc(preset);
    assert.ok(res.stiffnessGainVsMonolithicFaces > 50, 'sandwich core multiplies bending stiffness');
    assert.ok(res.totalDeflectionMM > res.bendingDeflectionMM);
    assert.ok(res.governingSafetyFactor > 1.0);
    assert.ok(SANDWICH_FAILURE_LABELS[res.governingFailureMode].length > 0);
  }
});

test('COPV filament winding computes Clairaut geodesic angle, helical/hoop thickness & PV/W (#3069)', () => {
  const h2 = runCopvWindingCalc(COPV_PRESETS[0]);
  assert.ok(h2.geodesicDomeAngleDeg > 5 && h2.geodesicDomeAngleDeg < 30);
  assert.ok(h2.hoopLayerThicknessMm > h2.helicalLayerThicknessMm);
  assert.ok(h2.internalVolumeLiters > 80);
  assert.ok(h2.compositePerformanceFactorKm > 30, 'CFRP COPV PV/W performance factor > 30 km');
});
