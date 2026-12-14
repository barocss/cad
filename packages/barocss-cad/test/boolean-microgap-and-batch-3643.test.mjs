import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  revolveProfile,
  transformBrep,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/index.js';
import { booleanAnalyticBatch } from '../dist/brep/analytic-boolean.js';

function boxAt(x0, y0, z0, sx, sy, sz, id) {
  const b = createBoxBrep(sx, sy, sz, { id });
  return transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [x0, y0, z0] });
}

function cylAt(cx, cy, z0, r, h, id) {
  const c = createCylinderBrep(r, h, { id });
  return transformBrep(c, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [cx, cy, z0] });
}

function sphereAt(cx, cy, cz, r, id) {
  const s = revolveProfile({
    id,
    profile: [
      { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, r] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  return transformBrep(s, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [cx, cy, cz] });
}

describe('Analytic Boolean Micro-Gap Dead-Zone & Batch Enclosing Bounds (#3643)', () => {
  it('1. booleanAnalytic handles micro-gap offsets (1e-6 .. 1e-5 mm) cleanly with strict manifold validity & exact volume', () => {
    for (const eps of [1e-6, 2e-6, 5e-6, 1e-5]) {
      const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
      const b = boxAt(10, eps, eps, 20, 20, 20, 'b');

      const u = booleanAnalytic(a, b, 'union');
      assert.equal(checkBrep(u, { strict: true }).valid, true, `union invalid at eps=${eps}`);
      const expectedOverlap = 10 * (20 - eps) * (20 - eps);
      const expectedUnion = 16000 - expectedOverlap;
      const uVol = brepMassProperties(u, 1).volume;
      assert.ok(Math.abs(uVol - expectedUnion) / expectedUnion < 1e-6, `union vol=${uVol} vs ${expectedUnion}`);

      const d = booleanAnalytic(a, b, 'difference');
      assert.equal(checkBrep(d, { strict: true }).valid, true, `difference invalid at eps=${eps}`);
      const expectedDiff = 8000 - expectedOverlap;
      const dVol = brepMassProperties(d, 1).volume;
      assert.ok(Math.abs(dVol - expectedDiff) / expectedDiff < 1e-6, `diff vol=${dVol} vs ${expectedDiff}`);
    }
  });

  it('2. booleanAnalyticBatch (#3643) detects overlap of intersecting closed cylinders (seam vertices disjoint) for difference & union', () => {
    const plate = boxAt(-30, -20, 0, 60, 40, 10, 'plate');
    // Seam vertices sit at (+3, 0) and (+9, 0) — 6mm apart — while R=6 cylinder bodies overlap across [-3..+3]!
    const c1 = cylAt(-3, 0, -2, 6, 14, 'c1');
    const c2 = cylAt(3, 0, -2, 6, 14, 'c2');

    const diffBatch = booleanAnalyticBatch(plate, [c1, c2], 'difference', { id: 'diff_cyl_3643' });
    const diffSeq = booleanAnalytic(booleanAnalytic(plate, c1, 'difference'), c2, 'difference');
    assert.equal(checkBrep(diffBatch, { strict: true }).valid, true);
    const vBatch = brepMassProperties(diffBatch, 1).volume;
    const vSeq = brepMassProperties(diffSeq, 1).volume;
    assert.ok(Math.abs(vBatch - vSeq) / vSeq < 1e-6, `diff batch=${vBatch} vs seq=${vSeq}`);

    const boss1 = cylAt(-3, 0, 5, 6, 12, 'boss1');
    const boss2 = cylAt(3, 0, 5, 6, 12, 'boss2');
    const unionBatch = booleanAnalyticBatch(plate, [boss1, boss2], 'union', { id: 'union_cyl_3643' });
    const unionSeq = booleanAnalytic(booleanAnalytic(plate, boss1, 'union'), boss2, 'union');
    assert.equal(checkBrep(unionBatch, { strict: true }).valid, true);
    const uvBatch = brepMassProperties(unionBatch, 1).volume;
    const uvSeq = brepMassProperties(unionSeq, 1).volume;
    assert.ok(Math.abs(uvBatch - uvSeq) / uvSeq < 1e-6, `union batch=${uvBatch} vs seq=${uvSeq}`);
  });

  it('3. booleanAnalyticBatch (#3643) detects overlap of intersecting closed spheres (pole vertices disjoint)', () => {
    const block = boxAt(-25, -25, -15, 50, 50, 30, 'block');
    // Pole vertices sit at (-4, 0, ±7) and (+4, 0, ±7) — 8mm apart — while R=7 spheres overlap by 6mm!
    const s1 = sphereAt(-4, 0, 0, 7, 's1');
    const s2 = sphereAt(4, 0, 0, 7, 's2');

    const diffBatch = booleanAnalyticBatch(block, [s1, s2], 'difference', { id: 'diff_sph_3643' });
    const diffSeq = booleanAnalytic(booleanAnalytic(block, s1, 'difference'), s2, 'difference');
    assert.equal(checkBrep(diffBatch, { strict: true }).valid, true);
    const vBatch = brepMassProperties(diffBatch, 1).volume;
    const vSeq = brepMassProperties(diffSeq, 1).volume;
    assert.ok(Math.abs(vBatch - vSeq) / vSeq < 1e-6, `sphere batch=${vBatch} vs seq=${vSeq}`);
  });
});
