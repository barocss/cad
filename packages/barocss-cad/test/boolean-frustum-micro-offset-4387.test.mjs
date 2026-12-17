import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, brepMassProperties, checkBrep, evaluateCadPart } from '../dist/index.js';
import { Location, Plane, part, sketch } from '../dist/api/index.js';

function makeFrustum(dx) {
  let p = part('cone').revolve(
    sketch(Plane.XZ).moveTo([0, 0]).lineTo([12, 0]).lineTo([4, 24]).lineTo([0, 24]).close(),
    { axis: 'y', angle: 360 },
  );
  if (dx !== 0) p = p.moved(Location.of({ position: [dx, 0, 0] }));
  return evaluateCadPart(p.doc).outputs[0].brep;
}

test('#4387: micro-shifted identical frustums (dx in [1e-4..1.0] mm) pass union, difference, and intersection with strict B-Rep and volume conservation', () => {
  const c0 = makeFrustum(0);
  const v0 = brepMassProperties(c0, 1).volume;

  for (const dx of [1e-4, 1e-3, 5e-3, 1e-2, 0.015, 0.1, 1.0]) {
    const c1 = makeFrustum(dx);
    const vols = {};
    for (const op of ['union', 'difference', 'intersection']) {
      const res = booleanAnalytic(c0, c1, op);
      const rep = checkBrep(res, { strict: true });
      assert.equal(rep.valid, true, `dx=${dx} ${op}: ${JSON.stringify(rep.issues)}`);
      vols[op] = brepMassProperties(res, 1).volume;
    }
    assert.ok(vols.difference > 0, `dx=${dx}: expected positive difference volume`);
    assert.ok(
      Math.abs(vols.difference + vols.intersection - v0) < 1e-4,
      `dx=${dx}: V(diff)+V(inter)=${vols.difference + vols.intersection} vs ${v0}`,
    );
    assert.ok(
      Math.abs(vols.union + vols.intersection - 2 * v0) < 1e-4,
      `dx=${dx}: V(union)+V(inter)=${vols.union + vols.intersection} vs ${2 * v0}`,
    );
  }
});
