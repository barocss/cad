import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSheet,
  layoutSheet,
  projectViews,
  toSheet,
  type DrawingDetail,
  type DrawingSection,
  type DrawingSettings,
} from '@barocss/cad-model/drawing';
import { partSnapshot } from '@barocss/cad-model/engine';
import { starterDoc } from '@barocss/cad-model/doc';
import {
  commitSectionCutDrag,
  detailCropCenterFromDrag,
  hitDetailCrop,
  hitSectionCutLine,
  sectionCutAtFromSheetPoint,
} from '../src/ui/drawing/sectionCutDrag';

function setupBracketDrawing() {
  const doc = starterDoc();
  const snap = partSnapshot(doc);
  const views = projectViews(snap.outputs.map(o => o.brep)).views;
  const settings: DrawingSettings = {
    sheet: 'A4',
    projection: 'third',
    dimensions: [],
  };
  const layout = layoutSheet(views, settings);
  return { views, settings, layout };
}

test('hitSectionCutLine and sectionCutAtFromSheetPoint drag a straight Section A–A cut line across Top view', () => {
  const { views, settings, layout } = setupBracketDrawing();
  const section: DrawingSection = { id: 'A', view: 'front', at: 16 };
  const top = layout.views.top;
  const lineMid = toSheet(top, [32, 16]);

  const hit = hitSectionCutLine(lineMid, layout, views, [section], settings.orientation);
  assert.ok(hit, 'expected hit on Section A–A cut line');
  assert.equal(hit.section.id, 'A');
  assert.equal(hit.showing, 'top');

  // Dragging away from the cut line (down by 6 mm on model Y -> y = 10 mm) updates `at` cleanly.
  const movedPt = toSheet(top, [32, 10]);
  const nextAt = sectionCutAtFromSheetPoint(movedPt, layout, views, hit);
  assert.equal(nextAt, 10);

  // Dragging past the edge of the solid clamps safely inside the view bounds.
  const farPt = toSheet(top, [32, 200]);
  const clampedAt = sectionCutAtFromSheetPoint(farPt, layout, views, hit);
  assert.ok(clampedAt > 16 && clampedAt < 32, `expected clamped inside (16, 32), got ${clampedAt}`);

  // Clicking far away from the cut line misses (lets sheet pan work).
  assert.equal(hitSectionCutLine([5, 5], layout, views, [section], settings.orientation), null);

  // Committing a dragged legacy `settings.section = { y: 16 }` updates `section.y` despite fresh sectionsOf() objects.
  const legacySettings: DrawingSettings = { ...settings, section: { y: 16 } };
  const committed = commitSectionCutDrag(legacySettings, 'A', 10);
  assert.notEqual(committed, legacySettings);
  assert.deepEqual(committed.section, { y: 10 });
  assert.equal(commitSectionCutDrag(legacySettings, 'A', 16), legacySettings);
});

test('hitDetailCrop and detailCropCenterFromDrag drag a Detail B crop circle on its parent view', () => {
  const { views, settings, layout } = setupBracketDrawing();
  const detail: DrawingDetail = { id: 'B', view: 'top', center: [32, 16], radius: 8 };
  const sheet = buildSheet(views, layout, { ...settings, details: [detail] }, { title: 'Test', date: '2026-12-09' });
  const top = layout.views.top;
  const rimPt = toSheet(top, [40, 16]);

  const hit = hitDetailCrop(rimPt, layout, sheet, [detail]);
  assert.ok(hit, 'expected hit on Detail B crop circle');
  assert.equal(hit.detail.id, 'B');

  const shiftedPt = toSheet(top, [46, 20]);
  const nextCenter = detailCropCenterFromDrag(detail.center, rimPt, shiftedPt, hit.placement);
  assert.deepEqual(nextCenter, [38, 20]);

  // Stationary pointer preserves exact initial center.
  assert.deepEqual(detailCropCenterFromDrag(detail.center, rimPt, rimPt, hit.placement), [32, 16]);
});
