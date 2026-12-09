import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSketchDragDrawTool,
  shouldBeginSketchDragDraw,
  SKETCH_DRAG_DRAW_THRESHOLD_PX,
  type SketchDragDrawState,
} from '../src/viewport/sketchDragDraw';

test('sketchDragDraw distinguishes press-drag-release from plain click-move-click', () => {
  assert.equal(isSketchDragDrawTool('rectangle'), true);
  assert.equal(isSketchDragDrawTool('circle'), true);
  assert.equal(isSketchDragDrawTool('polygon'), false);
  assert.equal(isSketchDragDrawTool('select'), false);

  const armed: SketchDragDrawState = { tool: 'rectangle', start: [10, 10], started: false };
  // Small jitter below threshold stays a plain click (click-move-click).
  assert.equal(shouldBeginSketchDragDraw(armed, 'rectangle', false, 1, 100, 100, 103, 103), false);
  // Dragging beyond threshold with primary button held begins press-drag-release.
  assert.equal(
    shouldBeginSketchDragDraw(armed, 'rectangle', false, 1, 100, 100, 100 + SKETCH_DRAG_DRAW_THRESHOLD_PX + 2, 100),
    true,
  );
  // Does not re-trigger if already started, already drafting, wrong tool, or button released.
  assert.equal(shouldBeginSketchDragDraw({ ...armed, started: true }, 'rectangle', false, 1, 100, 100, 150, 150), false);
  assert.equal(shouldBeginSketchDragDraw(armed, 'rectangle', true, 1, 100, 100, 150, 150), false);
  assert.equal(shouldBeginSketchDragDraw(armed, 'circle', false, 1, 100, 100, 150, 150), false);
  assert.equal(shouldBeginSketchDragDraw(armed, 'rectangle', false, 0, 100, 100, 150, 150), false);
});
