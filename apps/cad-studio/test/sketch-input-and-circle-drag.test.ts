import test from 'node:test';
import assert from 'node:assert/strict';
import type { SketchState } from '@barocss/cad-model/sketch';
import { initialExpressionPrefix, isDuplicatePromotedInput } from '../src/app/mathExpression';
import { dispatchKey, type KeyboardBindings } from '../src/app/useStudioKeyboard';
import {
  advanceSketchPointPress,
  dragCircleHandle,
  hitCircleHandle,
  pointDragOutline,
  type SketchCircle,
  type SketchPointPress,
} from '../src/viewport/sketchPointDrag';

const XY_PLANE: SketchState['plane'] = {
  origin: [0, 0, 0],
  u: [1, 0, 0],
  v: [0, 1, 0],
  normal: [0, 0, 1],
};

test('initialExpressionPrefix replaces digits for identifier letters and open-paren while preserving binary operators', () => {
  assert.equal(initialExpressionPrefix('=', '60'), '');
  assert.equal(initialExpressionPrefix('W', '60'), 'W');
  assert.equal(initialExpressionPrefix('w', '60'), 'w');
  assert.equal(initialExpressionPrefix('_', '60'), '_');
  assert.equal(initialExpressionPrefix('(', '60'), '(');
  assert.equal(initialExpressionPrefix('+', '60'), '60+');
  assert.equal(initialExpressionPrefix('*', '60'), '60*');
  assert.equal(initialExpressionPrefix('/', '60'), '60/');
});

test('isDuplicatePromotedInput ignores stray duplicate trigger char right after promotion', () => {
  const guard = { key: 'W', initial: 'W', at: 1000 };
  // Stray char arriving 5ms after promotion without a new keydown
  assert.equal(isDuplicatePromotedInput(guard, 'WW', 1005), true);
  // Different character or after timeout is accepted normally
  assert.equal(isDuplicatePromotedInput(guard, 'W=', 1005), false);
  assert.equal(isDuplicatePromotedInput(guard, 'WW', 1100), false);
  assert.equal(isDuplicatePromotedInput(null, 'WW', 1005), false);
  // Binary operator promotion (`12+` -> stray `+` produces `12++`)
  const opGuard = { key: '+', initial: '12+', at: 2000 };
  assert.equal(isDuplicatePromotedInput(opGuard, '12++', 2010), true);
  assert.equal(isDuplicatePromotedInput(opGuard, '12+5', 2010), false);
});

test('dispatchKey Enter inside a Sketch input blurs input instead of calling sketch.finish()', () => {
  let finished = 0;
  let blurred = 0;
  let prevented = 0;

  class FakeHTMLElement {
    blur() { blurred++; }
  }
  class FakeHTMLInputElement extends FakeHTMLElement {
    type = 'number';
  }
  const origHTMLElement = globalThis.HTMLElement;
  const origHTMLInputElement = globalThis.HTMLInputElement;
  globalThis.HTMLElement = FakeHTMLElement as unknown as typeof HTMLElement;
  globalThis.HTMLInputElement = FakeHTMLInputElement as unknown as typeof HTMLInputElement;

  try {
    const draft = { tool: 'select', plane: XY_PLANE, shape: null } as unknown as SketchState;
    const bindings = {
      dialog: { blocked: false, paletteOpen: false, openPalette() {}, closePalette() {} },
      model: {
        doc: { nodes: [], outputs: {} },
        evaluated: { nodes: [], outputs: {} },
        bodies: [],
        marker: null,
        clipboard: { current: null },
        chatSelection: { current: null },
        selection: { faces: [], edges: [], bodies: [] },
        directSelection: [],
        skeletonSelection: [],
        canChange: () => true,
        commit: () => true,
        commitDirect: () => true,
        deleteSelection() {},
        clearSelection() {},
        fit() {},
        notice() {},
      },
      drawing: false,
      save() {},
      replayHistory() {},
      command: { active: null, start() {}, apply() {}, cancel() {}, repeat() {} },
      sketch: {
        current: draft,
        update() {},
        switchTool() {},
        toggleConstruct() {},
        finish() { finished++; },
        cancelAction: () => false,
        applyAction: () => false,
      },
      measurement: { active: false, canFocus: false, focus() {}, clear() {} },
      escape: {
        hasDirectCandidate: () => false,
        discardDirectCandidate() {},
        invalidateProjection() {},
        cancelSectionFacePick: () => false,
      },
    } as unknown as KeyboardBindings;

    // Pressing Enter inside a Sketch number input must blur/commit without finishing the sketch.
    const inputTarget = new FakeHTMLInputElement();
    dispatchKey({
      key: 'Enter',
      target: inputTarget,
      defaultPrevented: false,
      isComposing: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault() { prevented++; },
    } as unknown as KeyboardEvent, bindings);
    assert.equal(finished, 0);
    assert.equal(blurred, 1);
    assert.equal(prevented, 1);

    // Pressing Enter outside inputs still finishes the sketch.
    dispatchKey({
      key: 'Enter',
      target: null,
      defaultPrevented: false,
      isComposing: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault() { prevented++; },
    } as unknown as KeyboardEvent, bindings);
    assert.equal(finished, 1);
  } finally {
    globalThis.HTMLElement = origHTMLElement;
    globalThis.HTMLInputElement = origHTMLInputElement;
  }
});

test('Select-mode Circle dragging moves center and resizes radius cleanly', () => {
  const circle: SketchCircle = { kind: 'circle', c: [10, 10], r: 8 };
  const sketch: SketchState = { tool: 'select', plane: XY_PLANE, shape: circle };
  assert.equal(pointDragOutline(sketch), circle);

  const project = (u: number, v: number) => [100 + u * 5, 100 - v * 5] as const;
  // Center is at (150, 50), rim radius is 40 px.
  assert.equal(hitCircleHandle(circle, project, 152, 49), 0);
  assert.equal(hitCircleHandle(circle, project, 190, 50), 1);
  assert.equal(hitCircleHandle(circle, project, 150, 10), 1);
  assert.equal(hitCircleHandle(circle, project, 250, 250), null);

  // Move center via dragCircleHandle & advanceSketchPointPress.
  const moved = dragCircleHandle(circle, 0, [14, 16]);
  assert.deepEqual(moved?.c, [14, 16]);
  assert.equal(moved?.r, 8);

  const centerPress: SketchPointPress = {
    owner: sketch,
    outline: circle,
    point: 0,
    pointer: 1,
    frame: 'f0',
    pixel: [150, 50],
    at: [10, 10],
    active: false,
  };
  advanceSketchPointPress(centerPress, [175, 25], [15, 15], 1, false, null);
  assert.equal(centerPress.active, true);
  assert.equal(centerPress.last?.kind, 'circle');
  if (centerPress.last?.kind === 'circle') {
    assert.deepEqual(centerPress.last.c, [15, 15]);
    assert.equal(centerPress.last.r, 8);
  }

  // Resize radius by dragging the rim outward.
  const rimPress: SketchPointPress = {
    owner: sketch,
    outline: circle,
    point: 1,
    pointer: 1,
    frame: 'f0',
    pixel: [190, 50],
    at: [18, 10],
    active: false,
  };
  advanceSketchPointPress(rimPress, [215, 50], [23, 10], 1, false, null);
  assert.equal(rimPress.active, true);
  assert.equal(rimPress.last?.kind, 'circle');
  if (rimPress.last?.kind === 'circle') {
    assert.deepEqual(rimPress.last.c, [10, 10]);
    assert.equal(rimPress.last.r, 13);
  }
});
