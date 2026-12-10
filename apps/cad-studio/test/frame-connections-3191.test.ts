import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  FRAME_CONNECTION_DEFAULTS,
  FRAME_CONNECTION_PRESETS,
  buildFrameConnectionStudioDoc,
  evaluateFrameConnection,
} from '../src/ui/frameConnectionsPanelModel';

test('Structural Frame Connections 3D Builder (#3191): builds watertight Base Plate, Splice, Clevis Lug & Tube Clamp', () => {
  for (const preset of FRAME_CONNECTION_PRESETS) {
    const res = evaluateFrameConnection({
      ...FRAME_CONNECTION_DEFAULTS,
      kind: preset.id,
      widthMM: preset.defaultWidthMM,
      lengthMM: preset.defaultLengthMM,
      thicknessMM: preset.defaultThickMM,
      holeDiaMM: preset.defaultHoleDiaMM,
    });
    assert.equal(res.valid, true, `${preset.id} failed: ${res.error}`);
    assert.ok(res.solidCount >= 1);
    assert.ok(res.totalFaces >= 6);
    assert.ok(res.steelMassG > 5);

    const doc = buildFrameConnectionStudioDoc(res);
    const snap = snapshotOf(doc);
    assert.equal(
      Object.keys(snap.outputs).length,
      res.solidCount,
      `${preset.id} should evaluate all solids`,
    );
  }
});
