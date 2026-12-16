import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, checkBrep, evaluateCadPart } from '@barocss/cad';
import { part } from '@barocss/cad/api';
import { spurGear } from '../src/index.ts';
import { flankPoles } from '../src/gear.ts';

test('#4384: spurGear default schematic-radial flankPoles has non-degenerate P0 !== P1 at base circle t=0 and supports booleanAnalytic cuts', () => {
  const poles = flankPoles(15, 0, 0.5, 4, 0, false);
  const d01 = Math.hypot(poles[1][0] - poles[0][0], poles[1][1] - poles[0][1]);
  assert.ok(d01 > 1e-6, `expected non-degenerate P1 != P0 at t=0, got dist=${d01}`);

  const gear = spurGear({ module: 2, teeth: 20, faceWidth: 10, boreDiameter: 8 }).brep;
  assert.equal(checkBrep(gear, { strict: true }).valid, true);
  const cutBox = evaluateCadPart(part('c').box({ w: 40, d: 20, h: 20, x: 0, y: 0, z: -5 }).doc).outputs[0].brep;
  const diff = booleanAnalytic(gear, cutBox, 'difference', 'gear_cut');
  assert.equal(checkBrep(diff, { strict: true }).valid, true);
});
