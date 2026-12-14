import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { buildHexStandoff } from '../src/index.ts';

function brepBounds(brep) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of brep.vertices) {
    const [x, y, z] = v.point;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

test('buildHexStandoff male-female default boreDepth succeeds for short bodyHeight in [2.0, 2.5) mm (#3883)', () => {
  for (const bodyHeight of [2.0, 2.2, 2.4, 2.5]) {
    const res = buildHexStandoff({
      id: `short_mf_${String(bodyHeight).replace('.', '_')}`,
      style: 'male-female',
      acrossFlats: 6,
      bodyHeight,
      boreDiameter: 2.5,
      studDiameter: 3.0,
      studLength: 4.0,
    });
    const report = checkBrep(res.brep, { strict: true });
    assert.equal(report.valid, true, `bodyHeight=${bodyHeight}: ${report.issues.join('; ')}`);
    assert.equal(res.style, 'male-female');
    assert.equal(res.totalHeight, bodyHeight + 4.0);

    const expectedBoreDepth = Math.min(bodyHeight - 1.0, Math.max(1.0, bodyHeight * 0.65));
    const expectedVol =
      ((Math.sqrt(3) / 2) * 6 * 6) * bodyHeight
      + Math.PI * 1.5 * 1.5 * 4.0
      - Math.PI * 1.25 * 1.25 * expectedBoreDepth;
    const actualVol = brepMassProperties(res.brep, 1).volume;
    assert.ok(
      Math.abs(actualVol - expectedVol) / expectedVol < 1e-4,
      `bodyHeight=${bodyHeight}: actualVol=${actualVol} vs expectedVol=${expectedVol}`,
    );
  }
});

test('buildHexStandoff rejects non-finite center and from inputs with RangeError (#3883)', () => {
  const baseFf = {
    style: 'female-female',
    acrossFlats: 6,
    bodyHeight: 8,
    boreDiameter: 2.5,
  };
  const baseMf = {
    style: 'male-female',
    acrossFlats: 6,
    bodyHeight: 8,
    boreDiameter: 2.5,
    studDiameter: 3.0,
    studLength: 4.0,
  };

  for (const base of [baseFf, baseMf]) {
    for (const badCenter of [
      [Number.NaN, 0],
      [0, Number.NaN],
      [Number.POSITIVE_INFINITY, 0],
      [0, Number.NEGATIVE_INFINITY],
      [1],
      [1, 2, 3],
      null,
    ]) {
      assert.throws(
        () => buildHexStandoff({ ...base, center: badCenter }),
        RangeError,
        `expected RangeError for style=${base.style} center=${JSON.stringify(badCenter)}`,
      );
    }

    for (const badFrom of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(
        () => buildHexStandoff({ ...base, from: badFrom }),
        RangeError,
        `expected RangeError for style=${base.style} from=${String(badFrom)}`,
      );
    }
  }
});

test('buildHexStandoff applies finite center and from offsets cleanly (#3883)', () => {
  const res = buildHexStandoff({
    id: 'offset_mf',
    style: 'male-female',
    acrossFlats: 6,
    bodyHeight: 2.2,
    boreDiameter: 2.5,
    studDiameter: 3.0,
    studLength: 4.0,
    center: [12.5, -7.5],
    from: 3.0,
  });
  const report = checkBrep(res.brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('; '));
  const b = brepBounds(res.brep);
  assert.ok(Math.abs((b.minX + b.maxX) / 2 - 12.5) < 1e-6);
  assert.ok(Math.abs((b.minY + b.maxY) / 2 - -7.5) < 1e-6);
  assert.ok(Math.abs(b.minZ - 3.0) < 1e-6);
  assert.ok(Math.abs(b.maxZ - (3.0 + 2.2 + 4.0)) < 1e-6);
});
