import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
} from '@barocss/cad';
import { plasticMountingBoss } from '../src/index.ts';

test('#4299: plasticMountingBoss with default +Z plane normal (omitted uAxis) uses canonical u=[1,0,0], v=[0,1,0]', () => {
  const enclosure = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-30, -25], max: [30, 25] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.top'], thickness: 2 },
    ],
  }).outputs[0].brep;

  assert.equal(checkBrep(enclosure, { strict: true }).valid, true);
  const baseVol = brepMassProperties(enclosure, 1).volume;

  // Place boss at [10, 5] on floor z=2 with ONLY origin & normal (no explicit uAxis)
  const res = plasticMountingBoss(enclosure, {
    id: 'boss_4299',
    plane: { origin: [0, 0, 2], normal: [0, 0, 1] },
    center: [10, 5],
    outerDiameter: 7,
    holeDiameter: 3.2,
    height: 10,
    holeDepth: 8,
    gussetCount: 4,
    gussetThickness: 1.2,
  });

  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `boss strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
  const newVol = brepMassProperties(res.brep, 1).volume;
  assert.ok(newVol > baseVol + 100, `expected boss material added (${newVol} vs ${baseVol})`);

  // Verify default +Z plane puts center at world [10, 5, 2], NOT rotated [5, -10, 2]
  // Check that the boss's cylinder face centroid is near x=10, y=5 (not x=5, y=-10)
  const hasVertexNearBoss = res.brep.vertices.some(
    v => Math.hypot(v.point[0] - 10, v.point[1] - 5) <= 8 && v.point[2] >= 11.5,
  );
  assert.equal(hasVertexNearBoss, true, 'boss top vertices must be centered near world (10, 5), not 90-deg rotated');
});
