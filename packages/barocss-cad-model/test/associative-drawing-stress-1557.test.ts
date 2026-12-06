import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FLANGE_DRAWING_VARIANTS,
  buildFlangeDrawingStudioDoc,
  runAssociativeDrawingStressSuite,
} from '../src/app/associativeDrawingStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1557 Associative 2D Drawing, Section A-A Hatching, GD&T FCF & ISO 128 DXF/SVG Parametric Stress Suite', () => {
  for (const v of FLANGE_DRAWING_VARIANTS) {
    const doc = buildFlangeDrawingStudioDoc(v);
    const evalRes = evaluateDoc(doc, 1, 8, false);
    assert.equal(evalRes.ok, true, `Flange variant ${v.rev} failed B-Rep eval`);
    if (evalRes.ok) {
      assert.ok(evalRes.bodies.length === 1 && (evalRes.bodies[0].volume ?? 0) > 0);
    }
  }

  const report = runAssociativeDrawingStressSuite();
  assert.equal(report.revisions.length, 5);
  assert.ok(report.associativeUpdateRate >= 0.98, `Associative update rate ${report.associativeUpdateRate}`);
  assert.equal(report.allSectionsHatched, true, `sec0=${JSON.stringify({ area: report.revisions[0].sectionAreaMM2, hatches: report.revisions[0].sectionHatchLineCount, iso: report.revisions[0].iso128DxfValid })}`);
  assert.equal(report.allIso128Compliant, true, `iso0=${report.revisions[0].iso128DxfValid}`);
  assert.equal(report.danglingNegativeDetected, true);
  assert.equal(report.qualified, true);

  // Confirm parametric 3D width/height changes reflected accurately in 2D dimensions & section area
  const revA = report.revisions[0];
  const revB = report.revisions[1];
  assert.ok(Math.abs(revA.measuredWidthMM - 110) < 0.05);
  assert.ok(Math.abs(revB.measuredWidthMM - 126) < 0.05);
  assert.ok(Math.abs(revB.measuredHeightMM - 30) < 0.05);
  assert.ok(revB.sectionAreaMM2 > revA.sectionAreaMM2);
});
