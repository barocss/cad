import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { part, Plane, Sketch, Location } from '../dist/api/index.js';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

describe('Wave 18 (#4994): Plane-vs-NURBS SSI adaptive refinement near torus inner-equator saddle', () => {
  const torus = evaluateCadPart(
    part('torus')
      .revolve(
        new Sketch({ profile: 'circle', center: [18, 0], radius: 6, plane: Plane.XZ.data }),
        { axis: 'y', deg: 360 },
      )
      .doc,
  ).outputs[0].brep;
  const torusVol = brepMassProperties(torus, 1).volume;

  const yLevels = [11.9995, 12.0001, 12.0005, 12.001];

  for (const y of yLevels) {
    it(`subtracting planar box at y=${y} near torus inner-equator saddle (0, 12, 0) passes strict checkBrep`, () => {
      const cutter = evaluateCadPart(
        part('cutter')
          .box({ w: 60, d: 30, h: 60 })
          .moved(Location.of({ position: [-30, y, -30] }))
          .doc,
      ).outputs[0].brep;

      const result = booleanAnalytic(torus, cutter, 'difference');
      const chk = checkBrep(result, { strict: true });
      assert.equal(chk.valid, true, `y=${y}: expected valid strict B-Rep, got: ${chk.issues.join('; ')}`);
      assert.ok(
        chk.maximumEdgeSurfaceGap <= 2e-5,
        `y=${y}: expected maximumEdgeSurfaceGap <= 2e-5 mm, got ${chk.maximumEdgeSurfaceGap}`,
      );
      const vol = brepMassProperties(result, 1).volume;
      assert.ok(
        Number.isFinite(vol) && vol > 0 && vol < torusVol,
        `y=${y}: expected 0 < volume < ${torusVol.toFixed(1)}, got ${vol}`,
      );
    });
  }
});
