import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import { flatPatternOf, registerCadSheetOperations } from '../src/index.ts';

registerCadSheetOperations();

test('#4549: sheet-path-flange on rounded-corner sheet-base passes strict B-Rep for material-inside, material-outside, and bend-outside', () => {
  for (const position of ['material-inside', 'material-outside', 'bend-outside']) {
    const part = {
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'sk1',
          kind: 'sketch',
          profile: 'loop',
          segments: [
            { kind: 'line', start: [10, 0] },
            { kind: 'arc', start: [90, 0], center: [90, 10], direction: 'ccw' },
            { kind: 'line', start: [100, 10] },
            { kind: 'arc', start: [100, 50], center: [90, 50], direction: 'ccw' },
            { kind: 'line', start: [90, 60] },
            { kind: 'arc', start: [10, 60], center: [10, 50], direction: 'ccw' },
            { kind: 'line', start: [0, 50] },
            { kind: 'arc', start: [0, 10], center: [10, 10], direction: 'ccw' },
          ],
        },
        {
          id: 'b1',
          kind: 'sheet-base',
          sketch: 'sk1',
          thickness: 2,
          bendRadius: 3,
          kFactor: 0.42,
        },
        {
          id: 'pf1',
          kind: 'sheet-path-flange',
          target: 'b1',
          edges: ['b1.side0|b1.top', 'b1.side1|b1.top', 'b1.side2|b1.top'],
          height: 20,
          angle: 90,
          position,
        },
      ],
    };

    const res = evaluateCadPart(part);
    const out = outputOf(res, 'pf1');
    const strict = checkBrep(out.brep, { strict: true });
    assert.equal(strict.valid, true, `${position} failed strict B-rep: ${strict.issues.join('; ')}`);
    const flat = flatPatternOf(out);
    assert.equal(flat.loops.length, 1, `${position}: expected 1 outer flat-pattern loop`);
  }
});
