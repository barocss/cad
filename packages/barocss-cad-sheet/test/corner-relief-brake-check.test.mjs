import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildThreeBendCornerRelief,
  exportCornerReliefDxf,
  verifyPressBrakeBendSequence,
} from '../src/corner-relief-brake-check.ts';

test('buildThreeBendCornerRelief supports circular, obround, square, and laser-tear kinds with DXF output', () => {
  const kinds = ['circular', 'obround', 'square', 'laser-tear'];
  const expectedStyles = {
    circular: 'round',
    obround: 'obround',
    square: 'square',
    'laser-tear': 'tear',
  };

  for (const kind of kinds) {
    const result = buildThreeBendCornerRelief({
      kind,
      corner: [50, 50],
      dirIn: [1, 0],
      dirOut: [0, 1],
      thicknessMM: 2,
      bendRadiusMM: 2,
    });
    assert.equal(result.kind, kind);
    assert.equal(result.style, expectedStyles[kind]);
    assert.ok(result.recommendedMinSizeMM > 0);
    assert.ok(result.geometry.points.length >= 2);
    assert.ok(result.geometry.cutLengthMM > 0);
    assert.equal(result.dxfLayer, 'RELIEF');
    assert.match(result.dxfPolyline, /^0\nLWPOLYLINE\n8\nRELIEF\n90\n\d+\n70\n0\n/);
  }
});

test('buildThreeBendCornerRelief and exportCornerReliefDxf reject invalid inputs', () => {
  assert.throws(
    () =>
      buildThreeBendCornerRelief({
        kind: 'invalid',
        corner: [0, 0],
        dirIn: [1, 0],
        dirOut: [0, 1],
        thicknessMM: 2,
        bendRadiusMM: 2,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      buildThreeBendCornerRelief({
        kind: 'circular',
        corner: [0, 0],
        dirIn: [1, 0],
        dirOut: [0, 1],
        thicknessMM: 0,
        bendRadiusMM: 2,
      }),
    RangeError,
  );
  assert.throws(() => exportCornerReliefDxf([[0, 0]]), RangeError);
  assert.throws(() => exportCornerReliefDxf([[Number.NaN, 0], [1, 1]]), RangeError);
});

test('verifyPressBrakeBendSequence returns ok with empty diagnostics for a collision-free enclosure', () => {
  const result = verifyPressBrakeBendSequence(
    {
      baseWidthMM: 200,
      baseDepthMM: 160,
      flanges: [
        { id: 'front', side: 'front', heightMM: 40 },
        { id: 'back', side: 'back', heightMM: 40 },
        { id: 'left', side: 'left', heightMM: 40 },
        { id: 'right', side: 'right', heightMM: 40 },
      ],
    },
    ['front', 'back', 'left', 'right'],
    {
      punchHeightMM: 120,
      punchBodyWidthMM: 20,
      gooseneckReliefMM: 30,
      dieOpeningMM: 16,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.simulation.collisionFree, true);
  assert.equal(result.diagnostics.length, 0);
});

test('verifyPressBrakeBendSequence emits SHEET_BEND_COLLISION and SHEET_BEND_ORDER_IMPOSSIBLE for tight tooling', () => {
  const result = verifyPressBrakeBendSequence(
    {
      baseWidthMM: 80,
      baseDepthMM: 80,
      flanges: [
        { id: 'front', side: 'front', heightMM: 90, returnLipMM: 35 },
        { id: 'back', side: 'back', heightMM: 90, returnLipMM: 35 },
        { id: 'left', side: 'left', heightMM: 90, returnLipMM: 35 },
        { id: 'right', side: 'right', heightMM: 90, returnLipMM: 35 },
      ],
    },
    ['front', 'back', 'left', 'right'],
    {
      punchHeightMM: 60,
      punchBodyWidthMM: 35,
      gooseneckReliefMM: 0,
      dieOpeningMM: 16,
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.simulation.collisionFree, false);
  assert.ok(result.diagnostics.some(d => d.code === 'SHEET_BEND_COLLISION'));
  assert.ok(result.diagnostics.some(d => d.code === 'SHEET_BEND_ORDER_IMPOSSIBLE'));
  for (const diag of result.diagnostics) {
    assert.equal(diag.severity, 'error');
    assert.ok(diag.message.length > 0);
  }
});
