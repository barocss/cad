// Real WebGPU (Apple Metal-3 / Dawn) browser verification of matrix-free structural FEA
// (`executeStructuralFeaGpu` using `buildFeaMatvecWgsl` + `FEA_GATHER_NODAL_WGSL`) and the
// full 4-solver multiphysics parity benchmark (`#3371` P0 #3).
//   CHROME=/path/to/chrome PW_DIR=/path/to/playwright-parent node --import ./tests/cad-dist.mjs --test tests/compute-fea-browser.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(pkgRoot, '../..');

async function buildBundle() {
  const entry = `
    export {
      executeStructuralFeaGpu,
      runStructuralFeaWebGpu,
      benchmarkWebGpuMultiphysicsParity,
      requestComputeGpuDevice,
    } from './packages/barocss-gpu/dist/compute/webgpu-multiphysics-executor.js';
    export * as cae from './packages/barocss-cad-cae/dist/index.js';
  `;
  const built = await build({
    stdin: { contents: entry, resolveDir: repoRoot },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    plugins: [{
      name: 'workspace-dist',
      setup(b) {
        b.onResolve({ filter: /^@barocss\/cad$/ }, () => ({ path: path.join(repoRoot, 'packages/barocss-cad/dist/index.js') }));
        b.onResolve({ filter: /^@barocss\/cad\/(.+)$/ }, a => ({ path: path.join(repoRoot, 'packages/barocss-cad/dist', a.path.slice('@barocss/cad/'.length), 'index.js') }));
        b.onResolve({ filter: /^@barocss\/cad-cae$/ }, () => ({ path: path.join(repoRoot, 'packages/barocss-cad-cae/dist/index.js') }));
      },
    }],
  });
  return built.outputFiles[0].text;
}

test('WebGPU matrix-free structural FEA (Hex8 & Tet4) and multiphysics parity match CPU within < 1e-3 on real GPU (#3371)', { timeout: 120000 }, async t => {
  if (!process.env.CHROME || !process.env.PW_DIR) {
    t.skip('CHROME and PW_DIR are required');
    return;
  }
  const bundleJs = await buildBundle();
  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>WebGPU FEA Parity</title>');
      return;
    }
    if (req.url === '/bundle.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { chromium } = createRequire(path.join(process.env.PW_DIR, 'package.json'))('playwright');
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    headless: true,
    args: ['--enable-unsafe-webgpu'],
  });

  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);

    const adapterInfo = await page.evaluate(async () => {
      const a = await navigator.gpu?.requestAdapter();
      return a ? `${a.info?.vendor ?? 'gpu'} ${a.info?.architecture ?? ''}`.trim() : null;
    });
    if (!adapterInfo) {
      t.skip('no WebGPU adapter');
      return;
    }
    t.diagnostic(`adapter: ${adapterInfo}`);

    const report = await page.evaluate(async () => {
      const mod = await import('/bundle.js');
      const device = await mod.requestComputeGpuDevice();
      if (!device) return { noDevice: true };

      const runCase = async (label, box, material, forceZ) => {
        const fPerNode = forceZ / box.boundaryNodes.maxX.length;
        const input = {
          mesh: box.mesh,
          material,
          constraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
          loads: box.boundaryNodes.maxX.map(nodeIndex => ({ nodeIndex, forceN: [0, 0, fPerNode] })),
          tolerance: 1e-6,
          maxIterations: 1500,
        };
        const cpu = mod.cae.solveStructuralFea3D(input);
        const gpu = await mod.runStructuralFeaWebGpu(device, input, mod.cae);
        const dispRelErr = Math.abs(cpu.maxDisplacementMM - gpu.maxDisplacementMM) / Math.max(1e-9, cpu.maxDisplacementMM);
        const vmRelErr = Math.abs(cpu.maxVonMisesMPa - gpu.maxVonMisesMPa) / Math.max(1e-9, cpu.maxVonMisesMPa);
        return {
          label,
          backend: gpu.backend,
          shaderValidated: gpu.shaderValidated,
          validationError: gpu.validationError ?? null,
          converged: gpu.converged,
          gpuMatvecDispatches: gpu.gpuMatvecDispatches,
          computeTimeMs: gpu.computeTimeMs,
          cpuMaxDispMM: cpu.maxDisplacementMM,
          gpuMaxDispMM: gpu.maxDisplacementMM,
          cpuMaxVmMPa: cpu.maxVonMisesMPa,
          gpuMaxVmMPa: gpu.maxVonMisesMPa,
          dispRelErr,
          vmRelErr,
        };
      };

      const hex = await runCase('hex8-cantilever', mod.cae.generateHexBoxFeaMesh([[0, 0, 0], [80, 16, 16]], [8, 2, 2]), 'steel-a36', -250);
      const tet = await runCase('tet4-bracket', mod.cae.generateTetBoxFeaMesh([[0, 0, 0], [50, 14, 14]], [4, 2, 2]), 'aluminum-6061', -300);
      const benchmark = await mod.benchmarkWebGpuMultiphysicsParity(device);
      return { noDevice: false, hex, tet, benchmark };
    });

    assert.equal(errors.length, 0, `unexpected browser page errors: ${errors.join('; ')}`);
    assert.equal(report.noDevice, false, 'expected live WebGPU GPUDevice');
    t.diagnostic(JSON.stringify({ hex: report.hex, tet: report.tet, benchmark: report.benchmark }));

    for (const c of [report.hex, report.tet]) {
      assert.equal(c.backend, 'webgpu', `${c.label}: expected webgpu backend (${c.validationError})`);
      assert.equal(c.shaderValidated, true, `${c.label}: WGSL validation failed`);
      assert.equal(c.converged, true, `${c.label}: PCG did not converge`);
      assert.ok(c.gpuMatvecDispatches > 0, `${c.label}: expected live GPU matvec dispatches`);
      assert.ok(c.dispRelErr < 1e-3, `${c.label}: displacement relErr ${c.dispRelErr} >= 1e-3`);
      assert.ok(c.vmRelErr < 1e-3, `${c.label}: von Mises relErr ${c.vmRelErr} >= 1e-3`);
    }

    assert.equal(report.benchmark.webgpuAvailable, true);
    assert.equal(report.benchmark.allShadersValidated, true);
    assert.equal(report.benchmark.allParityPassed, true);
    assert.equal(report.benchmark.entries.length, 4);
  } finally {
    await browser.close();
    await new Promise(r => server.close(r));
  }
});
