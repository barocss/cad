import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportCloudRepo } from './export-cloud-repo.mjs';

const REPO = resolve(import.meta.dirname, '..');
const { build } = createRequire(join(REPO, 'package.json'))('esbuild');

const SAMPLE_DOC = Object.freeze({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
  ],
});

function createSdkResolverPlugin() {
  const exactExports = new Map();
  for (const dir of ['barocss-cad', 'barocss-cad-projection']) {
    const pkgDir = join(REPO, 'packages', dir);
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
      if (subpath.includes('*')) continue;
      const resolved = typeof target === 'string' ? target : target?.['barocss-source'] ?? target?.import ?? target?.default;
      if (typeof resolved === 'string') {
        exactExports.set(subpath === '.' ? pkg.name : `${pkg.name}${subpath.slice(1)}`, join(pkgDir, resolved));
      }
    }
  }
  return {
    name: 'cloud-sdk-resolver',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^@barocss\// }, args => {
        const target = exactExports.get(args.path);
        return target ? { path: target } : null;
      });
    },
  };
}

test('Stage B exportCloudRepo materializes private barocss/cad-cloud API and executes all 5 endpoints cleanly', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'barocss-cad-cloud-export-'));
  const bundleDir = mkdtempSync(join(tmpdir(), 'barocss-cad-cloud-bundle-'));
  try {
    const receipt = exportCloudRepo({ outDir });
    const pkgRaw = readFileSync(join(outDir, 'package.json'), 'utf8');
    assert.doesNotMatch(pkgRaw, /workspace:/);
    const pkg = JSON.parse(pkgRaw);
    assert.equal(pkg.private, true);
    assert.equal(pkg.dependencies['@barocss/cad'], `^${receipt.sdkVersion}`);
    assert.equal(pkg.dependencies['@barocss/cad-projection'], `^${receipt.sdkVersion}`);
    assert.equal(existsSync(join(outDir, 'wrangler.toml')), true);
    assert.equal(existsSync(join(outDir, '.github/workflows/cloud-ci.yml')), true);

    await build({
      entryPoints: [join(outDir, 'src/handler.ts')],
      outfile: join(bundleDir, 'handler.mjs'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      plugins: [createSdkResolverPlugin()],
      logLevel: 'warning',
    });

    const { createCloudCadHandler } = await import(pathToFileURL(join(bundleDir, 'handler.mjs')).href);
    const handler = createCloudCadHandler({ apiKeys: new Set(['test-secret-key']) });

    // 1. GET /health (public)
    const healthRes = await handler(new Request('https://api.barocss.com/health'));
    assert.equal(healthRes.status, 200);
    assert.equal((await healthRes.json()).ok, true);

    // 2. Unauthorized check
    const unauthRes = await handler(
      new Request('https://api.barocss.com/v1/evaluate', { method: 'POST', body: JSON.stringify({ document: SAMPLE_DOC }) }),
    );
    assert.equal(unauthRes.status, 401);

    const authHeaders = { authorization: 'Bearer test-secret-key', 'content-type': 'application/json' };

    // 3. POST /v1/evaluate
    const evalRes = await handler(
      new Request('https://api.barocss.com/v1/evaluate', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ document: SAMPLE_DOC, density: 2.7, name: 'TestPlate' }),
      }),
    );
    assert.equal(evalRes.status, 200);
    const evalJson = await evalRes.json();
    assert.equal(evalJson.valid, true);
    assert.equal(evalJson.volumeMm3, 24000);
    assert.match(evalJson.step, /^ISO-10303-21;/);

    // 4. POST /v1/drawing
    const drawRes = await handler(
      new Request('https://api.barocss.com/v1/drawing', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ document: SAMPLE_DOC }),
      }),
    );
    assert.equal(drawRes.status, 200);
    const drawJson = await drawRes.json();
    assert.equal(drawJson.valid, true);
    assert.match(drawJson.svg, /<svg[\s>]/);

    // 5. POST /v1/dxf-to-step & POST /v1/dfm-quote
    const sampleDxf = readFileSync(join(REPO, 'examples/starters/dxf-cnc-quoter/sample-bracket.dxf'), 'utf8');
    const dxfStepRes = await handler(
      new Request('https://api.barocss.com/v1/dxf-to-step', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ dxf: sampleDxf, thicknessMm: 6, name: 'Bracket' }),
      }),
    );
    assert.equal(dxfStepRes.status, 200);
    const dxfStepJson = await dxfStepRes.json();
    assert.equal(dxfStepJson.valid, true);
    assert.equal(dxfStepJson.holeCount, 5);
    assert.match(dxfStepJson.step, /^ISO-10303-21;/);

    const quoteRes = await handler(
      new Request('https://api.barocss.com/v1/dfm-quote', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ dxf: sampleDxf, thicknessMm: 6, material: 'al6061', quantity: 10 }),
      }),
    );
    assert.equal(quoteRes.status, 200);
    const quoteJson = await quoteRes.json();
    assert.equal(quoteJson.valid, true);
    assert.ok(quoteJson.unitPriceUsd > 5);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(bundleDir, { recursive: true, force: true });
  }
});
