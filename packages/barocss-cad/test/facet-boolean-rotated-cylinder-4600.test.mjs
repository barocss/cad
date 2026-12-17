import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  facetBoolean,
  facetBrepFromTriangles,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const evalBrep = (p) => [...evaluateCadPart(p.document).outputs.values()].at(-1).brep;

function rotXYZ(ax, ay, az) {
  const [cx, sx, cy, sy, cz, sz] = [
    Math.cos(ax), Math.sin(ax), Math.cos(ay), Math.sin(ay), Math.cos(az), Math.sin(az),
  ];
  return [
    cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
    cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
    -sy, sx * cy, cx * cy,
  ];
}

describe('#4600: facetBoolean with 3D rotated cylinder tool', () => {
  it('retains re-charted curved surface and passes strict B-Rep check across union, difference, and intersection', () => {
    const box = evalBrep(part().box({ w: 26, d: 26, h: 18 }));
    const mesh = tessellateBrep(box);
    const mBrep = facetBrepFromTriangles(mesh.positions, mesh.indices, { id: 'm_box' });
    const cylRot = transformBrep(evalBrep(part().cylinder({ r: 6, h: 36 })), {
      matrix: rotXYZ(0.35, 0.25, 0.4),
      offset: [0, 0, -4],
    });

    const vA = brepMassProperties(mBrep, 1).volume;
    const vB = brepMassProperties(cylRot, 1).volume;

    for (const segmentsPerQuarter of [32, 64]) {
      const vols = {};
      for (const op of ['union', 'difference', 'intersection']) {
        const res = facetBoolean(mBrep, cylRot, op, { id: `fb_${op}_${segmentsPerQuarter}`, segmentsPerQuarter });
        const strict = checkBrep(res, { strict: true });
        assert.equal(strict.valid, true, `spq=${segmentsPerQuarter} ${op} failed strict check: ${strict.issues.join('; ')}`);
        vols[op] = brepMassProperties(res, 1).volume;
      }
      assert.ok(Math.abs(vols.union + vols.intersection - (vA + vB)) < 1e-1, `spq=${segmentsPerQuarter} union+inter conservation`);
      assert.ok(Math.abs(vols.difference - (vA - vols.intersection)) < 1e-1, `spq=${segmentsPerQuarter} diff conservation`);
    }
  });
});
