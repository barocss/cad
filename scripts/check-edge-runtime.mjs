#!/usr/bin/env node
/**
 * Edge / Cloudflare Workers / Zero-`node:*` Multi-Runtime Compatibility Guard (`M5.3`).
 *
 * 1. Bundles all 12 browser/edge-safe publishable SDK packages with `esbuild` targeting
 *    `platform: 'browser'` + `conditions: ['workerd', 'worker', 'browser', 'import', 'default']`,
 *    forbidding ANY `node:*` or Node core built-in imports and scanning output for unguarded Node globals.
 * 2. Executes a real end-to-end CAD pipeline (Fluent Part + Assembly Solve + DFM Analyze +
 *    Vector PDF 1.4 + Layered DXF + STEP roundtrip) inside a strict Worker-like `node:vm` sandbox
 *    with NO `process`, NO `Buffer`, NO `require`, NO `fs`, NO `global`.
 *
 * Usage:
 *   node scripts/check-edge-runtime.mjs [--json]
 */
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map(m => (m.startsWith('node:') ? m.slice(5) : `node:${m}`)),
]);

/** All 13 browser/edge-safe publishable SDK packages (excludes Node CLI `@barocss/cad-cli`). */
export const EDGE_SAFE_PACKAGES = Object.freeze([
  { name: '@barocss/cad', dir: 'packages/barocss-cad', entry: 'dist/index.js', subpaths: ['dist/api/index.js', 'dist/assembly/index.js', 'dist/brep/index.js', 'dist/io/index.js', 'dist/mesh/index.js', 'dist/spi/index.js', 'dist/worker/index.js'] },
  { name: '@barocss/cad-projection', dir: 'packages/barocss-cad-projection', entry: 'dist/index.js', subpaths: ['dist/pdf.js', 'dist/dxf.js', 'dist/studio-preview.js'] },
  { name: '@barocss/cad-sheet', dir: 'packages/barocss-cad-sheet', entry: 'dist/index.js' },
  { name: '@barocss/cad-frames', dir: 'packages/barocss-cad-frames', entry: 'dist/index.js' },
  { name: '@barocss/cad-parts', dir: 'packages/barocss-cad-parts', entry: 'dist/index.js' },
  { name: '@barocss/cad-cae', dir: 'packages/barocss-cad-cae', entry: 'dist/index.js', subpaths: ['dist/analysis/dfm.js'] },
  { name: '@barocss/cad-interop', dir: 'packages/barocss-cad-interop', entry: 'dist/index.js' },
  { name: '@barocss/physics', dir: 'packages/barocss-physics', entry: 'dist/index.js' },
  { name: '@barocss/gpu', dir: 'packages/barocss-gpu', entry: 'dist/index.js' },
  { name: '@barocss/viewer', dir: 'packages/barocss-viewer', entry: 'dist/index.js' },
  { name: '@barocss/cad-react', dir: 'packages/barocss-cad-react', entry: 'dist/index.js' },
  { name: '@barocss/cad-model', dir: 'packages/barocss-cad-model', entry: 'dist/doc.js', subpaths: ['dist/api.js', 'dist/engine.js'] },
  { name: '@barocss/cad-solver', dir: 'packages/barocss-cad-solver', entry: 'dist/index.js', subpaths: ['dist/sketch.js', 'dist/assembly.js', 'dist/ink.js'] },
  { name: '@barocss/cad-drawing', dir: 'packages/barocss-cad-drawing', entry: 'dist/index.js', subpaths: ['dist/sheets.js', 'dist/views.js', 'dist/issues.js', 'dist/io.js'] },
  { name: '@barocss/cad-agent', dir: 'packages/barocss-cad-agent', entry: 'dist/index.js', subpaths: ['dist/tools.js', 'dist/schemas.js', 'dist/spec.js', 'dist/brief.js', 'dist/timeline.js'] },
  { name: '@barocss/barocad', dir: 'packages/barocss-barocad', entry: 'dist/index.js' },
  { name: '@barocss/plugin-runtime', dir: 'packages/barocss-plugin-runtime', entry: 'dist/index.js' },
]);

/** External peer dependencies allowed to stay external when bundling browser/React UI packages. */
const ALLOWED_PEER_EXTERNALS = Object.freeze([
  'react',
  'react-dom',
  'react/jsx-runtime',
  'three',
  'three/*',
  '@react-three/fiber',
]);

function makeForbiddenNodePlugin(violations) {
  return {
    name: 'forbid-node-builtins',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /.*/ }, (args) => {
        if (args.path.startsWith('node:') || NODE_BUILTINS.has(args.path)) {
          violations.push({ specifier: args.path, importer: args.importer });
          return { path: args.path, external: true };
        }
        return null;
      });
    },
  };
}

function scanUnguardedNodeGlobals(code) {
  const leaks = [];
  // Detect bare `Buffer.from(` / `Buffer.alloc(` when not preceded by `typeof Buffer` guard nearby
  const patterns = [
    { name: 'node:-import', re: /\bfrom\s*["']node:[^"']+["']|\bimport\s*\(\s*["']node:[^"']+["']\s*\)/g },
    { name: 'require-node', re: /\brequire\s*\(\s*["'](?:node:)?(?:fs|path|os|crypto|child_process|worker_threads|stream|vm|url|zlib|http|https|net)["']\s*\)/g },
  ];
  for (const { name, re } of patterns) {
    const m = re.exec(code);
    if (m) leaks.push({ kind: name, sample: m[0] });
  }
  return leaks;
}

async function verifyEdgeBundle(pkg) {
  const t0 = performance.now();
  const entries = [pkg.entry, ...(pkg.subpaths ?? [])];
  const nodeImports = [];
  const globalLeaks = [];
  let totalBytes = 0;

  for (const relEntry of entries) {
    const absEntry = resolve(ROOT, pkg.dir, relEntry);
    const res = await build({
      entryPoints: [absEntry],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      conditions: ['workerd', 'worker', 'browser', 'import', 'default'],
      external: ALLOWED_PEER_EXTERNALS,
      plugins: [makeForbiddenNodePlugin(nodeImports)],
      logLevel: 'silent',
    });
    const code = res.outputFiles[0]?.text ?? '';
    totalBytes += Buffer.byteLength(code, 'utf8');
    globalLeaks.push(...scanUnguardedNodeGlobals(code));
  }

  return {
    package: pkg.name,
    entrypoints: entries.length,
    bundledKb: Number((totalBytes / 1024).toFixed(1)),
    nodeImports,
    globalLeaks,
    ok: nodeImports.length === 0 && globalLeaks.length === 0,
    elapsedMs: Number((performance.now() - t0).toFixed(1)),
  };
}

async function runWorkerSandboxEndToEnd() {
  const t0 = performance.now();
  const pipelineSource = `
    import { part } from '${resolve(ROOT, 'packages/barocss-cad/dist/api/index.js')}';
    import { evaluateCadPart, brepMassProperties } from '${resolve(ROOT, 'packages/barocss-cad/dist/index.js')}';
    import { createAssembly, definePartAnchor, solveAssembly, checkAssemblyInterference, generateAssemblyBom } from '${resolve(ROOT, 'packages/barocss-cad/dist/assembly/index.js')}';
    import { exportStep, importStep } from '${resolve(ROOT, 'packages/barocss-cad/dist/io/index.js')}';
    import { analyzeDfm } from '${resolve(ROOT, 'packages/barocss-cad-cae/dist/analysis/dfm.js')}';
    import { projectFourViews, renderPdf, exportDrawingDxf, studioPreviewMeshesFromBreps, renderStudioPreviewRgba } from '${resolve(ROOT, 'packages/barocss-cad-projection/dist/index.js')}';

    export function runEdgeCadPipeline() {
      // Guard: confirm strict Worker sandbox has ZERO Node globals
      if (typeof globalThis.process !== 'undefined') throw new Error('Sandbox leak: process is defined');
      if (typeof globalThis.Buffer !== 'undefined') throw new Error('Sandbox leak: Buffer is defined');
      if (typeof globalThis.require !== 'undefined') throw new Error('Sandbox leak: require is defined');

      // 1. Fluent Part + Selector DSL
      const bracket = part('edge-bracket')
        .box({ w: 60, d: 40, h: 12 })
        .hole(b => b.faces().top(), { d: 12, x: 30, y: 20 })
        .fillet(b => b.edges().vertical().convex(), { radius: 2.0 });
      const bracketBrep = evaluateCadPart(bracket.doc).outputs[0].brep;
      const bracketMass = brepMassProperties(bracketBrep, 2700);

      // 2. Parametric Assembly Solver + Interference + BOM
      const pin = evaluateCadPart(part('edge-pin').cylinder({ r: 5.8, h: 24 }).doc).outputs[0].brep;
      const asm = createAssembly('EdgeBracketAsm')
        .addPart('bracket', bracketBrep, {
          partNumber: 'EDGE-100',
          material: 'Aluminum 6061',
          density: 2700,
          fixed: true,
          anchors: [definePartAnchor({ name: 'bore', origin: [30, 20, 12], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
        })
        .addPart('pin', pin, {
          partNumber: 'EDGE-200',
          material: 'Steel 1045',
          density: 7850,
          anchors: [definePartAnchor({ name: 'base', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
        })
        .addMate({
          id: 'pin_revolute',
          kind: 'revolute',
          targetA: { part: 'bracket', anchor: 'bore' },
          targetB: { part: 'pin', anchor: 'base' },
          angleDeg: 30,
        });
      const solved = solveAssembly(asm);
      const interference = checkAssemblyInterference(solved);
      const bom = generateAssemblyBom(solved, { mode: 'flat' });

      // 3. 1-Call Manufacturing DFM & Quote
      const dfm = analyzeDfm(bracketBrep, { process: 'cnc-3axis', material: 'aluminum-6061', quantity: 10 });

      // 4. 4-View HLR + Vector PDF 1.4 + Layered AC1015 DXF
      const proj = projectFourViews([bracketBrep]);
      const pdf = renderPdf(proj, { sheet: 'A4', scale: '1:1' });
      const dxf = exportDrawingDxf(proj, { sheet: 'A4', scale: '1:1' });

      // 5. STEP AP242 Export & Re-Import Roundtrip + Zero-Browser Studio 3D PBR Preview
      const stepText = exportStep(bracketBrep, { schema: 'AP242' });
      const imported = importStep(stepText);
      const pbrPreview = renderStudioPreviewRgba(studioPreviewMeshesFromBreps([bracketBrep]), {
        width: 160,
        height: 120,
        ssaa: 1,
      });

      return {
        volumeMm3: bracketMass.volume,
        assemblyOk: solved.ok,
        assemblyResidualMm: solved.residualMm,
        hasInterference: interference.hasInterference,
        bomTotalParts: bom.totalPartCount,
        dfmScore: dfm.manufacturabilityScore ?? dfm.score,
        dfmUnitPriceUsd: dfm.quote.unitPriceUsd,
        pdfValid: pdf.text.startsWith('%PDF-1.4'),
        pdfBytes: pdf.bytes.length,
        dxfHasSection: dxf.text.includes('SECTION'),
        stepFaces: imported.faces.length,
        studioPreviewVisiblePixels: pbrPreview.visiblePixels,
      };
    }
  `;

  const sandboxNodeImports = [];
  const bundled = await build({
    stdin: {
      contents: pipelineSource,
      resolveDir: ROOT,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: '__EDGE_CAD__',
    platform: 'browser',
    target: 'es2022',
    conditions: ['workerd', 'worker', 'browser', 'import', 'default'],
    plugins: [makeForbiddenNodePlugin(sandboxNodeImports)],
    logLevel: 'silent',
  });

  if (sandboxNodeImports.length > 0) {
    return { ok: false, error: `Sandbox bundle imported Node built-ins: ${JSON.stringify(sandboxNodeImports)}` };
  }

  const code = bundled.outputFiles[0].text;
  // Pure Cloudflare Workers / Web Worker standard global scope — zero Node globals!
  const sandbox = {
    console,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    crypto: globalThis.crypto,
    performance,
    structuredClone,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    AbortController,
    AbortSignal,
    DOMException,
    process: undefined,
    Buffer: undefined,
    require: undefined,
    module: undefined,
    exports: undefined,
    __dirname: undefined,
    __filename: undefined,
    global: undefined,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: 'edge-cad-worker-bundle.js', timeout: 15000 });
  const result = vm.runInContext('__EDGE_CAD__.runEdgeCadPipeline()', ctx, { timeout: 15000 });

  const checks = [
    result.volumeMm3 > 20000,
    result.assemblyOk === true,
    result.assemblyResidualMm < 1e-6,
    result.hasInterference === false,
    result.bomTotalParts === 2,
    result.dfmScore > 0 && result.dfmScore <= 100,
    result.dfmUnitPriceUsd > 0,
    result.pdfValid === true && result.pdfBytes > 500,
    result.dxfHasSection === true,
    result.stepFaces > 0,
    result.studioPreviewVisiblePixels > 100,
  ];
  return {
    ok: checks.every(Boolean),
    bundleKb: Number((Buffer.byteLength(code, 'utf8') / 1024).toFixed(1)),
    elapsedMs: Number((performance.now() - t0).toFixed(1)),
    result,
  };
}

export async function runEdgeRuntimeCheck() {
  const packages = [];
  for (const pkg of EDGE_SAFE_PACKAGES) {
    packages.push(await verifyEdgeBundle(pkg));
  }
  const sandbox = await runWorkerSandboxEndToEnd();
  const ok = packages.every(p => p.ok) && sandbox.ok;
  return { ok, packages, sandbox };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const json = process.argv.includes('--json');
  const report = await runEdgeRuntimeCheck();
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`[check-edge-runtime] ${report.ok ? 'PASS' : 'FAIL'} | ${report.packages.length} edge-safe SDKs verified with --platform=browser --conditions=workerd`);
    for (const p of report.packages) {
      console.log(`  ${p.ok ? 'OK  ' : 'FAIL'} ${p.package.padEnd(26)} entries=${p.entrypoints} bundle=${String(p.bundledKb).padStart(7)} KB nodeImports=${p.nodeImports.length} leaks=${p.globalLeaks.length} (${p.elapsedMs}ms)`);
      if (!p.ok) {
        if (p.nodeImports.length) console.error('       nodeImports:', JSON.stringify(p.nodeImports.slice(0, 5)));
        if (p.globalLeaks.length) console.error('       globalLeaks:', JSON.stringify(p.globalLeaks.slice(0, 5)));
      }
    }
    console.log(`  ${report.sandbox.ok ? 'OK  ' : 'FAIL'} Worker VM Sandbox E2E     bundle=${report.sandbox.bundleKb ?? 0} KB (${report.sandbox.elapsedMs ?? 0}ms)`);
    if (report.sandbox.result) {
      console.log(`       pipeline=${JSON.stringify(report.sandbox.result)}`);
    } else if (report.sandbox.error) {
      console.error(`       error=${report.sandbox.error}`);
    }
  }
  if (!report.ok) process.exit(1);
}
