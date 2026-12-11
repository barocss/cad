import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDirectManipDemoDoc,
  qualifyStudioDirectManipDoc,
  runStudioDirectManipAudit,
} from '../src/app/directManipulationQualification';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { canonicalOf } from '../src/util/revision';

test('#797 Studio: adjacent multi-face normal offset, oblique prism re-extension, rigid move invariance, collapse refusal & Save/Open round-trip', async () => {
  // 1. Block 20x12x8 adjacent top + front +2 mm -> 2800 mm³
  const blockPlus2 = buildDirectManipDemoDoc({ scene: 'block-adjacent-offset', mode: 'normal-offset', distanceMM: 2 });
  const rBlock = qualifyStudioDirectManipDoc(blockPlus2)!;
  assert.equal(rBlock.qualified, true);
  assert.equal(rBlock.classification, 'topology-edit');
  assert.ok(Math.abs(rBlock.measuredVolumeMM3 - 2800) < 1e-6);

  // Rigid move preserves 1920 mm³
  const blockRigid = buildDirectManipDemoDoc({ scene: 'block-adjacent-offset', mode: 'rigid-move', distanceMM: 0 });
  const rRigid = qualifyStudioDirectManipDoc(blockRigid)!;
  assert.equal(rRigid.qualified, true);
  assert.equal(rRigid.classification, 'rigid-placement');
  assert.ok(Math.abs(rRigid.measuredVolumeMM3 - 1920) < 1e-6);

  // 2. Oblique prism (+1 mm -> (-1, 8), -1 mm -> (1, 4), rigid -> 120 mm³)
  const prismPlus1 = buildDirectManipDemoDoc({ scene: 'oblique-prism-reextend', mode: 'normal-offset', distanceMM: 1 });
  const rP1 = qualifyStudioDirectManipDoc(prismPlus1)!;
  assert.equal(rP1.qualified, true);
  assert.ok(rP1.sharedCornerXY && Math.abs(rP1.sharedCornerXY[0] - -1) < 1e-7 && Math.abs(rP1.sharedCornerXY[1] - 8) < 1e-7);

  const prismMinus1 = buildDirectManipDemoDoc({ scene: 'oblique-prism-reextend', mode: 'normal-offset', distanceMM: -1 });
  const rM1 = qualifyStudioDirectManipDoc(prismMinus1)!;
  assert.equal(rM1.qualified, true);
  assert.ok(rM1.sharedCornerXY && Math.abs(rM1.sharedCornerXY[0] - 1) < 1e-7 && Math.abs(rM1.sharedCornerXY[1] - 4) < 1e-7);

  // 3. Collapse -8 mm refusal & research-hold audit preserve active document
  const audit = runStudioDirectManipAudit(prismPlus1);
  assert.equal(audit.collapseRefused, true);
  assert.equal(audit.docPreserved, true);
  assert.equal(audit.heldCount, 4);

  // 4. Save & fresh Open round-trip preserves direct-manipulation feature & lineage identically
  const saved = encodeStudioFile(prismPlus1);
  const reopened = await readStudioFile(saved);
  assert.ok('doc' in reopened);
  if ('doc' in reopened) {
    assert.equal(canonicalOf(reopened.doc), canonicalOf(prismPlus1));
    const reReadout = qualifyStudioDirectManipDoc(reopened.doc)!;
    assert.equal(reReadout.qualified, true);
    assert.ok(Math.abs(reReadout.measuredVolumeMM3 - rP1.measuredVolumeMM3) < 1e-7);
  }
});
