import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNurbsSewDemoDoc,
  qualifyStudioNurbsSewDoc,
  runStudioNurbsSewRefusalAudit,
} from '../src/app/nurbsSurfaceJoinQualification';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { canonicalOf } from '../src/util/revision';

test('#838 Studio: rectangular-trim NURBS Sew solid qualification, native B-Rep area, refusal audit, and Save/Open round-trip', async () => {
  // 1. Default R=5, H=8 quarter-cylinder housing (50*pi mm³, native B-Rep area 80 + 32.5*pi mm²)
  const docR5 = buildNurbsSewDemoDoc('quarter-r5-h8', 0.00001);
  const r5 = qualifyStudioNurbsSewDoc(docR5)!;
  assert.equal(r5.qualified, true, JSON.stringify(r5, null, 2));
  assert.equal(r5.strictValid, true);
  assert.equal(r5.isClosedSolid, true);
  assert.equal(r5.faceCount, 5);
  assert.equal(r5.pairedOppositeCoedges, true);
  assert.ok(r5.maxWallRadiusErrorMM < 1e-8);
  assert.ok(Math.abs(r5.measuredVolumeMM3 - 50 * Math.PI) < 0.05);
  assert.ok(Math.abs(r5.measuredNativeAreaMM2 - (80 + 32.5 * Math.PI)) < 0.15);

  // 2. Alternate R=8, H=12 quarter-cylinder housing (192*pi mm³, native area 192 + 80*pi mm²)
  const docR8 = buildNurbsSewDemoDoc('quarter-r8-h12', 0.00001);
  const r8 = qualifyStudioNurbsSewDoc(docR8)!;
  assert.equal(r8.qualified, true);
  assert.ok(Math.abs(r8.measuredVolumeMM3 - 192 * Math.PI) < 0.1);
  assert.ok(Math.abs(r8.measuredNativeAreaMM2 - (192 + 80 * Math.PI)) < 0.25);

  // 3. All 4 Sew negative/refusal controls pass without mutating activeDoc
  const refusals = await runStudioNurbsSewRefusalAudit(docR5);
  assert.equal(refusals.missingFaceRefused, true);
  assert.equal(refusals.gap001Refused, true);
  assert.equal(refusals.triangularTrimRefused, true);
  assert.equal(refusals.outsideTrimRefused, true);
  assert.equal(refusals.docPreserved, true);

  // 4. Save & fresh Open (.bcad) preserves sewn solid and tolerance identically
  const saved = encodeStudioFile(docR5);
  const reopened = await readStudioFile(saved);
  assert.ok('doc' in reopened);
  if ('doc' in reopened) {
    assert.equal(canonicalOf(reopened.doc), canonicalOf(docR5));
    const reReadout = qualifyStudioNurbsSewDoc(reopened.doc)!;
    assert.equal(reReadout.qualified, true);
    assert.ok(Math.abs(reReadout.measuredNativeAreaMM2 - r5.measuredNativeAreaMM2) < 1e-9);
  }
});
