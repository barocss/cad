import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { flatPatternDxf, flatPatternOf, registerCadSheetOperations } from '../src/index.ts';

registerCadSheetOperations();

test('#4321: sheet-lofted-flange square-to-round hopper unfolds cleanly via flatPatternOf across all 12 forming/side/seamGap combinations', () => {
  for (const forming of ['bent', 'formed']) {
    for (const side of ['outside', 'inside', 'midplane']) {
      for (const seamGap of [0, 2]) {
        const snap = evaluateCadPart({
          format: 'barocss-cad-part',
          version: 1,
          units: 'mm',
          parameters: {},
          features: [
            {
              id: 'skA',
              kind: 'sketch',
              plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
              profile: 'rectangle',
              min: [-50, -50],
              max: [50, 50],
            },
            {
              id: 'skB',
              kind: 'sketch',
              plane: { origin: [0, 0, 100], normal: [0, 0, 1], xAxis: [1, 0, 0] },
              profile: 'circle',
              center: [0, 0],
              radius: 30,
            },
            {
              id: 'lf',
              kind: 'sheet-lofted-flange',
              sketchA: 'skA',
              sketchB: 'skB',
              thickness: 2,
              bendRadius: 3,
              kFactor: 0.44,
              forming,
              side,
              seamGap,
              facetsPerQuarter: 4,
            },
          ],
        });
        const out = snap.outputs[0];
        const chk = checkBrep(out.brep, { strict: true });
        assert.equal(
          chk.valid,
          true,
          `3D B-Rep invalid for forming=${forming} side=${side} seamGap=${seamGap}: ${chk.issues.join('; ')}`,
        );
        const fp = flatPatternOf(out);
        assert.equal(fp.thickness, 2);
        assert.equal(fp.loops.length, 1);
        assert.equal(fp.loops[0].outer, true);
        assert.ok(fp.area > 25000 && fp.area < 35000, `unexpected flat area ${fp.area}`);
        assert.ok(fp.bends.length >= 4, `expected press-brake bend lines, got ${fp.bends.length}`);
        const dxf = flatPatternDxf(fp);
        assert.ok(dxf.entities.length > 10, 'DXF should contain outer loop and bend lines');
      }
    }
  }
});
