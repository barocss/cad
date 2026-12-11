import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExactThickenDemoDoc,
  qualifyStudioExactThickenDoc,
  runStudioOffsetFoldAudit,
} from '../src/app/exactThickenQualification';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { canonicalOf } from '../src/util/revision';

test('#11 Studio: exact 6-face cylinder thicken, downstream box Boolean, tilted planar trapezoid, OFFSET_FOLDS refusal & Save/Open round-trip', async () => {
  // 1. Cylinder R=20, 90°, H=30, t=2 inward -> 6 faces, 570π = 1790.7078 mm³ to 1e-9 rel
  const cylDoc = buildExactThickenDemoDoc({ scene: 'cylinder-r20-inward', thicknessMM: 2 });
  const rCyl = qualifyStudioExactThickenDoc(cylDoc)!;
  assert.equal(rCyl.qualified, true, JSON.stringify(rCyl, null, 2));
  assert.equal(rCyl.faceCount, 6);
  assert.ok(rCyl.volumeRelError !== null && rCyl.volumeRelError < 1e-8);
  assert.equal(rCyl.offsetSurfaceSummary.planeExact, true);
  assert.equal(rCyl.offsetSurfaceSummary.cylinderExact, true);
  assert.equal(rCyl.offsetSurfaceSummary.sphereExact, true);
  assert.equal(rCyl.offsetSurfaceSummary.torusExact, true);
  assert.equal(rCyl.offsetSurfaceSummary.nurbsLabeledExact, false);

  // 2. Downstream Boolean with an intersecting box
  const boolDoc = buildExactThickenDemoDoc({ scene: 'cylinder-box-boolean', thicknessMM: 2 });
  const rBool = qualifyStudioExactThickenDoc(boolDoc)!;
  assert.equal(rBool.qualified, true);
  assert.equal(rBool.strictValid, true);
  assert.ok(rBool.measuredVolumeMM3 > 0 && rBool.measuredVolumeMM3 < rCyl.measuredVolumeMM3 - 100);

  // 3. Exact planar tilted trapezoid (t=4 -> 4200 mm³)
  const trapDoc = buildExactThickenDemoDoc({ scene: 'planar-trapezoid', thicknessMM: 4 });
  const rTrap = qualifyStudioExactThickenDoc(trapDoc)!;
  assert.equal(rTrap.qualified, true);
  assert.equal(rTrap.faceCount, 6);
  assert.ok(Math.abs(rTrap.measuredVolumeMM3 - 4200) < 1e-6);

  // 4. Non-mutating OFFSET_FOLDS audit
  const foldAudit = runStudioOffsetFoldAudit(cylDoc);
  assert.equal(foldAudit.cylinderFoldRefused, true);
  assert.equal(foldAudit.nurbsFoldRefused, true);
  assert.equal(foldAudit.docPreserved, true);

  // 5. Save & fresh Open round-trip preserves exact thicken + downstream Boolean identically
  const saved = encodeStudioFile(boolDoc);
  const reopened = await readStudioFile(saved);
  assert.ok('doc' in reopened);
  if ('doc' in reopened) {
    assert.equal(canonicalOf(reopened.doc), canonicalOf(boolDoc));
    const reReadout = qualifyStudioExactThickenDoc(reopened.doc)!;
    assert.equal(reReadout.qualified, true);
  }
});
