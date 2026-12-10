import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  evaluateNativeFaceGlb,
  NATIVE_FACE_GLB_DEFAULTS,
} from '../src/ui/nativeFaceGlbPanelModel.ts';

test('Native B-Rep face-mesh serializer prepares chunks and encodes valid GLB (#3258)', () => {
  const res = evaluateNativeFaceGlb(emptyDoc(), NATIVE_FACE_GLB_DEFAULTS);
  assert.equal(res.valid, true, res.error ?? 'encode failed');
  assert.ok(res.faceCount >= 6);
  assert.ok(res.byteLength > 200);
  // Check glTF binary magic header "glTF" (0x46546c67)
  assert.equal(res.glbBytes[0], 0x67);
  assert.equal(res.glbBytes[1], 0x6c);
  assert.equal(res.glbBytes[2], 0x54);
  assert.equal(res.glbBytes[3], 0x46);
  assert.match(res.chunkSvg, /NATIVE FACE-MESH GLB/);
  assert.equal(/>[^<]*#\d+/.test(res.chunkSvg), false);
});
