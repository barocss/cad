import test from 'node:test';
import assert from 'node:assert/strict';

import {
  boundaryFillSolid,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  inspectBoundaryFillCells,
  prismaticFromProfile,
} from '../dist/index.js';

function makeBox(minX, maxX, minY, maxY, minZ, maxZ, tag = 'box') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [minX, minY] },
        { kind: 'line', start: [maxX, minY] },
        { kind: 'line', start: [maxX, maxY] },
        { kind: 'line', start: [minX, maxY] },
      ],
      from: minZ,
      height: maxZ - minZ,
      tag,
    }),
    { id: tag },
  );
}

test('boundary-fill (#3760): 360-degree curved cylindrical boundary sliced by planes and nested cylinder cavity compute exact positive volumes', () => {
  // Cylinder R = 10, Z in [0, 20] sliced by z = 2 and z = 18 -> middle cell height 16 (vol = pi * 100 * 16)
  const cyl = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-10, 0], center: [0, 0], direction: 'ccw' },
      ],
      from: 0,
      height: 20,
      tag: 'cyl360',
    }),
    { id: 'cyl360' },
  );

  const inputs = [
    { kind: 'brep', brep: cyl },
    { kind: 'plane', origin: [0, 0, 2], normal: [0, 0, 1], name: 'bot' },
    { kind: 'plane', origin: [0, 0, 18], normal: [0, 0, 1], name: 'top' },
  ];

  const expectedMidVol = Math.PI * 10 * 10 * 16;
  const cells = inspectBoundaryFillCells(inputs);
  assert.equal(cells.length, 3, `expected 3 cylindrical slices (bottom/middle/top), got ${cells.length}`);
  assert.ok(
    Math.abs(cells[0].volume - expectedMidVol) / expectedMidVol < 0.05,
    `expected middle cylinder cell volume ~${expectedMidVol.toFixed(1)}, got ${cells[0].volume.toFixed(1)}`,
  );

  const filled = boundaryFillSolid(inputs, 'largest', { id: 'bf_cyl360' });
  assert.equal(filled.strictValid, true);
  assert.equal(checkBrep(filled.brep, { strict: true }).valid, true);
  assert.ok(
    Math.abs(filled.volume - expectedMidVol) / expectedMidVol < 1e-4,
    `expected exact analytic B-rep volume ${expectedMidVol.toFixed(2)}, got ${filled.volume.toFixed(2)}`,
  );

  // Nested cylindrical cavity (R=10, H=20) inside [0..60]^3 box -> hollow wall with 2 shells & exact volume 60^3 - pi*100*20
  const outerBox = makeBox(0, 60, 0, 60, 0, 60, 'outer_c');
  const innerCyl = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [40, 30], center: [30, 30], direction: 'ccw' },
        { kind: 'arc', start: [20, 30], center: [30, 30], direction: 'ccw' },
      ],
      from: 20,
      height: 20,
      tag: 'inner_cyl',
    }),
    { id: 'inner_cyl' },
  );
  const hollowCyl = boundaryFillSolid(
    [{ kind: 'brep', brep: outerBox }, { kind: 'brep', brep: innerCyl }],
    { seedPoints: [[5, 30, 30]] },
    { id: 'bf_hollow_cyl' },
  );
  const expectedHollowCylVol = 60 ** 3 - Math.PI * 100 * 20;
  assert.equal(hollowCyl.strictValid, true);
  assert.equal(checkBrep(hollowCyl.brep, { strict: true }).valid, true);
  assert.equal(hollowCyl.brep.bodies[0].shells.length, 2, 'hollow box with cylinder cavity must have 2 shells');
  assert.ok(
    Math.abs(hollowCyl.volume - expectedHollowCylVol) < 1e-2,
    `hollow cyl-in-box volume ${hollowCyl.volume} vs ${expectedHollowCylVol}`,
  );
});

test('boundary-fill (#3760): concentric nested boxes produce BOTH hollow outer wall cell (with cavity shell) and inner core cell', () => {
  // Outer box [0..60]^3 (216,000 mm^3) + concentric inner box [15..45]^3 (27,000 mm^3)
  const outerBox = makeBox(0, 60, 0, 60, 0, 60, 'outer');
  const innerBox = makeBox(15, 45, 15, 45, 15, 45, 'inner');
  const inputs = [
    { kind: 'brep', brep: outerBox },
    { kind: 'brep', brep: innerBox },
  ];

  const cells = inspectBoundaryFillCells(inputs);
  assert.equal(cells.length, 2, `expected 2 cells (hollow wall + inner core), got ${cells.length}`);
  // Largest-first sorting: index 0 = hollow outer wall (189,000), index 1 = inner core (27,000)
  assert.ok(Math.abs(cells[0].volume - 189000) < 1e-1, `expected hollow cell volume 189000, got ${cells[0].volume}`);
  assert.equal(cells[0].faceCount, 12, `expected 12 faces (6 outer + 6 cavity), got ${cells[0].faceCount}`);
  assert.ok(Math.abs(cells[1].volume - 27000) < 1e-1, `expected inner core volume 27000, got ${cells[1].volume}`);
  assert.equal(cells[1].faceCount, 6);

  // 1. Select hollow outer wall cell by seed point inside wall thickness (5, 30, 30)
  const hollow = boundaryFillSolid(inputs, { seedPoints: [[5, 30, 30]] }, { id: 'bf_hollow' });
  assert.equal(hollow.strictValid, true);
  assert.equal(checkBrep(hollow.brep, { strict: true }).valid, true);
  assert.equal(hollow.brep.bodies.length, 1);
  assert.equal(hollow.brep.bodies[0].shells.length, 2, 'hollow solid must have 1 outer shell + 1 inner cavity shell');
  assert.ok(Math.abs(hollow.volume - 189000) < 1e-1, `hollow solid volume ${hollow.volume} vs 189000`);
  assert.ok(Math.abs(brepMassProperties(hollow.brep, 1).volume - 189000) < 1e-1);

  // 2. Select inner core cell by seed point inside core (30, 30, 30)
  const core = boundaryFillSolid(inputs, { seedPoints: [[30, 30, 30]] }, { id: 'bf_core' });
  assert.equal(core.strictValid, true);
  assert.equal(checkBrep(core.brep, { strict: true }).valid, true);
  assert.equal(core.brep.bodies[0].shells.length, 1);
  assert.ok(Math.abs(core.volume - 27000) < 1e-1, `core solid volume ${core.volume} vs 27000`);

  // 3. Select BOTH cells ('all') -> shared cavity faces cancel out into a single solid [0..60]^3 (216,000 mm^3)
  const merged = boundaryFillSolid(inputs, 'all', { id: 'bf_merged' });
  assert.equal(merged.strictValid, true);
  assert.equal(checkBrep(merged.brep, { strict: true }).valid, true);
  assert.equal(merged.brep.bodies[0].shells.length, 1, 'merging hollow wall + core must cancel shared cavity shell');
  assert.ok(Math.abs(merged.volume - 216000) < 1e-1, `merged volume ${merged.volume} vs 216000`);
});

test('boundary-fill (#3760): off-center nested cavity computes exact hollow centroid and volume', () => {
  // Outer [0..60]^3 (vol 216,000, center [30,30,30]) minus off-center inner [5..25]x[10..30]x[10..30] (vol 8,000, center [15,20,20])
  const outerBox = makeBox(0, 60, 0, 60, 0, 60, 'outer2');
  const offInner = makeBox(5, 25, 10, 30, 10, 30, 'offinner');
  const cells = inspectBoundaryFillCells([
    { kind: 'brep', brep: outerBox },
    { kind: 'brep', brep: offInner },
  ]);
  assert.equal(cells.length, 2);
  const hollowVol = 216000 - 8000;
  const expectedCx = (216000 * 30 - 8000 * 15) / hollowVol;
  const expectedCy = (216000 * 30 - 8000 * 20) / hollowVol;
  const expectedCz = (216000 * 30 - 8000 * 20) / hollowVol;
  assert.ok(Math.abs(cells[0].volume - hollowVol) < 1e-1);
  assert.ok(Math.abs(cells[0].centroid[0] - expectedCx) < 1e-2, `cx ${cells[0].centroid[0]} vs ${expectedCx}`);
  assert.ok(Math.abs(cells[0].centroid[1] - expectedCy) < 1e-2, `cy ${cells[0].centroid[1]} vs ${expectedCy}`);
  assert.ok(Math.abs(cells[0].centroid[2] - expectedCz) < 1e-2, `cz ${cells[0].centroid[2]} vs ${expectedCz}`);
});
