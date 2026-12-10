import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  evaluateMoldCoreCavitySplit,
  MOLD_CORE_CAVITY_DEFAULTS,
  MOLD_SPLIT_AXIS_OPTIONS,
} from '../src/ui/moldCoreCavityPanelModel.ts';

test('Mold core/cavity mesh splitter computes shrinkage-compensated blocks (#3257)', () => {
  assert.equal(MOLD_SPLIT_AXIS_OPTIONS.length, 3);
  const res = evaluateMoldCoreCavitySplit(emptyDoc(), MOLD_CORE_CAVITY_DEFAULTS);
  assert.equal(res.valid, true);
  assert.ok(res.split);
  assert.ok(res.split.cavityMesh.triangleCount > 0);
  assert.ok(res.split.coreMesh.triangleCount > 0);
  assert.ok(res.blockSizeMM[0] > 100);
  assert.match(res.splitSvg, /CORE \/ CAVITY TOOLING SPLIT/);
  assert.equal(/>[^<]*#\d+/.test(res.splitSvg), false);
});
