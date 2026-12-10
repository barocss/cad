import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  FACET_CSG_PRESETS,
  buildFacetCsgStudioDoc,
  evaluateFacetCsg,
} from '../src/ui/facetCsgClearancePanelModel';

test('Convergent Facet CSG & Exact BVH Clearance (#3186): subtracts/unions analytic tool on facet mesh & measures exact gap', () => {
  // 1. Overlapping subtract keeps exact analytic bore face inside facet block
  const bore = evaluateFacetCsg({
    presetId: 'mesh-block-cyl-bore',
    op: 'difference',
    toolOffsetXMM: 22,
    toolRadiusMM: 9,
  });
  assert.equal(bore.valid, true, `bore failed: ${bore.error}`);
  assert.equal(bore.overlapping, true);
  assert.equal(bore.clearance.distance, 0);
  assert.ok(bore.exactAnalyticFaces >= 1, 'should preserve exact analytic cylinder face');
  assert.ok(bore.facetFaces >= 1, 'should retain facet mesh faces');
  assert.ok(bore.resultBrep !== null);

  // 2. Non-contact clearance audit reports exact positive gap (56 - 8 - 44 = 4.0 mm)
  const gap = evaluateFacetCsg({
    presetId: 'mesh-block-clearance-gap',
    op: 'union',
    toolOffsetXMM: 56,
    toolRadiusMM: 8,
  });
  assert.equal(gap.valid, true);
  assert.equal(gap.overlapping, false);
  assert.ok(
    Math.abs(gap.clearance.distance - 4.0) < 0.15,
    `expected ~4.0 mm clearance, got ${gap.clearance.distance}`,
  );
  assert.ok(gap.clearance.pointA !== null && gap.clearance.pointB !== null);

  // 3. 3D StudioDoc load evaluates cleanly
  const doc = buildFacetCsgStudioDoc(bore);
  const snap = snapshotOf(doc);
  assert.ok(Object.keys(snap.outputs).length >= 1);
  assert.equal(FACET_CSG_PRESETS.length, 3);
});
