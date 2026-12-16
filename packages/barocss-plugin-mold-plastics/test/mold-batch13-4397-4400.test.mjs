import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, transformBrep } from '@barocss/cad';
import { createBoxBrep, createCylinderBrep } from '@barocss/cad/api';
import { buildMoldToolingSplit, extractPartingLine } from '../src/index.ts';

test('#4397 [P1]: buildMoldToolingSplit 4-way orthogonal side-cores exclusively capture their own side-holes without die-lock', () => {
  const base4 = createBoxBrep(60, 60, 30);
  const hNegX = transformBrep(createCylinderBrep(5, 18), { matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0], offset: [-2, 30, 15] });
  const hPosX = transformBrep(createCylinderBrep(4, 18), { matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0], offset: [44, 30, 15] });
  const hNegY = transformBrep(createCylinderBrep(4.5, 18), { matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0], offset: [30, -2, 15] });
  const hPosY = transformBrep(createCylinderBrep(3.5, 18), { matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0], offset: [30, 44, 15] });

  let p4 = booleanAnalytic(base4, hNegX, 'difference');
  p4 = booleanAnalytic(p4, hPosX, 'difference');
  p4 = booleanAnalytic(p4, hNegY, 'difference');
  p4 = booleanAnalytic(p4, hPosY, 'difference');

  const sp4 = buildMoldToolingSplit({
    part: p4,
    pullDirection: [0, 0, 1],
    sideCoreDirections: [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0]],
  });

  assert.equal(sp4.strictValid.cavity, true);
  assert.equal(sp4.strictValid.core, true);
  assert.equal(sp4.strictValid.sideCores, true);
  assert.equal(sp4.sideCoreSolids.length, 4);

  const bbox = (brep) => {
    const xs = brep.vertices.map(v => v.point[0]);
    const ys = brep.vertices.map(v => v.point[1]);
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  };
  const b0 = bbox(sp4.sideCoreSolids[0].solid); // -X hole (x in [0..16], y in [25..35])
  const b1 = bbox(sp4.sideCoreSolids[1].solid); // +X hole (x in [44..60], y in [26..34])
  const b2 = bbox(sp4.sideCoreSolids[2].solid); // -Y hole (y in [0..16], x in [25.5..34.5])
  const b3 = bbox(sp4.sideCoreSolids[3].solid); // +Y hole (y in [44..60], x in [26.5..33.5])

  assert.ok(b0.maxX > 10 && b0.maxX < 25, `side_core_0 (-X) must not invade orthogonal Y holes: maxX=${b0.maxX}`);
  assert.ok(b1.minX > 35 && b1.minX < 50, `side_core_1 (+X) must enter +X hole only: minX=${b1.minX}`);
  assert.ok(b2.maxY > 10 && b2.maxY < 25, `side_core_2 (-Y) must enter -Y hole: maxY=${b2.maxY}`);
  assert.ok(b3.minY > 35 && b3.minY < 50, `side_core_3 (+Y) must enter +Y hole: minY=${b3.minY}`);
});

test('#4400 [P1]: extractPartingLine bridges vertical-vertical riser edges on stepped non-planar parts into one closed 3D loop', () => {
  const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const left = createBoxBrep(30, 40, 12);
  const right = transformBrep(createBoxBrep(30, 40, 12), { matrix: I3, offset: [30, 0, 8] });
  const stepped = booleanAnalytic(left, right, 'union');

  const pl = extractPartingLine(stepped, [0, 0, 1], 1.5);
  assert.equal(pl.closed, true);
  assert.ok(pl.edgeIds.length >= 8, `expected >= 8 edges including vertical risers, got ${pl.edgeIds.length}`);
  const xs = pl.polyline.map(p => p[0]);
  const zs = pl.polyline.map(p => p[2]);
  assert.ok(Math.min(...xs) <= 0.1 && Math.max(...xs) >= 59.9, `expected full X span [0..60], got [${Math.min(...xs)}, ${Math.max(...xs)}]`);
  assert.ok(Math.max(...zs) - Math.min(...zs) >= 7.9, `expected non-planar step Z span ~8mm, got ${Math.max(...zs) - Math.min(...zs)}`);
  assert.ok(pl.nonPlanarAmplitudeMM >= 7.9, `expected nonPlanarAmplitudeMM >= 7.9, got ${pl.nonPlanarAmplitudeMM}`);
});
