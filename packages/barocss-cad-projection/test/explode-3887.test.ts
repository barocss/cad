import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { explodeBreps, explodeProjectionItems, type Vec3 } from '../src/explode.js';

function makeBoxes(coincident = false) {
  const doc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: coincident
      ? [
          { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { id: 'a', kind: 'extrude', sketch: 's1', height: 10 },
          { id: 's2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { id: 'b', kind: 'extrude', sketch: 's2', height: 10 },
        ]
      : [
          { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { id: 'a', kind: 'extrude', sketch: 's1', height: 10 },
          { id: 's2', kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [50, 20] },
          { id: 'b', kind: 'extrude', sketch: 's2', height: 10 },
        ],
  };
  return evaluateCadPart(doc).outputs;
}

test('explodeBreps and explodeProjectionItems reject non-finite center and invalid coincidentStep (#3887)', () => {
  const outputs = makeBoxes(false);
  const breps = outputs.map(o => o.brep);
  const items = outputs.map(o => ({ id: o.id, kind: 'brep' as const, brep: o.brep }));
  const coincidentBreps = makeBoxes(true).map(o => o.brep);

  const badCenters: unknown[] = [
    [Number.NaN, 0, 0],
    [0, Number.POSITIVE_INFINITY, 0],
    [0, 0, Number.NEGATIVE_INFINITY],
    [0, 0],
    [0, 0, 0, 0],
    null,
    'origin',
  ];

  for (const center of badCenters) {
    assert.throws(
      () => explodeBreps(breps, { center: center as Vec3 }),
      RangeError,
      `explodeBreps must reject invalid center ${JSON.stringify(center)}`,
    );
    assert.throws(
      () => explodeBreps([], { center: center as Vec3 }),
      RangeError,
      `explodeBreps([]) must reject invalid center ${JSON.stringify(center)}`,
    );
    assert.throws(
      () => explodeProjectionItems(items, { center: center as Vec3 }),
      RangeError,
      `explodeProjectionItems must reject invalid center ${JSON.stringify(center)}`,
    );
    assert.throws(
      () => explodeProjectionItems([], { center: center as Vec3 }),
      RangeError,
      `explodeProjectionItems([]) must reject invalid center ${JSON.stringify(center)}`,
    );
  }

  for (const coincidentStep of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -0.001]) {
    assert.throws(
      () => explodeBreps(coincidentBreps, { coincidentStep }),
      RangeError,
      `explodeBreps must reject invalid coincidentStep=${String(coincidentStep)}`,
    );
    assert.throws(
      () => explodeBreps([], { coincidentStep }),
      RangeError,
      `explodeBreps([]) must reject invalid coincidentStep=${String(coincidentStep)}`,
    );
    assert.throws(
      () => explodeProjectionItems(items, { coincidentStep }),
      RangeError,
      `explodeProjectionItems must reject invalid coincidentStep=${String(coincidentStep)}`,
    );
    assert.throws(
      () => explodeProjectionItems([], { coincidentStep }),
      RangeError,
      `explodeProjectionItems([]) must reject invalid coincidentStep=${String(coincidentStep)}`,
    );
  }
});

test('explodeBreps accepts finite center and zero coincidentStep without producing non-finite coordinates (#3887)', () => {
  const coincidentOutputs = makeBoxes(true);
  const coincidentBreps = coincidentOutputs.map(o => o.brep);

  const zeroStep = explodeBreps(coincidentBreps, { coincidentStep: 0, explodeFactor: 1.0 });
  assert.deepEqual(zeroStep.offsets, [[0, 0, 0], [0, 0, 0]]);
  for (const b of zeroStep.breps) {
    for (const v of b.vertices) {
      assert.ok(v.point.every(Number.isFinite));
    }
  }

  const shifted = explodeBreps(coincidentBreps, { center: [0, 0, 0], explodeFactor: 0.5, coincidentStep: 12 });
  assert.deepEqual(shifted.center, [0, 0, 0]);
  assert.equal(shifted.offsets.length, 2);
  for (const o of shifted.offsets) {
    assert.ok(o.every(Number.isFinite));
  }
  assert.ok(shifted.offsets[0][0] > 0 && shifted.offsets[0][1] > 0);
});
