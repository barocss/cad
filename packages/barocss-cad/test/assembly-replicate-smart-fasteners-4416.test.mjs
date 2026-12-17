import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, evaluateCadPart, outputOf, transformBrep } from '../dist/index.js';
import {
  extractCylindricalHolesFromBrep,
  matchHolePatternForReplicate,
  generateSmartFastenerMates,
  flattenSmartFastenerMates,
} from '../dist/assembly/index.js';

function translateBrep(brep, dx, dy, dz) {
  return transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [dx, dy, dz] });
}

function makeBox(dx, dy, dz) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-dx / 2, -dy / 2], max: [dx / 2, dy / 2] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return outputOf(snap, 'b').brep;
}

function makeCylinder(radius, height, cx = 0, cy = 0, z0 = 0) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [cx, cy], radius },
      { id: 'c', kind: 'extrude', sketch: 'sk', height },
    ],
  });
  const b = outputOf(snap, 'c').brep;
  return z0 === 0 ? b : translateBrep(b, 0, 0, z0);
}

test('#4416: extractCylindricalHolesFromBrep, matchHolePatternForReplicate & generateSmartFastenerMates on 4-hole plate', () => {
  let plate = makeBox(100, 60, 10);
  const holeCenters = [
    [-35, -15],
    [35, -15],
    [35, 15],
    [-35, 15],
  ];
  for (const [hx, hy] of holeCenters) {
    const hole = makeCylinder(3, 14, hx, hy, -2);
    const res = booleanAnalytic(plate, hole, 'difference');
    plate = res.brep ?? res;
  }

  const holes = extractCylindricalHolesFromBrep(plate, 'plate');
  assert.ok(holes.length >= 4, `expected at least 4 cylindrical hole faces, got ${holes.length}`);

  const seed = holes[0];
  const matched = matchHolePatternForReplicate(seed, [{ occurrenceId: 'plate', brep: plate }], {
    radiusTolMM: 0.1,
    depthTolMM: 0.5,
  });
  assert.equal(matched.length, 4, `expected 4 matched r=3 holes, got ${matched.length}`);
  for (const h of matched) {
    assert.ok(Math.abs(h.radiusMM - 3) < 1e-3);
    assert.ok(Math.abs(Math.abs(h.axis[2]) - 1) < 1e-3);
  }

  const placements = generateSmartFastenerMates(
    {
      fastenerIdPrefix: 'bolt_m6',
      fastenerCylFace: 'shank',
      fastenerSeatFace: 'head_seat',
      targetEntryFace: 'top',
    },
    matched,
  );
  assert.equal(placements.length, 4);
  const flatMates = flattenSmartFastenerMates(placements);
  assert.equal(flatMates.length, 8);
  assert.equal(flatMates.filter(m => m.kind === 'concentric').length, 4);
  assert.equal(flatMates.filter(m => m.kind === 'coincident').length, 4);
});
