import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { part, Plane, Sketch, Location } from '../dist/api/index.js';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  transformBrep,
} from '../dist/index.js';

function brepVol(brep) {
  return brepMassProperties(brep, 1).volume;
}

function makeCyl(r, h) {
  return evaluateCadPart(part('cyl').cylinder({ r, h }).doc).outputs[0].brep;
}

function makeSideSlotTool(delta) {
  // 2 mm deep side slot (x in [19, 23], z in [2, 12]) whose +Y wall sits at y = -delta
  const toolPart = part('slot_tool')
    .extrude(
      new Sketch({
        profile: 'polygon',
        points: [[-5 - delta, 2], [-delta, 2], [-delta, 12], [-5 - delta, 12]],
        plane: Plane.YZ.data,
      }),
      { h: 4 },
    )
    .moved(Location.of({ position: [19, 0, 0] }));
  return evaluateCadPart(toolPart.doc).outputs[0].brep;
}

describe('Wave 14 (#4986): Cylinder seam spanning shorter planar tool face micro-gap retry', () => {
  const deltas = [0, 1e-9, 1e-7, 1e-6, 2e-6, 5e-6, 1e-5, 2e-5, 1e-4];

  for (const delta of deltas) {
    it(`Z-axis cylinder (z=[0,14]) subtract & union with side slot (y=-delta, z=[2,12]) at delta=${delta}`, () => {
      const cyl = makeCyl(21, 14);
      const tool = makeSideSlotTool(delta);

      const volA = brepVol(cyl);
      const volB = brepVol(tool);

      const diff = booleanAnalytic(cyl, tool, 'difference');
      assert.equal(checkBrep(diff, { strict: true }).valid, true, `subtract strict check failed at delta=${delta}`);

      const uni = booleanAnalytic(cyl, tool, 'union');
      assert.equal(checkBrep(uni, { strict: true }).valid, true, `union strict check failed at delta=${delta}`);

      const inter = booleanAnalytic(cyl, tool, 'intersection');
      assert.equal(checkBrep(inter, { strict: true }).valid, true, `intersect strict check failed at delta=${delta}`);

      const volDiff = brepVol(diff);
      const volUni = brepVol(uni);
      const volInter = brepVol(inter);

      assert.ok(
        Math.abs(volDiff + volInter - volA) < 1e-4,
        `subtract volume conservation failed at delta=${delta}: ${volDiff} + ${volInter} vs ${volA}`,
      );
      assert.ok(
        Math.abs(volUni + volInter - (volA + volB)) < 1e-4,
        `union volume conservation failed at delta=${delta}: ${volUni} + ${volInter} vs ${volA + volB}`,
      );
    });
  }

  it('Rotated X-axis cylinder seam spanning shorter planar tool face at delta=5e-6', () => {
    const rotY90 = {
      matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    };
    const cyl = transformBrep(makeCyl(21, 14), rotY90);
    const tool = transformBrep(makeSideSlotTool(5e-6), rotY90);

    const diff = booleanAnalytic(cyl, tool, 'difference');
    assert.equal(checkBrep(diff, { strict: true }).valid, true);
    const uni = booleanAnalytic(cyl, tool, 'union');
    assert.equal(checkBrep(uni, { strict: true }).valid, true);
  });
});
