import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

describe('Sheet -> Bend -> Gusset kernel feature (#2652)', () => {
  it('stamps single and multi-gusset triangular & flat-back bend reinforcements with strict watertight B-rep', () => {
    // 1. Single stamped triangular gusset on L-bracket
    const res1 = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'lb', kind: 'sheet-contour', path: [[0, 0], [40, 0], [40, 35]], side: 'left', width: 50, thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
        {
          id: 'g1',
          kind: 'sheet-gusset',
          target: 'lb',
          face: 'lb.bend1.inner',
          width: 8,
          leg1: 12,
          leg2: 12,
          profile: 'triangular',
          stamped: true,
        },
      ],
    });
    assert.equal(res1.outputs.length, 1);
    assert.equal(checkBrep(res1.outputs[0].brep, { strict: true }).valid, true);
    assert.ok(res1.outputs[0].sheet, 'sheet metadata must be preserved');

    // 2. Pair of flat-back stamped gussets picked via outer bend face
    const res2 = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'lb', kind: 'sheet-contour', path: [[0, 0], [45, 0], [45, 35]], side: 'left', width: 60, thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
        {
          id: 'g2',
          kind: 'sheet-gusset',
          target: 'lb',
          face: 'lb.bend1.outer',
          width: 7,
          leg1: 14,
          leg2: 10,
          profile: 'flat',
          stamped: true,
          count: 2,
          spacing: 22,
        },
      ],
    });
    assert.equal(res2.outputs.length, 1);
    assert.equal(checkBrep(res2.outputs[0].brep, { strict: true }).valid, true);
  });

  it('refuses non-bend face cleanly', () => {
    assert.throws(
      () => evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 'lb', kind: 'sheet-contour', path: [[0, 0], [40, 0], [40, 35]], side: 'left', width: 50, thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
          { id: 'bad', kind: 'sheet-gusset', target: 'lb', face: 'lb.leg0.a', width: 8, leg1: 12 },
        ],
      }),
      /GUSSET_BEND_FACE/,
    );
  });
});
