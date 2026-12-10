import test from 'node:test';
import assert from 'node:assert/strict';

import { compareBreps } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';

function makeBox(w, d, h) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'b', kind: 'extrude', sketch: 's', height: h },
    ],
  });
  return outputOf(snap, 'b').brep;
}

test('Model Compare (compareBreps): identical revisions, +3 mm height ECO, added boss & cut bore classification', () => {
  const revA = makeBox(40, 30, 20);

  // 1. Identical self-comparison
  const same = compareBreps(revA, revA);
  assert.equal(same.identical, true);
  assert.ok(same.hausdorffMM < 1e-6);
  assert.ok(Math.abs(same.deltaVolumeMM3) < 1e-6);
  assert.equal(same.summary.unchangedA, 6);
  assert.equal(same.summary.unchangedB, 6);
  assert.equal(same.hotspots.length, 0);

  // 2. Height ECO: 40x30x20 -> 40x30x23 (+3 mm on top)
  const revHeight = makeBox(40, 30, 23);
  const diffH = compareBreps(revA, revHeight, { toleranceMM: 0.05 });
  assert.equal(diffH.identical, false);
  assert.ok(Math.abs(diffH.hausdorffMM - 3.0) < 0.05, `expected hausdorff 3.0 mm, got ${diffH.hausdorffMM}`);
  assert.ok(Math.abs(diffH.deltaVolumeMM3 - 3600) < 1e-2);
  assert.ok(Math.abs(diffH.deltaBboxExtents[2] - 3.0) < 1e-3);
  assert.equal(diffH.summary.unchangedA, 5); // bottom + 4 sidewalls of A lie completely on B's boundary
  assert.equal(diffH.summary.removedA, 1); // old z=20 top face shifted away
  assert.equal(diffH.summary.unchangedB, 1); // bottom face unchanged
  assert.equal(diffH.summary.addedB, 1); // new z=23 top face added
  assert.equal(diffH.summary.modifiedB, 4); // 4 vertical sidewalls extended by +3 mm

  // 3. Added cylindrical boss on top (R=6, H=8 => +pi*36*8 ≈ +904.78 mm^3)
  const bossSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      {
        id: 'skBoss',
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        center: [20, 15],
        radius: 6,
      },
      { id: 'boss', kind: 'extrude', sketch: 'skBoss', height: 8 },
      { id: 'part', kind: 'union', target: 'b', tool: 'boss' },
    ],
  });
  const revBoss = outputOf(bossSnap, 'part').brep;
  const diffBoss = compareBreps(revA, revBoss, { toleranceMM: 0.05 });
  assert.equal(diffBoss.identical, false);
  assert.ok(Math.abs(diffBoss.deltaVolumeMM3 - Math.PI * 36 * 8) < 2.0);
  assert.ok(Math.abs(diffBoss.hausdorffMM - 8.0) < 0.15, `expected hausdorff ~8 mm, got ${diffBoss.hausdorffMM}`);
  assert.ok(diffBoss.summary.unchangedA >= 5); // bottom + 4 sides untouched
  assert.ok(diffBoss.hotspots.some((h) => h.materialChange === 'added' && h.deviationMM > 7.5));

  // 4. Cut cylindrical through-bore (R=5, H=20 => -pi*25*20 ≈ -1570.8 mm^3)
  const holeSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      {
        id: 'skHole',
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [0, 0, -2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        center: [20, 15],
        radius: 5,
      },
      { id: 'hole', kind: 'extrude', sketch: 'skHole', height: 24 },
      { id: 'part', kind: 'difference', target: 'b', tool: 'hole' },
    ],
  });
  const revHole = outputOf(holeSnap, 'part').brep;
  const diffHole = compareBreps(revA, revHole, { toleranceMM: 0.05 });
  assert.equal(diffHole.identical, false);
  assert.ok(Math.abs(diffHole.deltaVolumeMM3 + Math.PI * 25 * 20) < 2.0);
  assert.ok(diffHole.summary.unchangedA >= 4); // 4 outer vertical walls untouched
  assert.ok(diffHole.hotspots.some((h) => h.materialChange === 'removed' && h.deviationMM > 4.0));
});
