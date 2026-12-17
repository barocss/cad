import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATROUS_DENOISER_WGSL,
  ATROUS_KERNEL_1D,
  applyATrousWaveletPass,
  computeBeerLambertTransmittance,
  computeDielectricFresnelSchlick,
  computeShadowCatcherAlpha,
  type DenoiserPixel,
} from '../src/viewer/atrous-denoiser.ts';

describe('atrous-denoiser', () => {
  it('smooths noisy flat regions while preserving hard normal edges', () => {
    const w = 4;
    const h = 4;
    const pixels: DenoiserPixel[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const isRight = x >= 2;
        const jitter = (x + y) % 2 === 0 ? 0.08 : -0.08;
        pixels.push({
          color: isRight ? [0.1, 0.1, 0.1] : [0.5 + jitter, 0.5 + jitter, 0.5 + jitter],
          normal: isRight ? [1, 0, 0] : [0, 0, 1],
          depth: isRight ? 0.8 : 0.2,
        });
      }
    }

    const filtered = applyATrousWaveletPass(pixels, w, h, 1, {
      phiColor: 0.5,
      phiNormal: 0.05,
      phiDepth: 0.05,
    });
    const leftEdge = filtered[1 * w + 1];
    const rightEdge = filtered[1 * w + 2];
    assert.ok(Math.abs(leftEdge.color[0] - 0.5) < 0.08);
    assert.ok(Math.abs(rightEdge.color[0] - 0.1) < 1e-3);
    assert.ok(Math.abs(ATROUS_KERNEL_1D.reduce((a, b) => a + b, 0) - 1) < 1e-12);
    assert.throws(() => applyATrousWaveletPass(pixels.slice(0, 2), w, h, 1));
  });

  it('computes Beer-Lambert transmittance and dielectric Fresnel including TIR', () => {
    const t0 = computeBeerLambertTransmittance([0.2, 0.5, 1.0], 0);
    assert.deepEqual(t0, [1, 1, 1]);
    const t1 = computeBeerLambertTransmittance([0.2, 0.5, 1.0], 2);
    assert.ok(t1[0] > t1[1] && t1[1] > t1[2]);

    const fNormal = computeDielectricFresnelSchlick(1.0, 1.0, 1.5);
    assert.ok(Math.abs(fNormal - 0.04) < 1e-6);
    const fTir = computeDielectricFresnelSchlick(0.1, 1.5, 1.0);
    assert.equal(fTir, 1);
    assert.throws(() => computeDielectricFresnelSchlick(0.5, 0, 1.5));
  });

  it('computes shadow-catcher alpha and exports ATrous WGSL compute shader', () => {
    assert.ok(Math.abs(computeShadowCatcherAlpha(1.0, 1.0, 0.7)) < 1e-12);
    assert.ok(Math.abs(computeShadowCatcherAlpha(0.0, 1.0, 0.7) - 0.7) < 1e-12);
    assert.ok(Math.abs(computeShadowCatcherAlpha(0.5, 1.0, 0.8) - 0.4) < 1e-12);
    assert.equal(computeShadowCatcherAlpha(0.0, 0.0, 0.7), 0);
    assert.ok(ATROUS_DENOISER_WGSL.includes('@compute @workgroup_size(8, 8, 1)'));
    assert.ok(ATROUS_DENOISER_WGSL.includes('cs_atrous_denoise'));
  });
});
