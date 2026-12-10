import assert from 'node:assert/strict';
import test from 'node:test';
import { detectGpuCapabilities, probeGpuCapabilities } from '../dist/viewer/capabilities.js';

test('detectGpuCapabilities handles SSR, WebGPU, WebGL2-only, and no-GPU environments cleanly (#2883)', () => {
  const ssr = detectGpuCapabilities({});
  assert.equal(ssr.webgpuApi, false);
  assert.equal(ssr.webgl2, false);
  assert.equal(ssr.recommendedBackend, '2d-hlr');

  const webgl2Only = detectGpuCapabilities({ navigator: {}, WebGL2RenderingContext: function MockGL2() {} });
  assert.equal(webgl2Only.webgpuApi, false);
  assert.equal(webgl2Only.webgl2, true);
  assert.equal(webgl2Only.recommendedBackend, 'webgl2');

  const withWebGpu = detectGpuCapabilities({
    navigator: { gpu: { requestAdapter: async () => null } },
    WebGL2RenderingContext: function MockGL2() {},
  });
  assert.equal(withWebGpu.webgpuApi, true);
  assert.equal(withWebGpu.webgpuAdapter, null);
  assert.equal(withWebGpu.recommendedBackend, 'webgpu');
});

test('probeGpuCapabilities degrades cleanly when requestAdapter returns null or throws (#2883)', async () => {
  const ready = await probeGpuCapabilities({
    env: {
      navigator: {
        gpu: {
          requestAdapter: async () => ({ limits: { maxBufferSize: 268435456, maxTextureDimension2D: 8192 } }),
        },
      },
      WebGL2RenderingContext: function MockGL2() {},
    },
  });
  assert.equal(ready.webgpuAdapter, true);
  assert.equal(ready.recommendedBackend, 'webgpu');
  assert.deepEqual(ready.limits, { maxBufferSize: 268435456, maxTextureDimension2D: 8192 });

  const noAdapter = await probeGpuCapabilities({
    env: {
      navigator: { gpu: { requestAdapter: async () => null } },
      WebGL2RenderingContext: function MockGL2() {},
    },
  });
  assert.equal(noAdapter.webgpuAdapter, false);
  assert.equal(noAdapter.recommendedBackend, 'webgl2');

  const thrown = await probeGpuCapabilities({
    env: {
      navigator: { gpu: { requestAdapter: async () => { throw new Error('Adapter blocked'); } } },
    },
  });
  assert.equal(thrown.webgpuAdapter, false);
  assert.equal(thrown.recommendedBackend, '2d-hlr');
  assert.match(thrown.reason ?? '', /Adapter blocked/);
});
