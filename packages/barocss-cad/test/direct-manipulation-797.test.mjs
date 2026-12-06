import test from 'node:test';
import assert from 'node:assert/strict';
import {
  admitDirectManipulationTarget,
  runDirectManipulationQualificationSuite,
} from '../dist/index.js';

test('#797: live B-Rep direct-manipulation suite (adjacent multi-face offset, oblique prism re-extension, rigid placement & collapse refusal)', () => {
  const report = runDirectManipulationQualificationSuite();
  assert.equal(report.qualified, true, JSON.stringify(report, null, 2));
  assert.equal(report.cases.length, 4);
  for (const c of report.cases) {
    assert.equal(c.passed, true, `${c.name}: ${c.issues.join('; ')}`);
    assert.equal(c.strictValid, true);
    assert.equal(c.allCoedgesHavePcurves, true);
    assert.equal(c.hasLineage, true);
    assert.ok(c.volumeErrorMM3 < 1e-6);
    assert.ok(c.maxVertexErrorMM < 1e-7);
  }
  assert.equal(report.collapseRefusal.refused, true);
  assert.equal(report.collapseRefusal.inputPreserved, true);
});

test('#797: target admission strictly separates topology edits from rigid placement and retains research holds', () => {
  const report = runDirectManipulationQualificationSuite();
  const a = report.admissionControls;
  assert.equal(a.adjacentPlanarAdmitted.admitted, true);
  assert.equal(a.adjacentPlanarAdmitted.classification, 'topology-edit');
  assert.equal(a.adjacentPlanarAdmitted.preservesVolume, false);

  assert.equal(a.rigidMoveAdmitted.admitted, true);
  assert.equal(a.rigidMoveAdmitted.classification, 'rigid-placement');
  assert.equal(a.rigidMoveAdmitted.preservesVolume, true);

  assert.equal(a.duplicateOwnershipRefused.code, 'REFUSED_DUPLICATE_FACE_OWNERSHIP');
  assert.equal(a.oppositePlanesRefused.code, 'REFUSED_OPPOSITE_OR_PARALLEL_FACES');
  assert.equal(a.curvedFaceHeld.code, 'HOLD_CURVED_FACE_DIRECT_EDIT');
  assert.equal(a.solidEdgePivotHeld.code, 'HOLD_SOLID_EDGE_PIVOT_SLIDE');
  assert.equal(a.ambiguousVertexHeld.code, 'HOLD_AMBIGUOUS_VERTEX_EDIT');
  assert.equal(a.bendTwistRefitHeld.code, 'HOLD_NONUNIFORM_BEND_TWIST_REFIT');

  // Non-adjacent planar faces are explicitly refused
  const nonAdj = admitDirectManipulationTarget({
    operation: 'face-normal-offset',
    targets: [
      { faceId: 'f1', bodyId: 'b', surfaceKind: 'planar', normal: [1, 0, 0], adjacentFaceIds: ['f2'] },
      { faceId: 'f3', bodyId: 'b', surfaceKind: 'planar', normal: [0, 1, 0], adjacentFaceIds: ['f4'] },
    ],
  });
  assert.equal(nonAdj.admitted, false);
  assert.equal(nonAdj.code, 'REFUSED_NON_ADJACENT_FACES');
});
