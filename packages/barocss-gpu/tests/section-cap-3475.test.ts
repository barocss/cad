import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HATCH_PATTERN_ID,
  SECTION_CAP_UNIFORM_FLOATS,
  SECTION_CAP_WGSL,
  buildSectionCapStencilState,
  buildSectionCapUniformBuffer,
  computeCapQuadBasis,
  normalizeSectionPlanes,
} from '../src/viewer/section-cap.ts';

describe('section-cap (#3475)', () => {
  it('normalizes 1-3 section planes and rejects invalid counts or zero normals', () => {
    const planes = normalizeSectionPlanes([
      { normal: [3, 0, 4], distance: 12 },
    ]);
    assert.equal(planes.length, 1);
    assert.ok(Math.abs(Math.hypot(...planes[0].normal) - 1) < 1e-12);
    assert.throws(() => normalizeSectionPlanes([]));
    assert.throws(() =>
      normalizeSectionPlanes([
        { normal: [1, 0, 0], distance: 0 },
        { normal: [0, 1, 0], distance: 0 },
        { normal: [0, 0, 1], distance: 0 },
        { normal: [1, 1, 0], distance: 0 },
      ]),
    );
    assert.throws(() => normalizeSectionPlanes([{ normal: [0, 0, 0], distance: 5 }]));
  });

  it('packs 16-byte aligned uniform buffer with planes, color, and hatch settings', () => {
    const buf = buildSectionCapUniformBuffer(
      [
        { normal: [0, 0, 2], distance: 10 },
        { normal: [1, 0, 0], distance: -4 },
      ],
      {
        bodyId: 'housing-01',
        color: [0.8, 0.2, 0.1, 1],
        hatch: 'brass',
        spacingPx: 12,
        angleDeg: 30,
      },
    );
    assert.equal(buf.length, SECTION_CAP_UNIFORM_FLOATS);
    assert.equal(buf.byteLength % 16, 0);
    assert.ok(Math.abs(buf[2] - 1) < 1e-6);
    assert.ok(Math.abs(buf[3] - 10) < 1e-6);
    assert.equal(buf[16], 2);
    assert.equal(buf[17], HATCH_PATTERN_ID.brass);
    assert.equal(buf[18], 12);
    assert.ok(Math.abs(buf[19] - Math.PI / 6) < 1e-6);
  });

  it('returns wrap stencil volume ops and not-equal cap fill state', () => {
    const state = buildSectionCapStencilState();
    assert.equal(state.volumeBackFace.passOp, 'increment-wrap');
    assert.equal(state.volumeFrontFace.passOp, 'decrement-wrap');
    assert.equal(state.capFill.compare, 'not-equal');
    assert.equal(state.capFill.passOp, 'zero');
    assert.equal(state.capCullMode, 'none');
  });

  it('computes orthonormal cap quad basis lying on the section plane', () => {
    const quad = computeCapQuadBasis({ normal: [0, 1, 0], distance: 25 }, 100);
    const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    assert.ok(Math.abs(dot(quad.normal, quad.tangentU)) < 1e-12);
    assert.ok(Math.abs(dot(quad.normal, quad.tangentV)) < 1e-12);
    for (const c of quad.corners) {
      assert.ok(Math.abs(dot(quad.normal, c) - 25) < 1e-9);
    }
  });

  it('exports WGSL fragment shader with ISO 128 hatch patterns', () => {
    assert.ok(SECTION_CAP_WGSL.includes('@fragment'));
    assert.ok(SECTION_CAP_WGSL.includes('evalIso128Hatch'));
    assert.ok(SECTION_CAP_WGSL.includes('fs_section_cap'));
  });
});
