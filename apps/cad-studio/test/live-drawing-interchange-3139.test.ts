import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  DRAWING_SHEET_SIZE_OPTIONS,
  LIVE_DRAWING_DEFAULTS,
  PROJECTION_STANDARD_OPTIONS,
  evaluateLiveDocDrawingAndInterchange,
} from '../src/ui/liveDrawingInterchangePanelModel';

function makeBracketDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    points: [
      [0, 0],
      [80, 0],
      [80, 16],
      [20, 16],
      [20, 50],
      [0, 50],
    ],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 14 });
  return doc;
}

test('Live Active-Doc Multi-View Drawing Sheet, DXF & CAD Interchange Audit (#3139)', () => {
  assert.equal(DRAWING_SHEET_SIZE_OPTIONS.length, 5);
  assert.equal(PROJECTION_STANDARD_OPTIONS.length, 2);

  // 1. Live active StudioDoc evaluated & projected to ISO A3 Third-Angle 4-view drawing + DXF + STEP + STL
  const doc = makeBracketDoc();
  const res = evaluateLiveDocDrawingAndInterchange(doc, LIVE_DRAWING_DEFAULTS);
  assert.equal(res.sourceKind, 'active-doc');
  assert.equal(res.bodyCount, 1);
  assert.ok(res.faceCount >= 6);
  assert.equal(res.sheet.views.length, 4);
  assert.ok(res.sheetSvg.includes('<svg') && res.sheetSvg.includes('viewBox="0 0 420 297"'));
  assert.ok(res.dxfText.includes('SECTION') && res.dxfText.includes('ENTITIES'));
  assert.ok(res.dxfEntityCount > 10);
  assert.ok(res.stepText.includes('ISO-10303-21'));
  assert.ok(res.stlBytes.byteLength >= 84 + res.triangleCount * 50);
  assert.equal(res.interchangeRows.length, 3);

  // 2. Empty doc falls back cleanly to ISO A4 First-Angle L-bracket
  const empty: StudioDoc = { version: 1, parameters: {}, nodes: [] };
  const fb = evaluateLiveDocDrawingAndInterchange(empty, {
    sheetSize: 'A4',
    projectionStandard: 'first-angle',
    showHiddenLines: false,
  });
  assert.equal(fb.sourceKind, 'fallback-bracket');
  assert.equal(fb.sheet.sheet.id, 'A4');
  assert.equal(fb.sheet.projectionStandard, 'first-angle');
  assert.ok(fb.dxfEntityCount > 10);
});
