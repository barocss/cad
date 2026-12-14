import test from 'node:test';
import assert from 'node:assert/strict';
import { CadNumericPolicy } from '@barocss/cad';
import {
  explodeTextContours,
  extrudeExplodedText,
} from '../src/index.ts';
import { ringToPrimitives } from '../src/explode-text.ts';

const SQUARE_CONTOUR = [
  { x: 0, y: 0, onCurve: true },
  { x: 10, y: 0, onCurve: true },
  { x: 10, y: 10, onCurve: true },
  { x: 0, y: 10, onCurve: true },
];

test('#3952: extrudeExplodedText rejects non-finite or out-of-bounds options.from cleanly', () => {
  const exploded = explodeTextContours([SQUARE_CONTOUR]);
  assert.ok(exploded.components.length === 1);

  for (const badFrom of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    CadNumericPolicy.coordinateAbs + 1,
    -(CadNumericPolicy.coordinateAbs + 1),
    CadNumericPolicy.coordinateAbs - 1, // from + height exceeds coordinateAbs
  ]) {
    assert.throws(
      () => extrudeExplodedText(exploded.components, { height: 5, from: badFrom }),
      /EXPLODE_TEXT_INPUT/,
      `from=${String(badFrom)} must throw EXPLODE_TEXT_INPUT`,
    );
  }

  // Valid from elevation succeeds with strict B-Rep
  const ok = extrudeExplodedText(exploded.components, { height: 5, from: -2 });
  assert.equal(ok.check.valid, true);
});

test('#3952: ringToPrimitives rejects non-finite line/arc CurveSegment2 inputs upfront', () => {
  const badRings = [
    [{ kind: 'line', a: [Number.NaN, 0], b: [10, 0] }],
    [{ kind: 'line', a: [0, 0], b: [10, Number.POSITIVE_INFINITY] }],
    [{ kind: 'arc', c: [Number.NaN, 0], r: 5, t0: 0, sweep: Math.PI }],
    [{ kind: 'arc', c: [0, 0], r: Number.NaN, t0: 0, sweep: Math.PI }],
    [{ kind: 'arc', c: [0, 0], r: 0, t0: 0, sweep: Math.PI }],
    [{ kind: 'arc', c: [0, 0], r: -5, t0: 0, sweep: Math.PI }],
    [{ kind: 'arc', c: [0, 0], r: Number.POSITIVE_INFINITY, t0: 0, sweep: Math.PI }],
    [{ kind: 'arc', c: [0, 0], r: 5, t0: Number.NaN, sweep: Math.PI }],
    [{ kind: 'arc', c: [0, 0], r: 5, t0: 0, sweep: Number.POSITIVE_INFINITY }],
    [null],
  ];

  for (const ring of badRings) {
    assert.throws(
      () => ringToPrimitives(ring),
      /EXPLODE_TEXT_INPUT/,
      `ring ${JSON.stringify(ring)} must throw EXPLODE_TEXT_INPUT`,
    );
  }

  // Valid full-circle arc ring still works cleanly
  const validCircle = ringToPrimitives([
    { kind: 'arc', c: [0, 0], r: 10, t0: 0, sweep: Math.PI * 2 },
  ]);
  assert.ok(validCircle.length >= 2);
});
