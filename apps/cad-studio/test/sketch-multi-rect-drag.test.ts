import test from 'node:test';
import assert from 'node:assert/strict';
import type { SketchShape, SketchState } from '@barocss/cad-model/sketch';
import {
  advanceSketchPointPress,
  dragRectangleCorner,
  hitRectangleCorner,
  pointDragOutline,
  type SketchPointPress,
  type SketchRectangle,
} from '../src/viewport/sketchPointDrag';

const plane = { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };

function sketchWith(shape: SketchShape, done: SketchShape[] = []): SketchState {
  return { tool: 'select', plane, shape, done, picked: [] } as unknown as SketchState;
}

test('pointDragOutline enables vertex drag on multi-profile sketches and Rectangle shapes', () => {
  const rect: SketchRectangle = { kind: 'rectangle', a: [10, 10], b: [30, 20] };
  const circle: SketchShape = { kind: 'circle', c: [50, 15], r: 5 };
  const poly: SketchShape = {
    kind: 'polygon',
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
    closed: true,
    hv: { h: [0, 2], v: [1, 3] },
  };

  // Un-converted Rectangle is draggable directly in Select mode.
  assert.equal(pointDragOutline(sketchWith(rect)), rect);
  // Multi-profile sketch (another non-construction shape in `done`) remains draggable!
  assert.equal(pointDragOutline(sketchWith(rect, [circle])), rect);
  assert.equal(pointDragOutline(sketchWith(poly, [circle])), poly);

  // Face-anchored sketch (`base` + `anchor.face.linkSource` offer, without `association`) remains draggable!
  const onFace = {
    ...sketchWith(poly, [circle]),
    base: { node: 1, side: 'solid' as const },
    anchor: { face: { linkSource: { parent: { node: 1, side: 'solid' as const }, face: 'n1.top' } } },
  } as unknown as SketchState;
  assert.equal(pointDragOutline(onFace), poly);

  // An actually linked sketch (`association` set) still blocks direct vertex drag.
  const linked = { ...onFace, association: { kind: 'face-inset' } } as unknown as SketchState;
  assert.equal(pointDragOutline(linked), null);
});

test('hitRectangleCorner and dragRectangleCorner resize a Rectangle smoothly while guarding zero size', () => {
  const rect: SketchRectangle = { kind: 'rectangle', a: [10, 10], b: [30, 20] };
  const proj = (u: number, v: number) => [u * 10, v * 10] as const;

  assert.equal(hitRectangleCorner(rect, proj, 300, 200), 2);
  assert.equal(hitRectangleCorner(rect, proj, 100, 200), 3);
  assert.equal(hitRectangleCorner(rect, proj, 200, 150), null);

  const resized = dragRectangleCorner(rect, 2, [45, 32]);
  assert.deepEqual(resized, { kind: 'rectangle', a: [10, 10], b: [45, 32] });

  // Degenerate zero-width drag is refused.
  assert.equal(dragRectangleCorner(rect, 2, [10, 32]), null);

  // Full press-drag advancement updates `press.last` once movement exceeds threshold.
  const sk = sketchWith(rect);
  const press: SketchPointPress = {
    owner: sk,
    outline: rect,
    point: 2,
    pointer: 1,
    frame: 'f',
    pixel: [300, 200],
    at: [30, 20],
    active: false,
  };
  advanceSketchPointPress(press, [350, 240], [35, 24], 1, false, null);
  assert.equal(press.active, true);
  assert.deepEqual(press.last, { kind: 'rectangle', a: [10, 10], b: [35, 24] });
});
