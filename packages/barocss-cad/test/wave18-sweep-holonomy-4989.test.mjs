import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  sweepSolid,
} from '../dist/index.js';

function makeClosedPolylineCurve(id, pts) {
  const knots = [0, 0];
  for (let i = 1; i < pts.length - 1; i++) knots.push(i);
  knots.push(pts.length - 1, pts.length - 1);
  return {
    id,
    kind: 'curve',
    degree: 1,
    knots,
    controlPoints: pts,
    weights: pts.map(() => 1),
  };
}

function makeRegularPolygon(radius, sides) {
  return Array.from({ length: sides }, (_, i) => [
    radius * Math.cos((2 * Math.PI * i) / sides),
    radius * Math.sin((2 * Math.PI * i) / sides),
  ]);
}

describe('Wave 18 (#4989): Closed 3D cornered sweep spherical holonomy twist reconciliation', () => {
  // 6-segment non-planar 3D closed loop with 90° spherical holonomy
  const loop90 = makeClosedPolylineCurve('loop90', [
    [0, 0, 0],
    [40, 0, 0],
    [40, 40, 0],
    [40, 40, 40],
    [0, 0, 40],
    [0, 40, 40],
    [0, 0, 0],
  ]);

  // 6-segment non-planar 3D closed loop with -135° spherical holonomy
  const loop135 = makeClosedPolylineCurve('loop135', [
    [0, 0, 0],
    [40, 0, 0],
    [40, 40, 0],
    [40, 40, 40],
    [0, 0, 40],
    [20, 20, 0],
    [0, 0, 0],
  ]);

  it('produces a strictly valid hollow B-Rep for a 6-segment 3D loop with 90° holonomy', () => {
    const outer = makeRegularPolygon(4, 16);
    const hole = makeRegularPolygon(2.5, 16);
    const brep = sweepSolid({
      id: 'hollow_loop90',
      outer,
      holes: [hole],
      xAxis: [0, 1, 0],
      yAxis: [0, 0, 1],
      path: loop90,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `expected valid B-Rep, got: ${chk.issues.join('; ')}`);
    assert.equal(brep.shells.length, 2);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(Number.isFinite(vol) && vol > 5000, `expected positive hollow volume, got ${vol}`);
  });

  it('produces a strictly valid hollow B-Rep for a 6-segment 3D loop with -135° holonomy', () => {
    const outer = [[-4, -4], [4, -4], [4, 4], [-4, 4]];
    const hole = [[-2.5, -2.5], [2.5, -2.5], [2.5, 2.5], [-2.5, 2.5]];
    const brep = sweepSolid({
      id: 'hollow_loop135',
      outer,
      holes: [hole],
      xAxis: [0, 1, 0],
      yAxis: [0, 0, 1],
      path: loop135,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `expected valid B-Rep, got: ${chk.issues.join('; ')}`);
    assert.equal(brep.shells.length, 2);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(Number.isFinite(vol) && vol > 5000, `expected positive hollow volume, got ${vol}`);
  });

  it('preserves faithful cross-section dimensions on solid closed 3D cornered loops (no straight-span pinch)', () => {
    const outer = makeRegularPolygon(4, 16);
    for (const [label, path] of [['90deg', loop90], ['135deg', loop135]]) {
      const brep = sweepSolid({
        id: `solid_${label}`,
        outer,
        xAxis: [0, 1, 0],
        yAxis: [0, 0, 1],
        path,
      });
      const chk = checkBrep(brep, { strict: true });
      assert.equal(chk.valid, true, `${label}: expected valid solid B-Rep, got: ${chk.issues.join('; ')}`);
      const vMap = new Map(brep.vertices.map((v) => [v.id, v.point]));
      let minSpan0MidR = Infinity;
      let checked = 0;
      for (const e of brep.edges) {
        const p0 = vMap.get(e.vertices[0]);
        const p1 = vMap.get(e.vertices[1]);
        if (!p0 || !p1) continue;
        // Edges spanning between consecutive rings along span 0 ([0,0,0] -> [40,0,0])
        if (
          Math.min(p0[0], p1[0]) >= -4.5
          && Math.max(p0[0], p1[0]) >= 5
          && Math.max(p0[0], p1[0]) <= 25
          && Math.abs(p1[0] - p0[0]) > 0.5
        ) {
          const midY = 0.5 * (p0[1] + p1[1]);
          const midZ = 0.5 * (p0[2] + p1[2]);
          const r = Math.hypot(midY, midZ);
          if (r < minSpan0MidR) minSpan0MidR = r;
          checked++;
        }
      }
      assert.ok(checked > 0, `${label}: expected span-0 longitudinal edges`);
      // Unpinched 16-gon of radius 4 has edge-midpoint radius >= 4 * cos(pi/16) ≈ 3.92 mm
      assert.ok(
        minSpan0MidR >= 3.85,
        `${label}: expected unpinched span-0 cross-section radius >= 3.85 mm, got ${minSpan0MidR.toFixed(4)} mm`,
      );
    }
  });
});
