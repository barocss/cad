import test from 'node:test';
import assert from 'node:assert/strict';

import { computeBrepSectionProperties, computePolygonSectionProperties } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';

test('Section Properties: rectangular beam exact bh^3/12, bh^2/6, hollow drilled square tube, oblique 45° slice & empty miss', () => {
  // 1. Solid rectangular beam: b = 30 (X), h = 60 (Y), length = 50 (Z), shifted off-origin to test centroid invariance!
  const beamSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [100, 200], max: [130, 260] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 50 },
    ],
  });
  const beam = outputOf(beamSnap, 'b').brep;
  const rectSec = computeBrepSectionProperties(beam, {
    origin: [0, 0, 25],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
  });

  assert.equal(rectSec.empty, false);
  assert.equal(rectSec.outerLoopCount, 1);
  assert.equal(rectSec.holeLoopCount, 0);
  assert.ok(Math.abs(rectSec.areaMM2 - 1800) < 1e-3);
  assert.ok(Math.abs(rectSec.centroid2D[0] - 115) < 1e-3);
  assert.ok(Math.abs(rectSec.centroid2D[1] - 230) < 1e-3);
  assert.ok(Math.abs(rectSec.ixxMM4 - (30 * 60 ** 3) / 12) < 1e-1, `Ixx=${rectSec.ixxMM4}`);
  assert.ok(Math.abs(rectSec.iyyMM4 - (60 * 30 ** 3) / 12) < 1e-1, `Iyy=${rectSec.iyyMM4}`);
  assert.ok(Math.abs(rectSec.ixyMM4) < 1e-2);
  assert.ok(Math.abs(rectSec.polarJMM4 - 675000) < 1e-1);
  assert.ok(Math.abs(rectSec.sxPlusMM3 - (30 * 60 ** 2) / 6) < 1e-1);
  assert.ok(Math.abs(rectSec.syPlusMM3 - (60 * 30 ** 2) / 6) < 1e-1);
  assert.ok(Math.abs(rectSec.rxMM - 60 / Math.sqrt(12)) < 1e-3);
  assert.ok(Math.abs(rectSec.ryMM - 30 / Math.sqrt(12)) < 1e-3);

  // 2. Hollow square section with central circular bore (40 x 40 outer, R = 10 inner hole)
  const tubeSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sOut', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
      { id: 'outer', kind: 'extrude', sketch: 'sOut', height: 40 },
      {
        id: 'sIn',
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [0, 0, -2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        center: [0, 0],
        radius: 10,
      },
      { id: 'inner', kind: 'extrude', sketch: 'sIn', height: 44 },
      { id: 'tube', kind: 'difference', target: 'outer', tool: 'inner' },
    ],
  });
  const tube = outputOf(tubeSnap, 'tube').brep;
  const hollowSec = computeBrepSectionProperties(tube, {
    origin: [0, 0, 20],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
  });
  assert.equal(hollowSec.outerLoopCount, 1);
  assert.equal(hollowSec.holeLoopCount, 1);
  const expectedHollowArea = 1600 - Math.PI * 100;
  const expectedHollowI = 40 ** 4 / 12 - (Math.PI * 10 ** 4) / 4;
  assert.ok(
    Math.abs(hollowSec.areaMM2 - expectedHollowArea) / expectedHollowArea < 0.01,
    `hollow A=${hollowSec.areaMM2} vs ${expectedHollowArea}`,
  );
  assert.ok(
    Math.abs(hollowSec.ixxMM4 - expectedHollowI) / expectedHollowI < 0.01,
    `hollow Ixx=${hollowSec.ixxMM4} vs ${expectedHollowI}`,
  );
  assert.ok(Math.abs(hollowSec.polarJMM4 - 2 * hollowSec.ixxMM4) < 50);

  // 3. 45° oblique cut through a 20x20x80 square rod => exact area = 400 * sqrt(2) ≈ 565.685 mm^2
  const rodSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
      { id: 'r', kind: 'extrude', sketch: 's', height: 80 },
    ],
  });
  const rod = outputOf(rodSnap, 'r').brep;
  const oblique = computeBrepSectionProperties(rod, {
    origin: [0, 0, 40],
    normal: [0, 1, 1], // 45° tilted plane!
    xAxis: [1, 0, 0],
  });
  assert.equal(oblique.empty, false);
  assert.ok(
    Math.abs(oblique.areaMM2 - 400 * Math.SQRT2) < 0.5,
    `45° oblique area=${oblique.areaMM2} vs ${400 * Math.SQRT2}`,
  );

  // 4. Plane missing the solid cleanly returns empty=true
  const miss = computeBrepSectionProperties(rod, { origin: [0, 0, 500], normal: [0, 0, 1] });
  assert.equal(miss.empty, true);
  assert.equal(miss.areaMM2, 0);
});

test('Polygon Section Properties: asymmetric L-angle non-zero Ixy & Mohr principal axis invariants', () => {
  // Equal-leg L-angle: 40x40 outer, thickness 10 mm
  const lSection = computePolygonSectionProperties([
    [[0, 0], [40, 0], [40, 10], [10, 10], [10, 40], [0, 40]],
  ]);
  // Exact area = 40*10 + 30*10 = 700 mm^2
  // Exact centroid: cx = cy = (400*20 + 300*5) / 700 = 9500 / 700 ≈ 13.57143 mm
  assert.ok(Math.abs(lSection.areaMM2 - 700) < 1e-6);
  assert.ok(Math.abs(lSection.centroid2D[0] - 9500 / 700) < 1e-4);
  assert.ok(Math.abs(lSection.centroid2D[1] - 9500 / 700) < 1e-4);
  // Symmetric about x=y => Ixx == Iyy, Ixy < 0, principal axes at ±45°!
  assert.ok(Math.abs(lSection.ixxMM4 - lSection.iyyMM4) < 1e-4);
  assert.ok(lSection.ixyMM4 < -10000);
  assert.ok(Math.abs(Math.abs(lSection.principalAngleDeg) - 45) < 1e-3);
  assert.ok(lSection.iPrincipalMaxMM4 > lSection.ixxMM4);
  assert.ok(lSection.iPrincipalMinMM4 < lSection.ixxMM4);
  assert.ok(Math.abs(lSection.iPrincipalMaxMM4 + lSection.iPrincipalMinMM4 - lSection.polarJMM4) < 1e-4);
});
