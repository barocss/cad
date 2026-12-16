import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, evaluateCadPart, emptyCadPart, checkBrep } from '@barocss/cad';
import { classifyMoldFaces, buildMoldToolingSplit } from '../src/index.ts';

test('#4355: horizontal cylindrical side-hole is classified as undercut (not straddle) and produces real in-bore side-core', () => {
  // 40x30x20 block with a horizontal Ø8 through-hole along X at (y=15, z=10)
  const block = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  }).outputs[0].brep;
  const pin = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'skp', kind: 'sketch', plane: { origin: [-5, 15, 10], normal: [1, 0, 0], xAxis: [0, 1, 0] }, profile: 'circle', center: [0, 0], radius: 4 },
      { id: 'exp', kind: 'extrude', sketch: 'skp', height: 50 },
    ],
  }).outputs[0].brep;
  const partWithSideHole = booleanAnalytic(block, pin, 'difference', 'side_hole_part');
  assert.equal(checkBrep(partWithSideHole, { strict: true }).valid, true);

  const cls = classifyMoldFaces(partWithSideHole, [0, 0, 1]);
  const undercuts = cls.filter(c => c.category === 'undercut');
  assert.ok(undercuts.length >= 1, `expected horizontal side-hole cylinder classified as undercut, got categories: ${cls.map(c => c.category).join(',')}`);

  const split = buildMoldToolingSplit({
    part: partWithSideHole,
    pullDirection: [0, 0, 1],
    sideCoreDirections: [[1, 0, 0]],
  });
  assert.ok(split.sideCoreSolids.length >= 1, 'expected at least one side core for horizontal side hole');
  // Verify the side-core actually enters the block X range [0, 40] (not a dummy external block!)
  const sc = split.sideCoreSolids[0].solid;
  assert.equal(checkBrep(sc, { strict: true }).valid, true);
  const xs = sc.vertices.map(v => v.point[0]);
  const maxX = Math.max(...xs);
  const minX = Math.min(...xs);
  assert.ok(maxX > 1 && minX < 39, `side core X range [${minX}, ${maxX}] must penetrate into the side hole inside [0, 40]`);
});
