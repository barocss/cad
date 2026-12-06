import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  buildFemCantileverStudioDoc,
  inspectFemCantileverStudioDoc,
  runFemCantileverQualification,
  solveFemCantileverProfile,
} from '../src/app/femCantileverFixtures';

test('#336 FEM-00 Studio cantilever B-Rep volume parity (40,000 mm^3), 1x vs 10x visual separation & qualification suite', () => {
  const trueDoc = buildFemCantileverStudioDoc({ displayScale: 'true-1x' });
  for (const inst of trueDoc.instances ?? []) {
    const res = evaluateDoc(inst.doc, 1, 8, false);
    assert.equal(res.ok, true, `Instance ${inst.id} failed evaluation`);
    if (!res.ok) continue;
    assert.ok(res.bodies.length >= 1, `Instance ${inst.id} produced no solid body`);
    assert.ok((res.bodies[0].volume ?? 0) > 0, `Instance ${inst.id} has non-positive volume`);
  }
  const trueState = inspectFemCantileverStudioDoc(trueDoc);
  assert.equal(trueState.hasCantileverBeam, true);
  assert.equal(trueState.solidCount, 4);
  assert.ok(Math.abs(trueState.nativeBeamVolumeMM3 - 40_000) < 1e-3, `Expected 40000 mm^3, got ${trueState.nativeBeamVolumeMM3}`);
  assert.ok(trueState.volumeParityRelError < 1e-6);
  assert.equal(trueState.displayScaleMode, 'true-1x');

  // Verify 10x visual exaggeration updates label cleanly without changing physical FEA displacement
  const exagDoc = buildFemCantileverStudioDoc({ displayScale: 'exaggerated-10x' });
  const exagState = inspectFemCantileverStudioDoc(exagDoc);
  assert.equal(exagState.displayScaleMode, 'exaggerated-10x');
  assert.ok(exagState.displayScaleLabel.includes('10×'));
  assert.ok(Math.abs(exagState.nativeBeamVolumeMM3 - 40_000) < 1e-3);

  // Verify single-profile solve & full qualification suite
  const qm6Fine = solveFemCantileverProfile('hex8-qm6', '32x4x8');
  assert.equal(qm6Fine.qualified, true);
  assert.ok(qm6Fine.tipErrorVsEBRatio <= 0.05);
  assert.ok(qm6Fine.equilibriumResidual <= 1e-7);

  const report = runFemCantileverQualification();
  assert.equal(report.qualified, true);
  assert.equal(report.recommendedProfile, 'hex8-qm6');
  assert.equal(report.visualQuantitativeContract.mutatesPhysicalOutput, false);
});
