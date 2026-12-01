import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeCurve,
  analyzeSurface,
  directIGES,
  directOps,
  emptyDirect,
  geometryOf,
  importIGESFile,
  importSource,
  movePole,
} from '../src/engine/direct';
import { isRefusal } from '../src/engine/refusal';

const QUALIFIED_SOURCE = `@model exchange_850 { version:0; length-unit:mm;
  @curve #profile_guide_alpha { type:nurbs; degree:2; knots:[0,0,0,1,1,1]; control-points:[[10,0,0],[10,10,0],[0,10,0]]; weights:[1,0.7071067811865476,1]; }
  @surface #profile_guide_beta { type:nurbs; degree-u:1; degree-v:1; knots-u:[2,2,5,5]; knots-v:[7,7,11,11]; control-points:[[[0,0,2],[0,12,4]],[[14,0,3],[14,12,8]]]; weights:[[1,2],[3,4]]; }
}`;

test('#850: current Direct document preserves validated IGES import/loss report through open, native edit and fresh reopen', () => {
  const authored = importSource(emptyDirect(), QUALIFIED_SOURCE, 'qualified');
  const originalIges = directIGES(authored, 'qualified_850');

  // 1. Open qualified IGES and verify preserved native import & loss report.
  const opened = importIGESFile(emptyDirect(), originalIges, 'qualified_open');
  assert.equal(opened.curves, 1);
  assert.equal(opened.surfaces, 1);
  assert.equal(opened.entities.length, 2);
  assert.equal(opened.report.schema, 'barocss-native-iges-import-report');
  assert.equal(opened.report.lengthUnit, 'mm');
  assert.equal(opened.report.modelScale, 1);
  assert.equal(opened.report.preservation.parsedCoefficientBits, true);
  assert.equal(opened.report.preservation.parsedDomains, true);
  assert.equal(opened.report.preservation.independentWeights, true);
  assert.equal(opened.report.preservation.sourceModelCoefficientBinding, true);
  assert.equal(opened.report.losses.originalFullNativeIdsRecovered, false);
  assert.equal(opened.report.losses.directoryLabelsMayBeTruncated, true);
  assert.equal(opened.report.losses.originalFeaturesHistoryRecovered, false);
  assert.equal(opened.report.quality.geometryOnly, true);
  assert.equal(opened.report.quality.trimmedTopology, false);
  assert.equal(opened.report.quality.topologyCertified, false);
  assert.equal(opened.report.quality.solid, false);

  const importedCurve = opened.direct.objects.find(o => geometryOf(opened.direct, o).kind === 'curve')!;
  const importedSurface = opened.direct.objects.find(o => geometryOf(opened.direct, o).kind === 'surface')!;
  const curveBefore = geometryOf(opened.direct, importedCurve);
  const surfaceBefore = geometryOf(opened.direct, importedSurface);
  assert.equal(curveBefore.kind, 'curve');
  assert.equal(surfaceBefore.kind, 'surface');
  assert.deepEqual(curveBefore.controlPoints, [[10, 0, 0], [10, 10, 0], [0, 10, 0]]);
  assert.deepEqual(surfaceBefore.weights, [[1, 2], [3, 4]]);

  // 2. Apply genuine native edits on imported Source0 geometry (pole edit + degree elevation + surface translation).
  let edited = movePole(opened.direct, importedCurve.id, '1', [14, 12, 2]);
  edited = directOps.elevateCurveDegree(edited, importedCurve.id);
  edited = directOps.move(edited, [importedSurface.id], [0, 0, 5]);

  const editedCurveMid = analyzeCurve(edited, importedCurve.id, 0.5).point;
  const editedSurfaceMid = analyzeSurface(edited, importedSurface.id, 3.5, 9).point;

  // 3. Re-export edited direct geometry and reopen in a fresh empty DirectGeometry.
  const editedIges = directIGES(edited, 'qualified_850_edited');
  const reopened = importIGESFile(emptyDirect(), editedIges, 'qualified_reopen');
  assert.equal(reopened.curves, 1);
  assert.equal(reopened.surfaces, 1);
  assert.equal(reopened.report.entityCount, 2);
  assert.equal(reopened.report.quality.trimmedTopology, false);
  assert.equal(reopened.report.quality.solid, false);
  assert.equal(reopened.report.losses.originalFullNativeIdsRecovered, false);

  const reopenedCurveObj = reopened.direct.objects.find(o => geometryOf(reopened.direct, o).kind === 'curve')!;
  const reopenedSurfaceObj = reopened.direct.objects.find(o => geometryOf(reopened.direct, o).kind === 'surface')!;
  const reopenedCurve = geometryOf(reopened.direct, reopenedCurveObj);
  const reopenedSurface = geometryOf(reopened.direct, reopenedSurfaceObj);
  assert.equal(reopenedCurve.kind, 'curve');
  assert.equal(reopenedSurface.kind, 'surface');
  assert.equal(reopenedCurve.degree, 3);
  assert.deepEqual(reopenedSurface.knotsU, [2, 2, 5, 5]);
  assert.deepEqual(reopenedSurface.knotsV, [7, 7, 11, 11]);
  assert.deepEqual(reopenedSurface.weights, [[1, 2], [3, 4]]);

  const reopenedCurveMid = analyzeCurve(reopened.direct, reopenedCurveObj.id, 0.5).point;
  const reopenedSurfaceMid = analyzeSurface(reopened.direct, reopenedSurfaceObj.id, 3.5, 9).point;
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(Math.abs(reopenedCurveMid[axis] - editedCurveMid[axis]) < 1e-12);
    assert.ok(Math.abs(reopenedSurfaceMid[axis] - editedSurfaceMid[axis]) < 1e-12);
  }
});

test('#850: trimmed surface export and unsupported IGES inputs are explicitly refused without state mutation', () => {
  const authored = importSource(emptyDirect(), QUALIFIED_SOURCE, 'qualified');
  const trimmed = structuredClone(authored);
  const surfaceObj = trimmed.objects.find(o => geometryOf(trimmed, o).kind === 'surface')!;
  surfaceObj.trims = [{ keep: 'outside', uv: [[2.5, 8], [4.5, 8], [4.5, 10], [2.5, 10]] }];
  const snapshot = structuredClone(trimmed);
  assert.throws(() => directIGES(trimmed), err => isRefusal(err, 'IGES_EXPORT'));
  assert.deepEqual(trimmed, snapshot);

  const base = importSource(emptyDirect(), QUALIFIED_SOURCE, 'keep');
  const baseSnapshot = structuredClone(base);
  assert.throws(() => importIGESFile(base, 'not valid iges', 'bad'), err => isRefusal(err, 'IGES_READ'));
  assert.deepEqual(base, baseSnapshot);
});
