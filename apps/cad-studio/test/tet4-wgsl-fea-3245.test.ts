import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateTet4WgslKernel,
  TET4_ELEMENT_OPTIONS,
  TET4_WGSL_DEFAULTS,
} from '../src/ui/tet4WgslFeaPanelModel.ts';

test('Tet4 Kuhn FEA mesh generator and sanitized WebGPU SpMV WGSL kernel (#3245)', () => {
  assert.equal(TET4_ELEMENT_OPTIONS.length, 2);
  const tet = evaluateTet4WgslKernel(TET4_WGSL_DEFAULTS);
  const hex = evaluateTet4WgslKernel({
    ...TET4_WGSL_DEFAULTS,
    elementKind: 'hex8',
  });
  assert.equal(tet.valid, true);
  assert.equal(hex.valid, true);
  assert.equal(tet.elementCount, hex.elementCount * 6);
  assert.equal(tet.elemDof, 12);
  assert.equal(hex.elemDof, 24);
  assert.match(tet.wgslSource, /@compute @workgroup_size\(64\)/);
  assert.equal(/#\d+/.test(tet.wgslSource), false);
  assert.match(tet.meshSvg, /WEBGPU TET4 FEA MESH/);
  assert.equal(/>[^<]*#\d+/.test(tet.meshSvg), false);
});
