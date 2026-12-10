import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  HELICAL_SPRING_3D_PRESETS,
  buildHelicalSpringStudioDoc,
  evaluateHelicalSpring3dPanel,
} from '../src/ui/helicalSpring3dPanelModel';

test('3D Helical Spring Builder (#3154): solves spring dimensions and builds watertight 3D swept helical springs', () => {
  assert.equal(HELICAL_SPRING_3D_PRESETS.length, 3);

  for (const preset of HELICAL_SPRING_3D_PRESETS) {
    const evalRes = evaluateHelicalSpring3dPanel(preset.input);
    assert.ok(evalRes.dimensions.freeLength > evalRes.dimensions.solidHeight);
    assert.ok((evalRes.dimensions.rate ?? 0) > 0);
    assert.equal(evalRes.stressSafe, true, `${preset.id} should be within allowable shear stress`);
  }

  // Verify 1-click 3D swept helical spring StudioDoc evaluates cleanly (open + closed-ground)
  for (const preset of [HELICAL_SPRING_3D_PRESETS[0], HELICAL_SPRING_3D_PRESETS[2]]) {
    const doc = buildHelicalSpringStudioDoc(preset.input);
    const ev = evaluateDoc(doc, 0);
    assert.equal(ev.ok, true, `${preset.id} 3D spring failed: ${ev.ok ? '' : JSON.stringify(ev)}`);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 1, `${preset.id} should produce 1 watertight 3D helical spring solid`);
    }
  }
});
