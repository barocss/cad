import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, outputOf } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';

registerCadSheetOperations();

test('#4351: sheet-flat-cut honors schema-canonical cut.angle on both rectangle and slot cuts', () => {
  const build = (cut) => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [140, 100] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      { id: 'fc', kind: 'sheet-flat-cut', target: 'base', cut },
    ],
  });

  const rect0 = outputOf(build({ kind: 'rectangle', center: [70, 50], width: 20, height: 8, angle: 0 }), 'fc').brep;
  const rect30 = outputOf(build({ kind: 'rectangle', center: [70, 50], width: 20, height: 8, angle: 30 }), 'fc').brep;
  assert.equal(checkBrep(rect30, { strict: true }).valid, true);
  const key = b => b.vertices.map(v => v.point.map(x => x.toFixed(3)).join(',')).sort().join('|');
  assert.notEqual(key(rect30), key(rect0), 'rotated rectangle flat-cut must differ from angle=0');

  const slot0 = outputOf(build({ kind: 'slot', center: [70, 50], length: 24, width: 8, angle: 0 }), 'fc').brep;
  const slot45 = outputOf(build({ kind: 'slot', center: [70, 50], length: 24, width: 8, angle: 45 }), 'fc').brep;
  assert.equal(checkBrep(slot45, { strict: true }).valid, true);
  assert.notEqual(key(slot45), key(slot0), 'rotated slot flat-cut must differ from angle=0');
});
