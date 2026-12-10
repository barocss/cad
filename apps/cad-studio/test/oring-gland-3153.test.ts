import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  ORING_GLAND_PRESETS,
  buildOringGlandStudioDoc,
  evaluateOringGlandPanel,
  validateOringPresetRows,
} from '../src/ui/oringGlandPanelModel';

test('AS568 O-Ring Gland Designer (#3153): validates AS568 rows, squeeze/fill/stretch & builds 2-body 3D Gland + Torus Seal', () => {
  assert.equal(ORING_GLAND_PRESETS.length, 3);
  assert.ok(validateOringPresetRows().every(err => err === null), 'all AS568 rows must pass oringRowProblem');

  for (const preset of ORING_GLAND_PRESETS) {
    const evalRes = evaluateOringGlandPanel(preset.input);
    assert.ok(evalRes.report.squeezeStretchedPercent > 12 && evalRes.report.squeezeStretchedPercent < 32);
    assert.ok(evalRes.report.fillStretchedPercent > 50 && evalRes.report.fillStretchedPercent < 95);
    assert.ok(evalRes.crossSectionSvg.includes('<svg') && evalRes.crossSectionSvg.includes(preset.input.ring.id));

    // Verify 1-click 3D Gland Housing + Torus O-Ring evaluates to 2 watertight 3D bodies
    const doc = buildOringGlandStudioDoc(preset.input, evalRes.report);
    const ev = evaluateDoc(doc, 0);
    assert.equal(ev.ok, true, `${preset.id} 3D gland+oring failed: ${ev.ok ? '' : JSON.stringify(ev)}`);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 2, `${preset.id} should produce 2 watertight 3D bodies (gland + O-ring)`);
    }
  }
});
