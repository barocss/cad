import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  beautifyInkStrokes,
  recognizeInkStroke,
  type InkPoint2,
} from '../src/sketch/inkBeautifier';

function sampleCircle(cx: number, cy: number, r: number, count: number, sweep = Math.PI * 2): InkPoint2[] {
  const pts: InkPoint2[] = [];
  for (let i = 0; i <= count; i++) {
    const a = (i / count) * sweep;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

describe('inkBeautifier (#3468)', () => {
  it('recognizes a slightly tilted freehand line and snaps it horizontal', () => {
    const stroke: InkPoint2[] = [
      { x: 0, y: 0 },
      { x: 25, y: 1.2 },
      { x: 50, y: 1.8 },
      { x: 100, y: 3.0 },
    ];
    const res = recognizeInkStroke('l1', stroke);
    assert.ok(res);
    assert.equal(res.kind, 'line');
    assert.equal(res.start.y, res.end.y);
  });

  it('recognizes closed circle and open arc strokes', () => {
    const circle = recognizeInkStroke('c1', sampleCircle(20, 30, 15, 32));
    assert.ok(circle);
    assert.equal(circle.kind, 'circle');
    assert.ok(Math.abs(circle.center.x - 20) < 0.5);
    assert.ok(Math.abs(circle.radius - 15) < 0.5);

    const arc = recognizeInkStroke('a1', sampleCircle(0, 0, 20, 20, Math.PI * 0.75));
    assert.ok(arc);
    assert.equal(arc.kind, 'arc');
    assert.ok(Math.abs(arc.radius - 20) < 0.5);
  });

  it('recognizes a closed rectangular stroke', () => {
    const rectPts: InkPoint2[] = [
      { x: 0, y: 0 },
      { x: 50, y: 0.5 },
      { x: 100, y: 0 },
      { x: 100.5, y: 30 },
      { x: 100, y: 60 },
      { x: 50, y: 59.5 },
      { x: 0, y: 60 },
      { x: -0.5, y: 30 },
      { x: 0, y: 0 },
    ];
    const res = recognizeInkStroke('r1', rectPts);
    assert.ok(res);
    assert.equal(res.kind, 'rectangle');
    assert.ok(res.maxX - res.minX > 99);
    assert.ok(res.maxY - res.minY > 59);
  });

  it('infers horizontal, vertical, perpendicular, equal-length, and concentric constraints', () => {
    const result = beautifyInkStrokes([
      { id: 'h1', points: [{ x: 0, y: 0 }, { x: 100, y: 1 }] },
      { id: 'v1', points: [{ x: 0, y: 0 }, { x: 1, y: 100 }] },
      { id: 'c1', points: sampleCircle(50, 50, 10, 28) },
      { id: 'c2', points: sampleCircle(50.5, 49.5, 22, 28) },
      { id: 'bad', points: [{ x: NaN, y: 0 }, { x: 1, y: Infinity }] },
    ]);

    assert.equal(result.rejectedStrokeCount, 1);
    const has = (kind: string, ids: string[]) =>
      result.constraints.some(
        (c) => c.kind === kind && c.entityIds.length === ids.length && ids.every((id) => c.entityIds.includes(id)),
      );
    assert.ok(has('horizontal', ['h1']));
    assert.ok(has('vertical', ['v1']));
    assert.ok(has('perpendicular', ['h1', 'v1']));
    assert.ok(has('equal-length', ['h1', 'v1']));
    assert.ok(has('concentric', ['c1', 'c2']));
  });
});
