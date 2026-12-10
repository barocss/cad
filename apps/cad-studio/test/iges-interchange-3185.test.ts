import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IGES_MODEL_PRESETS,
  runIgesInterchangeAudit,
} from '../src/ui/igesInterchangePanelModel';

test('IGES 5.3 NURBS Round-Trip & Multi-Format Interchange Matrix (#3185): exports, validates & compares all presets', () => {
  for (const preset of IGES_MODEL_PRESETS) {
    const res = runIgesInterchangeAudit({
      presetId: preset.id,
      stlUnit: 'in',
      stlVariant: 'ascii-named-faces',
    });
    assert.equal(res.valid, true, `preset ${preset.id} should succeed`);
    assert.equal(res.roundTripVerified, true, `preset ${preset.id} IGES round-trip should pass`);
    assert.ok(res.igesText.includes('S      1'), 'should contain IGES Start record');
    assert.ok(res.igesBytes > 100 && res.glbBytes > 100 && res.stlBytes > 50);
    assert.equal(res.matrix?.rows.length, 3, 'matrix should compare iges, glb, stl');
    const stlRow = res.matrix?.rows.find((r) => r.format === 'stl');
    assert.equal(stlRow?.outputLengthUnit, 'in');
  }
});
