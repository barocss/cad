#!/usr/bin/env node
/**
 * Stage B / Phase 2 scaffold exporter for `barocss/cad-cloud` (Private Commercial CAD API).
 *
 * Materializes a standalone, Cloudflare Workers & Node 22 Edge-compatible stateless HTTP API
 * consuming MIT `@barocss/cad` and `@barocss/cad-projection` via npm (zero WASM):
 *   - GET  /health
 *   - POST /v1/evaluate     (parametric CadPartDocument -> strict B-Rep + mass + STEP AP242)
 *   - POST /v1/drawing      (CadPartDocument -> deterministic 4-view 2D HLR SVG)
 *   - POST /v1/dxf-to-step  (ASCII DXF R12/2000+ -> extruded watertight B-Rep + STEP AP242)
 *   - POST /v1/dfm-quote    (ASCII DXF + thickness/material -> DFM checks + volume/mass/cost quote)
 *
 * Usage:
 *   node scripts/export-cloud-repo.mjs --out /tmp/barocss-cad-cloud [--sdk-version 0.1.0]
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CLOUD_GITIGNORE = `node_modules/
dist/
.wrangler/
.env
.env.local
.DS_Store
`;

const CLOUD_SDK_PACKAGES = Object.freeze([
  '@barocss/cad',
  '@barocss/cad-projection',
]);

function buildCloudOverrides(baseUrl, sdkVersion) {
  if (!baseUrl) return null;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const overrides = {};
  for (const name of CLOUD_SDK_PACKAGES) {
    overrides[name] = `${cleanBase}/${name.replace(/^@/, '').replace(/\//g, '-')}-${sdkVersion}.tgz`;
  }
  return overrides;
}

function buildCloudPackageJson(sdkVersion, sdkTarballsBaseUrl) {
  const overrides = buildCloudOverrides(sdkTarballsBaseUrl, sdkVersion);
  const depSpec = name => (overrides ? overrides[name] : `^${sdkVersion}`);
  return {
    name: '@barocss/cad-cloud',
    version: sdkVersion,
    private: true,
    type: 'module',
    description: 'BaroCSS Cloud — Serverless Headless CAD API (STEP, DXF, 2D HLR Drawings, DFM Quotes)',
    engines: { node: '>=22.0.0' },
    scripts: {
      start: 'node src/server.mjs',
      test: 'node --test tests/handler.test.mjs',
    },
    dependencies: {
      '@barocss/cad': depSpec('@barocss/cad'),
      '@barocss/cad-projection': depSpec('@barocss/cad-projection'),
    },
    ...(overrides ? { pnpm: { overrides } } : {}),
  };
}

function buildCloudHandlerTs() {
  return `import { checkBrep, evaluateCadPart, massPropertiesOf, outputOf } from '@barocss/cad';
import { dxfToSketchCurves, exportStep, parseDxf } from '@barocss/cad/io';
import { projectFourViews, renderSvg } from '@barocss/cad-projection';
import type { CadPartDocument } from '@barocss/cad';

export interface CloudApiConfig {
  /** Optional static API keys accepted via Authorization: Bearer <key> or x-api-key. */
  readonly apiKeys?: ReadonlySet<string>;
  /** Maximum accepted JSON request body size in bytes (FR-4 budget). Default: 2 MiB. */
  readonly maxBodyBytes?: number;
  /** Maximum DXF group-code/value pairs accepted (FR-4 budget). Default: 250,000. */
  readonly maxDxfPairs?: number;
}

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_DXF_PAIRS = 250_000;

const MATERIAL_RATES = Object.freeze({
  al6061: Object.freeze({ label: 'Aluminum 6061-T6', densityGCm3: 2.7, usdPerKg: 9.5, setupFeeUsd: 14 }),
  steel304: Object.freeze({ label: 'Stainless Steel 304', densityGCm3: 8.0, usdPerKg: 14.0, setupFeeUsd: 18 }),
  brass360: Object.freeze({ label: 'Brass C360', densityGCm3: 8.5, usdPerKg: 18.5, setupFeeUsd: 15 }),
} as const);

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function extractApiKey(request: Request): string | null {
  const headerKey = request.headers.get('x-api-key');
  if (headerKey) return headerKey.trim();
  const auth = request.headers.get('authorization');
  if (auth && /^Bearer\\s+/i.test(auth)) return auth.replace(/^Bearer\\s+/i, '').trim();
  return null;
}

async function readJsonBudgeted(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw Object.assign(new Error(\`Request body exceeds \${maxBytes} bytes limit\`), { status: 413 });
  }
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('JSON request body must be an object'), { status: 400 });
  }
  return parsed as Record<string, unknown>;
}

function evaluateTargetBrep(doc: CadPartDocument, outputId?: string) {
  const snapshot = evaluateCadPart(doc);
  const targetId = outputId ?? doc.features.at(-1)?.id;
  if (!targetId) throw Object.assign(new Error('Document has no features to evaluate'), { status: 400 });
  const solid = outputOf(snapshot, targetId);
  const audit = checkBrep(solid.brep, { strict: true });
  return { solid, audit, targetId };
}

/**
 * Stateless Fetch API handler compatible with Cloudflare Workers, Deno, Bun, and Node 22.
 */
export function createCloudCadHandler(config: CloudApiConfig = {}) {
  const maxBodyBytes = config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxDxfPairs = config.maxDxfPairs ?? DEFAULT_MAX_DXF_PAIRS;

  return async function handleRequest(request: Request): Promise<Response> {
    const t0 = performance.now();
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/health') {
      return json(200, { ok: true, service: 'barocss-cad-cloud', runtime: 'pure-ts-zero-wasm' });
    }

    if (config.apiKeys && config.apiKeys.size > 0) {
      const key = extractApiKey(request);
      if (!key || !config.apiKeys.has(key)) {
        return json(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Valid API key required' } });
      }
    }

    if (request.method !== 'POST') {
      return json(405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST for /v1/* endpoints' } });
    }

    try {
      const payload = await readJsonBudgeted(request, maxBodyBytes);

      if (url.pathname === '/v1/evaluate') {
        const doc = payload.document as CadPartDocument | undefined;
        if (!doc) return json(400, { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing document' } });
        const density = typeof payload.density === 'number' && payload.density > 0 ? payload.density : 2.7;
        const name = typeof payload.name === 'string' && payload.name ? payload.name : 'CloudPart';
        const { solid, audit } = evaluateTargetBrep(doc, typeof payload.outputId === 'string' ? payload.outputId : undefined);
        const mass = massPropertiesOf(solid, density);
        const step = exportStep(solid.brep, { name, schema: 'AP242' });
        return json(200, {
          ok: true,
          valid: audit.valid,
          volumeMm3: Number(mass.volume.toFixed(3)),
          massGrams: Number(mass.mass.toFixed(3)),
          step,
          elapsedMs: Number((performance.now() - t0).toFixed(2)),
        });
      }

      if (url.pathname === '/v1/drawing') {
        const doc = payload.document as CadPartDocument | undefined;
        if (!doc) return json(400, { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing document' } });
        const width = typeof payload.width === 'number' ? Math.min(2000, Math.max(200, payload.width)) : 720;
        const height = typeof payload.height === 'number' ? Math.min(2000, Math.max(200, payload.height)) : 480;
        const { solid, audit } = evaluateTargetBrep(doc, typeof payload.outputId === 'string' ? payload.outputId : undefined);
        const drawing = projectFourViews([solid.brep], { hidden: true });
        const svg = renderSvg(drawing, { width, height, hidden: true });
        return json(200, {
          ok: true,
          valid: audit.valid,
          views: drawing.views.map(v => v.id),
          svg,
          elapsedMs: Number((performance.now() - t0).toFixed(2)),
        });
      }

      if (url.pathname === '/v1/dxf-to-step' || url.pathname === '/v1/dfm-quote') {
        const dxf = typeof payload.dxf === 'string' ? payload.dxf : '';
        const thicknessMm = typeof payload.thicknessMm === 'number' ? payload.thicknessMm : 0;
        if (!dxf.trim() || !Number.isFinite(thicknessMm) || thicknessMm <= 0) {
          return json(400, { ok: false, error: { code: 'BAD_REQUEST', message: 'Provide non-empty dxf and positive thicknessMm' } });
        }
        const parsed = parseDxf(dxf, { maxPairs: maxDxfPairs });
        const sketch = dxfToSketchCurves(parsed.document);
        if (sketch.profiles.length === 0) {
          return json(422, { ok: false, error: { code: 'NO_CLOSED_PROFILE', message: 'No closed outer DXF profile loop found' } });
        }
        const profile = [...sketch.profiles].sort((a, b) => b.netArea - a.netArea)[0];
        const snapshot = evaluateCadPart({
          format: 'barocss-cad-part',
          version: 1,
          units: 'mm',
          parameters: {},
          features: [
            { id: 'sk', kind: 'sketch', profile: 'loop', segments: profile.outer, holes: profile.holes },
            { id: 'plate', kind: 'extrude', sketch: 'sk', height: thicknessMm },
          ],
        });
        const solid = outputOf(snapshot, 'plate');
        const audit = checkBrep(solid.brep, { strict: true });

        if (url.pathname === '/v1/dxf-to-step') {
          const name = typeof payload.name === 'string' && payload.name ? payload.name : 'DxfPart';
          const step = exportStep(solid.brep, { name, schema: 'AP242' });
          return json(200, {
            ok: true,
            valid: audit.valid,
            holeCount: profile.holes.length,
            step,
            elapsedMs: Number((performance.now() - t0).toFixed(2)),
          });
        }

        const matKey = (typeof payload.material === 'string' && payload.material in MATERIAL_RATES
          ? payload.material
          : 'al6061') as keyof typeof MATERIAL_RATES;
        const mat = MATERIAL_RATES[matKey];
        const qty = typeof payload.quantity === 'number' && payload.quantity >= 1 ? Math.floor(payload.quantity) : 1;
        const mass = massPropertiesOf(solid, mat.densityGCm3);
        const stockW = profile.bounds.max[0] - profile.bounds.min[0];
        const stockH = profile.bounds.max[1] - profile.bounds.min[1];
        const stockKg = ((stockW * stockH * thicknessMm) / 1000) * mat.densityGCm3 / 1000;
        const unitPriceUsd = Number(
          (mat.setupFeeUsd / qty + stockKg * mat.usdPerKg * 1.35 + profile.holes.length * 0.65 + (stockW + stockH) * 0.03).toFixed(2),
        );
        return json(200, {
          ok: true,
          valid: audit.valid,
          material: mat.label,
          stockSizeMm: [Number(stockW.toFixed(2)), Number(stockH.toFixed(2)), thicknessMm],
          holeCount: profile.holes.length,
          volumeMm3: Number(mass.volume.toFixed(2)),
          massGrams: Number(mass.mass.toFixed(2)),
          unitPriceUsd,
          totalPriceUsd: Number((unitPriceUsd * qty).toFixed(2)),
          elapsedMs: Number((performance.now() - t0).toFixed(2)),
        });
      }

      return json(404, { ok: false, error: { code: 'NOT_FOUND', message: \`Unknown route \${url.pathname}\` } });
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === 'number' ? (error as { status: number }).status : 422;
      const message = error instanceof Error ? error.message : String(error);
      return json(status, { ok: false, error: { code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'KERNEL_ERROR', message } });
    }
  };
}

export default {
  fetch(request: Request): Promise<Response> {
    return createCloudCadHandler()(request);
  },
};
`;
}

function buildCloudServerMjs() {
  return `#!/usr/bin/env node
import { createServer } from 'node:http';
import { createCloudCadHandler } from './handler.ts';

const port = Number(process.env.PORT ?? 8787);
const apiKeys = process.env.CAD_CLOUD_API_KEYS
  ? new Set(process.env.CAD_CLOUD_API_KEYS.split(',').map(s => s.trim()).filter(Boolean))
  : undefined;
const handler = createCloudCadHandler({ apiKeys });

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const url = \`http://\${req.headers.host ?? '127.0.0.1'}\${req.url ?? '/'}\`;
  const request = new Request(url, {
    method: req.method,
    headers: req.headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
  });
  const response = await handler(request);
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, '127.0.0.1', () => {
  console.log(\`barocss/cad-cloud listening on http://127.0.0.1:\${port}\`);
});
`;
}

function buildWranglerToml() {
  return `name = "barocss-cad-cloud"
main = "src/handler.ts"
compatibility_date = "2026-01-01"
`;
}

function buildCloudWorkflow() {
  return `name: BaroCSS Cloud API CI

on:
  push:
    branches: [main]
  pull_request:
  repository_dispatch:
    types: [sdk-released]
  workflow_dispatch:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9.15.4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install
      - run: pnpm test
`;
}

function buildCloudReadme(sdkVersion) {
  return `# BaroCSS Cloud API (\`barocss/cad-cloud\`, Private Commercial)

Serverless stateless Headless CAD HTTP API built on MIT \`@barocss/cad@^${sdkVersion}\` and \`@barocss/cad-projection@^${sdkVersion}\` (**zero WASM** — runs on Cloudflare Workers & Node 22).

## Endpoints

- \`GET /health\` — service readiness
- \`POST /v1/evaluate\` — parametric \`CadPartDocument\` → strict B-Rep + mass + STEP AP242
- \`POST /v1/drawing\` — parametric \`CadPartDocument\` → deterministic 4-view 2D HLR SVG
- \`POST /v1/dxf-to-step\` — ASCII DXF R12/2000+ → extruded watertight B-Rep + STEP AP242
- \`POST /v1/dfm-quote\` — ASCII DXF + material/thickness → DFM & manufacturing unit quote

## Run Locally

\`\`\`sh
pnpm install
pnpm start
\`\`\`
`;
}

function buildCloudHandlerTestMjs() {
  return `import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudCadHandler } from '../src/handler.ts';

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

const SAMPLE_DXF = [
  '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'OUTER', '90', '4', '70', '1',
  '10', '0', '20', '0', '10', '80', '20', '0', '10', '80', '20', '50', '10', '0', '20', '50',
  '0', 'CIRCLE', '8', 'HOLES', '10', '40', '20', '25', '40', '10',
  '0', 'ENDSEC', '0', 'EOF',
].join('\\n');

test('barocss/cad-cloud serves /health, auth guard, /v1/evaluate, /v1/drawing, /v1/dxf-to-step, and /v1/dfm-quote', async () => {
  const handler = createCloudCadHandler({ apiKeys: new Set(['ci-key']) });
  const headers = { authorization: 'Bearer ci-key', 'content-type': 'application/json' };

  const health = await handler(new Request('https://api.barocss.com/health'));
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const denied = await handler(
    new Request('https://api.barocss.com/v1/evaluate', { method: 'POST', body: JSON.stringify({ document: SAMPLE_DOC }) }),
  );
  assert.equal(denied.status, 401);

  const evalRes = await handler(
    new Request('https://api.barocss.com/v1/evaluate', {
      method: 'POST',
      headers,
      body: JSON.stringify({ document: SAMPLE_DOC, density: 2.7, name: 'CiPlate' }),
    }),
  );
  assert.equal(evalRes.status, 200);
  const evalJson = await evalRes.json();
  assert.equal(evalJson.valid, true);
  assert.equal(evalJson.volumeMm3, 24000);
  assert.match(evalJson.step, /^ISO-10303-21;/);

  const drawRes = await handler(
    new Request('https://api.barocss.com/v1/drawing', {
      method: 'POST',
      headers,
      body: JSON.stringify({ document: SAMPLE_DOC }),
    }),
  );
  assert.equal(drawRes.status, 200);
  const drawJson = await drawRes.json();
  assert.equal(drawJson.valid, true);
  assert.match(drawJson.svg, /<svg[\\s>]/);

  const dxfStepRes = await handler(
    new Request('https://api.barocss.com/v1/dxf-to-step', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dxf: SAMPLE_DXF, thicknessMm: 6, name: 'CiBracket' }),
    }),
  );
  assert.equal(dxfStepRes.status, 200);
  const dxfStepJson = await dxfStepRes.json();
  assert.equal(dxfStepJson.valid, true);
  assert.equal(dxfStepJson.holeCount, 1);
  assert.match(dxfStepJson.step, /^ISO-10303-21;/);

  const quoteRes = await handler(
    new Request('https://api.barocss.com/v1/dfm-quote', {
      method: 'POST',
      headers,
      body: JSON.stringify({ dxf: SAMPLE_DXF, thicknessMm: 6, material: 'al6061', quantity: 5 }),
    }),
  );
  assert.equal(quoteRes.status, 200);
  const quoteJson = await quoteRes.json();
  assert.equal(quoteJson.valid, true);
  assert.ok(quoteJson.unitPriceUsd > 1);
});
`;
}

export function exportCloudRepo({ rootDir = ROOT, outDir, sdkVersion, sdkTarballsBaseUrl } = {}) {
  if (!outDir) throw new Error('exportCloudRepo requires an explicit outDir');
  const absOut = resolve(outDir);
  const cadPkg = JSON.parse(readFileSync(join(rootDir, 'packages/barocss-cad/package.json'), 'utf8'));
  const resolvedVersion = sdkVersion || cadPkg.version;
  if (!resolvedVersion || resolvedVersion === '0.0.0') {
    throw new Error(`Refusing to export cloud repo against invalid SDK version "${resolvedVersion}"`);
  }

  rmSync(absOut, { recursive: true, force: true });
  mkdirSync(join(absOut, 'src'), { recursive: true });
  mkdirSync(join(absOut, 'tests'), { recursive: true });
  mkdirSync(join(absOut, '.github/workflows'), { recursive: true });

  writeFileSync(
    join(absOut, 'package.json'),
    JSON.stringify(buildCloudPackageJson(resolvedVersion, sdkTarballsBaseUrl), null, 2) + '\n',
    'utf8',
  );
  writeFileSync(join(absOut, 'src/handler.ts'), buildCloudHandlerTs(), 'utf8');
  writeFileSync(join(absOut, 'src/server.mjs'), buildCloudServerMjs(), 'utf8');
  writeFileSync(join(absOut, 'tests/handler.test.mjs'), buildCloudHandlerTestMjs(), 'utf8');
  writeFileSync(join(absOut, 'wrangler.toml'), buildWranglerToml(), 'utf8');
  writeFileSync(join(absOut, '.gitignore'), CLOUD_GITIGNORE, 'utf8');
  writeFileSync(join(absOut, 'README.md'), buildCloudReadme(resolvedVersion), 'utf8');
  writeFileSync(join(absOut, '.github/workflows/cloud-ci.yml'), buildCloudWorkflow(), 'utf8');

  return {
    outDir: absOut,
    sdkVersion: resolvedVersion,
    handlerPath: join(absOut, 'src/handler.ts'),
  };
}

function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const verIdx = args.indexOf('--sdk-version');
  const urlIdx = args.indexOf('--sdk-tarballs-base-url');
  const outDir = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : '';
  const sdkVersion = verIdx >= 0 && args[verIdx + 1] ? args[verIdx + 1] : undefined;
  const sdkTarballsBaseUrl = urlIdx >= 0 && args[urlIdx + 1] ? args[urlIdx + 1] : undefined;

  if (!outDir) {
    console.error('Usage: node scripts/export-cloud-repo.mjs --out <dir> [--sdk-version 0.1.0] [--sdk-tarballs-base-url <url>]');
    process.exit(1);
  }

  const receipt = exportCloudRepo({ rootDir: ROOT, outDir, sdkVersion, sdkTarballsBaseUrl });
  console.log(JSON.stringify({ status: 'OK', ...receipt }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
