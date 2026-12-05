import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { buildTechnicalShadingWGSL } from '../dist/material/technical-shading-wgsl.js';

test('technical section fragment builds a WebGPU render pipeline', { timeout: 60_000 }, async t => {
  if (!process.env.CHROME || !process.env.PW_DIR) {
    t.skip('CHROME and PW_DIR are required for actual WebGPU validation');
    return;
  }
  const { chromium } = createRequire(join(process.env.PW_DIR, 'package.json'))('playwright');
  const server = createServer((_, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><title>Technical shading test</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true, args: ['--enable-unsafe-webgpu'] });
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    const { wgsl } = buildTechnicalShadingWGSL({ groupIndex: 0 });
    const result = await page.evaluate(async source => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      try {
        const shader = device.createShaderModule({ code: source + `
struct TestVertex {
  @builtin(position) position: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) viewNormal: vec3<f32>,
  @location(3) viewDir: vec3<f32>,
}
@vertex
fn vs_test(@builtin(vertex_index) i: u32) -> TestVertex {
  let positions = array<vec2<f32>, 3>(vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
  let p = positions[i];
  let n = vec3<f32>(0.0,0.0,1.0);
  return TestVertex(vec4<f32>(p,0.0,1.0), vec3<f32>(p,0.0), n, n, n);
}
` });
        const info = await shader.getCompilationInfo();
        const errors = info.messages.filter(m => m.type === 'error').map(m => m.lineNum + ': ' + m.message);
        if (errors.length) return errors;
        try {
          await device.createRenderPipelineAsync({
            layout: 'auto',
            vertex: { module: shader, entryPoint: 'vs_test' },
            fragment: { module: shader, entryPoint: 'fs_technical_section', targets: [{ format: 'rgba8unorm' }] },
          });
          return [];
        } catch (error) {
          return [String(error)];
        }
      } finally {
        device.destroy();
      }
    }, wgsl);
    assert.notEqual(result, null, 'configured Chrome must have a WebGPU adapter');
    assert.deepEqual(result, []);
  } finally {
    try { await browser?.close(); } finally { await new Promise(resolve => server.close(resolve)); }
  }
});
