#!/usr/bin/env node
/**
 * End-to-end verification runner for all 3 BaroCSS CAD Killer Starter Kits (US-005):
 *   1. React 3D Product Configurator (<150 lines TSX + headless evaluation)
 *   2. DXF-to-3D CNC Sheet/Plate Quoter (ASCII DXF -> B-Rep -> DFM quote + STEP + 4-view HLR SVG)
 *   3. AI Code-to-STEP Agent Loop (JSX DSL -> checkBrep + wall/mass oracle -> self-repair -> STEP + SVG)
 *
 * Usage:
 *   node examples/starters/verify-starters.mjs [--write-svgs /tmp/starter-svgs]
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const REPO = resolve(HERE, '../..');
const { build } = createRequire(join(REPO, 'package.json'))('esbuild');

const SDK_PACKAGES = Object.freeze([
  'barocss-cad',
  'barocss-cad-projection',
  'barocss-cad-react',
  'barocss-viewer',
  'barocss-gpu',
]);

function createWorkspaceResolverPlugin() {
  const exactExports = new Map();
  for (const dir of SDK_PACKAGES) {
    const pkgDir = join(REPO, 'packages', dir);
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
      if (subpath.includes('*')) continue;
      const resolved =
        typeof target === 'string'
          ? target
          : target?.['barocss-source'] ?? target?.import ?? target?.default;
      if (typeof resolved === 'string') {
        const key = subpath === '.' ? pkg.name : `${pkg.name}${subpath.slice(1)}`;
        exactExports.set(key, join(pkgDir, resolved));
      }
    }
  }

  return {
    name: 'barocss-workspace-exports',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^@barocss\// }, args => {
        const target = exactExports.get(args.path);
        return target ? { path: target } : null;
      });
    },
  };
}

const writeSvgIdx = process.argv.indexOf('--write-svgs');
const writeSvgDir = writeSvgIdx >= 0 && process.argv[writeSvgIdx + 1] ? resolve(process.argv[writeSvgIdx + 1]) : null;

const tmp = mkdtempSync(join(tmpdir(), 'barocss-starters-verify-'));
try {
  const plugin = createWorkspaceResolverPlugin();

  // Bundle all 3 starter modules + verify ConfiguratorApp.tsx compiles cleanly with React JSX.
  await build({
    entryPoints: {
      configurator: join(HERE, 'react-product-configurator/configurator-model.ts'),
      configuratorApp: join(HERE, 'react-product-configurator/ConfiguratorApp.tsx'),
      quoter: join(HERE, 'dxf-cnc-quoter/quoter.ts'),
      agentLoop: join(HERE, 'ai-code-to-step-loop/agent-loop.ts'),
    },
    outdir: tmp,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    jsx: 'automatic',
    nodePaths: [
      join(REPO, 'node_modules'),
      join(REPO, 'packages/barocss-cad-react/node_modules'),
    ],
    plugins: [plugin],
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
  });

  // 1. Verify Demo 1 — React 3D Product Configurator
  const appLines = readFileSync(join(HERE, 'react-product-configurator/ConfiguratorApp.tsx'), 'utf8')
    .trimEnd()
    .split('\n').length;
  assert.ok(appLines <= 150, `ConfiguratorApp.tsx must be <= 150 lines, got ${appLines}`);

  const { evaluateConfiguratorPart, DEFAULT_CONFIGURATOR_PARAMS } = await import(
    pathToFileURL(join(tmp, 'configurator.mjs')).href
  );
  const demo1 = evaluateConfiguratorPart(DEFAULT_CONFIGURATOR_PARAMS);
  assert.equal(demo1.valid, true, 'Demo 1 B-Rep must pass strict validity check');
  assert.ok(demo1.volumeMm3 > 45000 && demo1.volumeMm3 < 58000, `Unexpected Demo 1 volume: ${demo1.volumeMm3}`);
  assert.ok(demo1.massGrams > 120 && demo1.massGrams < 160, `Unexpected Demo 1 mass: ${demo1.massGrams}`);
  assert.match(demo1.step, /^ISO-10303-21;/, 'Demo 1 STEP must start with ISO-10303-21');
  assert.match(demo1.svg, /<svg[\s>]/, 'Demo 1 SVG must render valid <svg>');
  assert.ok(demo1.svg.length > 2000, 'Demo 1 SVG must contain rich 4-view HLR geometry');

  // Also test parameter mutation (live configurator resize).
  const demo1Wide = evaluateConfiguratorPart({ ...DEFAULT_CONFIGURATOR_PARAMS, width: 120, thickness: 14 });
  assert.equal(demo1Wide.valid, true);
  assert.ok(demo1Wide.volumeMm3 > demo1.volumeMm3 * 1.5, 'Resized configurator plate must increase volume');

  // 2. Verify Demo 2 — DXF-to-3D CNC Sheet/Plate Quoter
  const { quoteDxfPart } = await import(pathToFileURL(join(tmp, 'quoter.mjs')).href);
  const sampleDxf = readFileSync(join(HERE, 'dxf-cnc-quoter/sample-bracket.dxf'), 'utf8');
  const demo2 = quoteDxfPart(sampleDxf, { thicknessMm: 6, material: 'al6061', quantity: 10, partName: 'SampleBracket' });
  assert.equal(demo2.brepValid, true, 'Demo 2 extruded DXF solid must pass strict B-Rep check');
  assert.equal(demo2.holeCount, 5, 'Sample bracket DXF must detect 1 center bore + 4 corner bolt holes');
  assert.deepEqual(demo2.stockSizeMm, [100, 60, 6]);
  // Exact net area: 100*60 - 4*(8*8/2) - pi*11^2 - 4*pi*3.3^2 = 5872 - 380.1327 - 136.8478 = 5355.02 mm^2 -> *6 = 32130.1 mm^3
  assert.ok(Math.abs(demo2.volumeMm3 - 32130.12) < 5, `Unexpected Demo 2 volume: ${demo2.volumeMm3}`);
  assert.ok(demo2.unitPriceUsd > 5 && demo2.unitPriceUsd < 50, `Unexpected Demo 2 unit price: ${demo2.unitPriceUsd}`);
  assert.ok(demo2.dfmChecks.every(c => c.ok), `Demo 2 DFM checks failed: ${JSON.stringify(demo2.dfmChecks)}`);
  assert.match(demo2.step, /^ISO-10303-21;/);
  assert.match(demo2.svg, /<svg[\s>]/);

  // 3. Verify Demo 3 — AI Code-to-STEP Agent Loop
  const { runAiCadAgentLoop, DEFAULT_AGENT_SPEC } = await import(pathToFileURL(join(tmp, 'agentLoop.mjs')).href);
  const demo3 = runAiCadAgentLoop(DEFAULT_AGENT_SPEC);
  assert.equal(demo3.converged, true, 'Demo 3 AI agent loop must converge');
  assert.equal(demo3.attempts.length, 2, 'Demo 3 should fail Attempt 1 on wall check and converge on Attempt 2');
  assert.equal(demo3.attempts[0].passed, false);
  assert.match(demo3.attempts[0].feedback[0], /Minimum radial wall violation/);
  assert.equal(demo3.attempts[1].passed, true);
  assert.equal(demo3.attempts[1].brepValid, true);
  assert.ok(demo3.step && /^ISO-10303-21;/.test(demo3.step));
  assert.ok(demo3.svg && /<svg[\s>]/.test(demo3.svg));

  if (writeSvgDir) {
    mkdirSync(writeSvgDir, { recursive: true });
    writeFileSync(join(writeSvgDir, 'demo1-configurator.svg'), demo1.svg, 'utf8');
    writeFileSync(join(writeSvgDir, 'demo2-dxf-quoter.svg'), demo2.svg, 'utf8');
    writeFileSync(join(writeSvgDir, 'demo3-ai-agent.svg'), demo3.svg, 'utf8');
  }

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        demo1_configurator: {
          tsxLines: appLines,
          volumeMm3: Number(demo1.volumeMm3.toFixed(1)),
          massGrams: Number(demo1.massGrams.toFixed(1)),
          stepKb: Number((Buffer.byteLength(demo1.step, 'utf8') / 1024).toFixed(1)),
          elapsedMs: demo1.elapsedMs,
        },
        demo2_dxf_quoter: {
          stockSizeMm: demo2.stockSizeMm,
          holeCount: demo2.holeCount,
          volumeMm3: demo2.volumeMm3,
          massGrams: demo2.massGrams,
          unitPriceUsd: demo2.unitPriceUsd,
          elapsedMs: demo2.elapsedMs,
        },
        demo3_ai_agent_loop: {
          converged: demo3.converged,
          attempts: demo3.attempts.map(a => ({
            attempt: a.attempt,
            passed: a.passed,
            radialWallMm: a.radialWallMm,
            massGrams: a.massGrams,
            elapsedMs: a.elapsedMs,
          })),
        },
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
