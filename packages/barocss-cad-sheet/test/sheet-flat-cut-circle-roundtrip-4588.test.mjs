import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { flatPattern, registerCadSheetOperations } from '../src/index.ts';

registerCadSheetOperations();

test('#4588: circular and slot sheet-flat-cut crossing bend line round-trip unfold cleanly via flatPattern()', () => {
  const cases = [
    { name: 'circle centered on bend line', cut: { kind: 'circle', center: [70, 25], radius: 6 } },
    { name: 'circle shifted across bend line', cut: { kind: 'circle', center: [72, 25], radius: 5 } },
    { name: 'slot across bend line', cut: { kind: 'slot', center: [71, 25], width: 6, length: 14 } },
  ];

  for (const { name, cut } of cases) {
    const doc = {
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'sk0',
          kind: 'sketch',
          plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          profile: 'rectangle',
          min: [0, 0],
          max: [70, 50],
        },
        { id: 'b1', kind: 'sheet-base', sketch: 'sk0', thickness: 2, bendRadius: 3, kFactor: 0.4 },
        { id: 'fl1', kind: 'sheet-flange', target: 'b1', edge: 'b1.side1|b1.top', length: 30, angle: 90 },
        { id: 'fc1', kind: 'sheet-flat-cut', target: 'fl1', cut },
      ],
    };

    const out = Object.values(evaluateCadPart(doc).outputs).at(-1);
    const report = checkBrep(out.brep, { strict: true });
    assert.equal(report.valid, true, `${name}: ${JSON.stringify(report.issues)}`);

    const fp = flatPattern(out.brep, out.sheet);
    assert.ok(fp.loops.length >= 2, `${name}: expected outer loop plus cut inner loop(s), got ${fp.loops.length}`);
    assert.equal(fp.bends.length, 1, `${name}: expected 1 bend line in flat pattern`);
  }
});
