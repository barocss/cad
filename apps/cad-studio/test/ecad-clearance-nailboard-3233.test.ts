import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ECAD_NAILBOARD_DEFAULTS,
  evaluateEcadNailboard,
  NAILBOARD_PRESETS,
} from '../src/ui/ecadClearanceNailboardPanelModel';

test('PCB Clearance, Thermal Via Path & Multi-Branch Harness Nailboard (#3233): audits clearance, vias & SVG', () => {
  for (const preset of NAILBOARD_PRESETS) {
    const res = evaluateEcadNailboard({
      ...ECAD_NAILBOARD_DEFAULTS,
      presetId: preset.id,
    });
    assert.equal(res.valid, true, `preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.harness, 'harness report missing');
    assert.ok(res.thermal, 'thermal result missing');
    assert.equal(res.allClear, true, `expected clearance pass for ${preset.id}`);
    assert.equal(res.harness.allValid, true);
    assert.ok(res.harness.totalCutLengthMM > 100);
    assert.ok(res.nailboardSvg.includes('<svg'));
  }

  const clash = evaluateEcadNailboard({
    ...ECAD_NAILBOARD_DEFAULTS,
    lidHeightMM: 7.0,
  });
  assert.equal(clash.valid, true);
  assert.equal(clash.allClear, false, 'expected lid clash when lidZ < component maxZ');
});
