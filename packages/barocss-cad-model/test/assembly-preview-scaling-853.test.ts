import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAssemblyPreviewScalingDoc,
  inspectAssemblyPreviewState,
  runAssemblyPreviewScalingAudit,
} from '../src/app/assemblyPreviewScaling';

test('#853 120-bracket assembly LOD bounds vs native B-Rep, occurrence identity, reopen & rim-picking controls', async () => {
  const report = await runAssemblyPreviewScalingAudit();
  assert.equal(report.qualified, true, JSON.stringify(report));
  assert.equal(report.reopenIdentityIntact, true);
  assert.equal(report.tiers.length, 3);
  const t120 = report.tiers[2];
  assert.equal(t120.occurrenceCount, 120);
  assert.equal(t120.identityMatchCount, 121);
  assert.ok(t120.maxBoundsDriftMm <= 0.05, `drift=${t120.maxBoundsDriftMm}`);
  for (const rim of report.rimControls) {
    assert.equal(rim.passed, true, `Rim control ${rim.id} expected ${rim.expectedTarget}, got ${rim.actualTarget}`);
  }

  const live = inspectAssemblyPreviewState(buildAssemblyPreviewScalingDoc(120, true));
  assert.equal(live.instanceCount, 121);
  assert.equal(live.bracketCount, 120);
  assert.equal(live.hasRearPlate, true);
  assert.ok(live.maxDriftMm <= 0.05);
});
