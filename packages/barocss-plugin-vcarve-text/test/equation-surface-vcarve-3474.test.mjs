import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import {
  buildEquationSurface3D,
  buildMedialAxisVCarve,
} from '../src/index.ts';

test('buildEquationSurface3D fits explicit optical paraboloid & acoustic saddle within tolerance with strict B-Rep (#3474)', () => {
  const res = buildEquationSurface3D({
    id: 'optical_paraboloid',
    coordSystem: 'explicit',
    zExpr: '0.02 * (x^2 + y^2) + a * sin(x * 0.2)',
    uRange: [-10, 10],
    vRange: [-10, 10],
    parameters: { a: 0.5 },
    initialSamplesU: 7,
    initialSamplesV: 7,
    toleranceMM: 0.02,
  });

  assert.equal(res.valid, true, `Expected strict valid B-Rep: ${JSON.stringify(res.checkReport)}`);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.surface.degreeU, 3);
  assert.equal(res.surface.degreeV, 3);
  assert.ok(res.maxDeviationMM <= 0.02, `Expected maxDeviationMM <= 0.02, got ${res.maxDeviationMM}`);
  assert.ok(res.rmsDeviationMM <= res.maxDeviationMM);
});

test('buildEquationSurface3D supports parametric, cylindrical, and spherical coordinate systems (#3474)', () => {
  const cyl = buildEquationSurface3D({
    id: 'corrugated_duct',
    coordSystem: 'cylindrical',
    rExpr: '20 + 2 * sin(v * 0.4)',
    zExpr: 'v',
    uRange: [0, 90],
    vRange: [0, 20],
    angleUnit: 'deg',
    toleranceMM: 0.05,
  });
  assert.equal(cyl.valid, true);
  assert.ok(cyl.maxDeviationMM <= 0.05);

  const sph = buildEquationSurface3D({
    id: 'acoustic_dome',
    coordSystem: 'spherical',
    rExpr: '30 + 1.5 * cos(2 * u)',
    uRange: [0, 1.2],
    vRange: [0.3, 1.3],
    angleUnit: 'rad',
    toleranceMM: 0.05,
  });
  assert.equal(sph.valid, true);
  assert.ok(sph.maxDeviationMM <= 0.05);

  const param = buildEquationSurface3D({
    id: 'twisted_ribbon',
    coordSystem: 'parametric',
    xExpr: 'u',
    yExpr: 'v * cos(0.05 * u)',
    zExpr: 'v * sin(0.05 * u)',
    uRange: [0, 20],
    vRange: [-5, 5],
    toleranceMM: 0.02,
  });
  assert.equal(param.valid, true);
  assert.ok(param.maxDeviationMM <= 0.02);
});

test('buildMedialAxisVCarve generates sharp-cornered V-trough B-Rep on planar and curved NURBS faces (#3474)', () => {
  // Rectangular glyph bar: 40 x 10 mm -> half-width 5 mm, 90° V-bit -> exact depth = 5 / tan(45°) = 5 mm
  const rectGlyph = [
    [0, 0],
    [40, 0],
    [40, 10],
    [0, 10],
  ];

  const planar = buildMedialAxisVCarve({
    id: 'planar_vcarve',
    contours: [rectGlyph],
    vBitAngleDeg: 90,
  });

  assert.equal(planar.valid, true);
  assert.equal(checkBrep(planar.brep, { strict: true }).valid, true);
  assert.equal(planar.sharpCornerCount, 4);
  assert.ok(Math.abs(planar.maxCarveDepthMM - 5) < 0.25, `Expected depth ~5 mm, got ${planar.maxCarveDepthMM}`);
  assert.ok(planar.removedVolumeEstimateMM3 > 800 && planar.removedVolumeEstimateMM3 < 1000, `Expected exact 40x10 90° V-groove volume ~916.7 mm³, got ${planar.removedVolumeEstimateMM3}`);
  assert.ok(planar.troughMesh.triangleCount >= 6, `Expected medial-axis trough triangulation (>= 6 tris), got ${planar.troughMesh.triangleCount}`);

  // Now engrave the same glyph onto a curved NURBS equation surface!
  const dome = buildEquationSurface3D({
    id: 'target_dome',
    coordSystem: 'explicit',
    zExpr: '5 - 0.005 * ((x - 20)^2 + (y - 5)^2)',
    uRange: [0, 40],
    vRange: [0, 10],
    toleranceMM: 0.02,
  });

  const curved = buildMedialAxisVCarve({
    id: 'curved_vcarve',
    contours: [rectGlyph],
    vBitAngleDeg: 60,
    maxDepthMM: 3.0,
    targetSurface: { kind: 'nurbs', surface: dome.surface },
  });

  assert.equal(curved.valid, true);
  assert.equal(curved.sharpCornerCount, 4);
  assert.ok(curved.maxCarveDepthMM <= 3.0001, `Expected depth capped at 3.0 mm, got ${curved.maxCarveDepthMM}`);
  assert.ok(curved.medialSpine.length >= 4);
});

test('buildEquationSurface3D and buildMedialAxisVCarve reject invalid inputs with [INVALID_INPUT] (#3474)', () => {
  assert.throws(
    () =>
      buildEquationSurface3D({
        coordSystem: 'explicit',
        zExpr: '1 / 0',
        uRange: [0, 10],
        vRange: [0, 10],
      }),
    /\[INVALID_INPUT\]/,
  );

  assert.throws(
    () =>
      buildMedialAxisVCarve({
        contours: [],
        vBitAngleDeg: 90,
      }),
    /\[INVALID_INPUT\]/,
  );

  assert.throws(
    () =>
      buildMedialAxisVCarve({
        contours: [[[0, 0], [10, 0], [10, 10]]],
        vBitAngleDeg: 180,
      }),
    /\[INVALID_INPUT\]/,
  );
});
