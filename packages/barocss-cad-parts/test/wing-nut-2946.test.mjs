import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, tessellateBrep } from '@barocss/cad';
import { buildWingNut } from '../src/wing-nut.ts';

function fail(code, message) {
  throw new Error(`${code}: ${message}`);
}

function brepBounds(brep) {
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0, 'expected non-empty tessellation');
  let xMin = Infinity, xMax = -Infinity;
  let yMin = Infinity, yMax = -Infinity;
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
    if (x < xMin) xMin = x; if (x > xMax) xMax = x;
    if (y < yMin) yMin = y; if (y > yMax) yMax = y;
    if (z < zMin) zMin = z; if (z > zMax) zMax = z;
  }
  return { xMin, xMax, yMin, yMax, zMin, zMax };
}

test('wing-nut builds M8 flanged butterfly wing nut with through bore (#2946)', () => {
  const brep = buildWingNut(
    {
      boreDiameter: 8,
      boreDepth: 0,
      hubDiameter: 18,
      hubHeight: 14,
      flangeDiameter: 22,
      flangeHeight: 2.5,
      wingSpan: 42,
      wingHeight: 22,
      wingThickness: 5,
      wingTipRadius: 6.5,
    },
    'wing-nut.test',
    fail,
  );
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `expected watertight wing-nut B-rep: ${check.issues.join('; ')}`);
  const b = brepBounds(brep);
  assert.ok(Math.abs((b.xMax - b.xMin) - 42) < 0.25, `expected X span ≈ 42 mm (got ${(b.xMax - b.xMin).toFixed(2)})`);
  assert.ok(Math.abs((b.yMax - b.yMin) - 22) < 0.25, `expected Y flange span ≈ 22 mm (got ${(b.yMax - b.yMin).toFixed(2)})`);
  assert.ok(Math.abs(b.zMin) < 1e-4, 'expected base on Z = 0');
  assert.ok(Math.abs(b.zMax - 22) < 0.25, `expected top crest Z ≈ 22 mm (got ${b.zMax.toFixed(2)})`);
});

test('wing-nut supports flangeless blind-bore cap nut variant (#2946)', () => {
  const brep = buildWingNut(
    {
      boreDiameter: 6,
      boreDepth: 10,
      hubDiameter: 16,
      hubHeight: 14,
      flangeDiameter: 0,
      flangeHeight: 0,
      wingSpan: 36,
      wingHeight: 20,
      wingThickness: 4.5,
      wingTipRadius: 5.5,
    },
    'wing-nut.blind',
    fail,
  );
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `expected watertight blind wing-nut B-rep: ${check.issues.join('; ')}`);
  const b = brepBounds(brep);
  assert.ok(Math.abs((b.xMax - b.xMin) - 36) < 0.25, `expected X span ≈ 36 mm (got ${(b.xMax - b.xMin).toFixed(2)})`);
  assert.ok(Math.abs((b.yMax - b.yMin) - 16) < 0.25, `expected Y hub span ≈ 16 mm (got ${(b.yMax - b.yMin).toFixed(2)})`);
  assert.ok(Math.abs(b.zMax - 20) < 0.25, `expected top crest Z ≈ 20 mm (got ${b.zMax.toFixed(2)})`);
});

test('wing-nut refuses oversized boreDiameter or oversized wingThickness cleanly (#2946)', () => {
  assert.throws(
    () => buildWingNut(
      {
        boreDiameter: 17,
        boreDepth: 0,
        hubDiameter: 18,
        hubHeight: 14,
        flangeDiameter: 22,
        flangeHeight: 2.5,
        wingSpan: 42,
        wingHeight: 22,
        wingThickness: 5,
        wingTipRadius: 6.5,
      },
      'wing-nut.bad-bore',
      fail,
    ),
    /boreDiameter/,
  );
  assert.throws(
    () => buildWingNut(
      {
        boreDiameter: 8,
        boreDepth: 0,
        hubDiameter: 18,
        hubHeight: 14,
        flangeDiameter: 22,
        flangeHeight: 2.5,
        wingSpan: 42,
        wingHeight: 22,
        wingThickness: 18,
        wingTipRadius: 6.5,
      },
      'wing-nut.bad-thick',
      fail,
    ),
    /wingThickness/,
  );
});
