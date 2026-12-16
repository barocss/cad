import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

test('vent tangent to existing through-hole relieves 0-mm pinch cleanly (#4196)', () => {
  for (const [label, ventParams] of [
    ['default 38.5x12 0deg', { center: [29.5, 24], width: 38.5, height: 12, angle: 0 }],
    ['rotated 12x12 15deg', { center: [29.5, 24], width: 12, height: 12, angle: 15 }],
  ]) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
        { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
        { id: 'h', kind: 'hole', target: 'plate', face: 'plate.top', center: [32, 16], radius: 4 },
        {
          id: 'v',
          kind: 'vent',
          target: 'h',
          face: 'plate.top',
          boundary: 'rectangle',
          ...ventParams,
          pattern: 'linear',
          rimWidth: 2,
          sparWidth: 2,
          slotWidth: 3,
        },
      ],
    });
    const out = res.outputs.find(o => o.id === 'v');
    assert.ok(out, `${label}: expected vent output`);
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${label}: strict check failed: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(out.brep, 1).volume;
    const baseVol = 64 * 32 * 8 - Math.PI * 16 * 8;
    assert.ok(vol > 0 && vol < baseVol, `${label}: expected volume < ${baseVol.toFixed(1)}, got ${vol.toFixed(1)}`);
  }
});
