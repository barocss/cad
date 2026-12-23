import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, lineCurve } from '@barocss/cad';
import {
  flatPattern,
  flatPatternDxf,
  flatPatternOf,
  isFlatPatternError,
  registerCadSheetOperations,
} from '../src/index.ts';
import { buildSheetLoftedFlange, SheetLoftedFlangeError } from '../src/sheet-lofted-flange.ts';

registerCadSheetOperations();

test('#4321 & #5127: sheet-lofted-flange square-to-round hopper refuses closed unripped duct (seamGap=0) and unfolds cleanly with open seam (seamGap=2)', () => {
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
        if (seamGap === 0) {
          assert.throws(
            () => flatPatternOf(out),
            err => /\[NOT_A_SHEET\]/.test(err.message) && /closed tubular sheet requires a rip seam/i.test(err.message),
            `expected NOT_A_SHEET rip-seam refusal for closed duct forming=${forming} side=${side}`,
          );
          assert.throws(
            () => flatPattern(out.brep, { thickness: 2, kFactor: 0.44 }),
            err => isFlatPatternError(err) && err.code === 'NOT_A_SHEET' && /closed tubular sheet requires a rip seam/i.test(err.message),
            `expected flatPatternError(NOT_A_SHEET) for closed duct forming=${forming} side=${side}`,
          );
          continue;
        }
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

test('#5127: buildSheetLoftedFlange rejects missing or non-array curvesA/curvesB with SheetLoftedFlangeError(INPUT)', () => {
  const validLoop = (z, half) => [
    lineCurve(`a_${z}`, [-half, -half, z], [half, -half, z]),
    lineCurve(`b_${z}`, [half, -half, z], [half, half, z]),
    lineCurve(`c_${z}`, [half, half, z], [-half, half, z]),
    lineCurve(`d_${z}`, [-half, half, z], [-half, -half, z]),
  ];

  for (const bad of [
    null,
    undefined,
    {},
    { thickness: 2, bendRadius: 3 },
    { curvesA: validLoop(0, 20), thickness: 2, bendRadius: 3 },
    { curvesB: validLoop(50, 15), thickness: 2, bendRadius: 3 },
    { curvesA: 'not-an-array', curvesB: validLoop(50, 15), thickness: 2, bendRadius: 3 },
    { curvesA: validLoop(0, 20), curvesB: null, thickness: 2, bendRadius: 3 },
  ]) {
    assert.throws(
      () => buildSheetLoftedFlange(bad),
      err => err instanceof SheetLoftedFlangeError && err.refusal === 'INPUT' && err.code === 'INPUT',
      `expected SheetLoftedFlangeError(INPUT) for ${JSON.stringify(bad)}`,
    );
  }

  // Direct buildSheetLoftedFlange closed (seamGap: 0) refused, open (seamGap: 2) unfolds cleanly.
  const closed = buildSheetLoftedFlange({
    id: 'duct_closed',
    curvesA: validLoop(0, 30),
    curvesB: validLoop(60, 20),
    thickness: 2,
    bendRadius: 2,
    seamGap: 0,
  });
  assert.throws(
    () => flatPattern(closed.brep, { thickness: 2, kFactor: 0.44 }),
    err => isFlatPatternError(err) && err.code === 'NOT_A_SHEET' && /closed tubular sheet requires a rip seam/i.test(err.message),
  );

  const open = buildSheetLoftedFlange({
    id: 'duct_open',
    curvesA: validLoop(0, 30),
    curvesB: validLoop(60, 20),
    thickness: 2,
    bendRadius: 2,
    seamGap: 2,
  });
  const fp = flatPattern(open.brep, { thickness: 2, kFactor: 0.44 });
  assert.equal(fp.loops.length, 1);
  assert.ok(fp.area > 10000, `expected positive open-seam flat area, got ${fp.area}`);
});
