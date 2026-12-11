import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  buildNativeQueryStudioDoc,
  runNativePointTangentQualification,
} from '../src/app/nativePointTangentQueries';

test('#282 Explicit native point & tangent (D1) queries on accepted curves, surfaces & oriented boundaries', () => {
  const studioDoc = buildNativeQueryStudioDoc();
  for (const inst of studioDoc.instances ?? []) {
    const res = evaluateDoc(inst.doc, 1, 8, false);
    assert.equal(res.ok, true, `Studio fixture instance ${inst.id} failed eval`);
    if (res.ok) {
      assert.ok(res.bodies.length >= 1 && (res.bodies[0].volume ?? 0) > 0);
    }
  }

  const report = runNativePointTangentQualification();
  assert.ok(report.curveMaxPointErrMM <= 1e-9, `Curve point err ${report.curveMaxPointErrMM}`);
  assert.ok(report.curveMaxDerivErr <= 1e-9, `Curve deriv err ${report.curveMaxDerivErr}`);
  assert.ok(report.surfaceMaxPointErrMM <= 1e-9, `Surface point err ${report.surfaceMaxPointErrMM}`);
  assert.ok(report.surfaceMaxDerivErr <= 1e-9, `Surface deriv err ${report.surfaceMaxDerivErr}`);
  assert.equal(report.boundaryChecksPassed, 4);
  assert.equal(report.c0KnotRefused, true);
  assert.equal(report.singularDirectionUnavailable, true);
  assert.equal(report.igesUnchangedAcrossQueries, true);
  assert.equal(report.zeroUnwantedPipelineCalls, true);
  assert.equal(report.deepCopyImmutable, true);
  assert.equal(report.lifecycleControlsPassed, true);
  assert.equal(report.negativeGuardsPassed, report.negativeGuardsTotal);
  assert.equal(report.qualified, true);
});
