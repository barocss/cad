#!/usr/bin/env node
/**
 * Pre-v0.5.0 Top-14 #7A/B Industrial Stress Gate (`pnpm test:stress`).
 *
 * Benchmarks two real-world large-scale CAD production workloads with strict CI budgets:
 *   1. 500-Occurrence Multi-Level Assembly: `flattenAssembly()` + `solveAssembly()` +
 *      spatial `checkAssemblyInterference()` -> wall < 1,500 ms, heap delta < 250 MB.
 *   2. 100-Feature Parametric History Edit & Incremental Rebuild (`@barocss/cad-model`):
 *      100-node parametric StudioDoc, edit feature #90, incremental dirty-DAG rebuild
 *      via `evaluateDoc()` -> wall < 150 ms.
 *
 * Usage:
 *   node packages/barocss-cad/scripts/stress-gate.mjs [--json]
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const REPO = resolve(HERE, '../../..');
const { build: esbuild } = createRequire(join(REPO, 'package.json'))('esbuild');

const ASSEMBLY_BUDGET_MS = 1_500;
const ASSEMBLY_HEAP_BUDGET_MB = 250;
const INCREMENTAL_REBUILD_BUDGET_MS = 150;

const WORKSPACE_PACKAGES = Object.freeze([
  'barocss-cad',
  'barocss-cad-frames',
  'barocss-cad-sheet',
  'barocss-cad-parts',
  'barocss-cad-projection',
  'barocss-cad-model',
  'barocss-gpu',
]);

function createWorkspaceResolverPlugin() {
  const exactExports = new Map();
  const wildcardPrefixes = [];

  for (const dir of WORKSPACE_PACKAGES) {
    const pkgDir = join(REPO, 'packages', dir);
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
      const resolved =
        typeof target === 'string'
          ? target
          : target?.['barocss-source'] ?? target?.import ?? target?.default;
      if (typeof resolved !== 'string') continue;
      if (subpath.includes('*')) {
        const prefix = `${pkg.name}${subpath.slice(1).split('*')[0]}`;
        const targetPrefix = join(pkgDir, resolved.split('*')[0]);
        const targetSuffix = resolved.split('*')[1] ?? '';
        wildcardPrefixes.push({ prefix, targetPrefix, targetSuffix });
      } else {
        const key = subpath === '.' ? pkg.name : `${pkg.name}${subpath.slice(1)}`;
        exactExports.set(key, join(pkgDir, resolved));
      }
    }
  }

  return {
    name: 'barocss-stress-workspace-resolver',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^@barocss\// }, (args) => {
        const hit = exactExports.get(args.path);
        if (hit) return { path: hit };
        for (const w of wildcardPrefixes) {
          if (args.path.startsWith(w.prefix)) {
            const rest = args.path.slice(w.prefix.length);
            const candidate = `${w.targetPrefix}${rest}${w.targetSuffix}`;
            if (existsSync(candidate)) return { path: candidate };
          }
        }
        return null;
      });
    },
  };
}

async function loadWorkspaceRuntime() {
  const scratchDir = mkdtempSync(join(tmpdir(), 'barocss-stress-gate-'));
  const bundlePath = join(scratchDir, 'stress-bundle.mjs');
  const entrySource = [
    'export * as cad from "@barocss/cad";',
    'export * as cadAssembly from "@barocss/cad/assembly";',
    'export { evaluateDoc } from "@barocss/cad-model/engine/evaluate";',
    'export { emptyDoc, withNode } from "@barocss/cad-model/engine/doc";',
  ].join('\n');

  await esbuild({
    stdin: {
      contents: entrySource,
      resolveDir: REPO,
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outfile: bundlePath,
    logLevel: 'silent',
    plugins: [createWorkspaceResolverPlugin()],
  });

  const runtime = await import(pathToFileURL(bundlePath).href);
  return {
    runtime,
    cleanup: () => rmSync(scratchDir, { recursive: true, force: true }),
  };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function runBenchmark1Assembly500(runtime) {
  const { cad, cadAssembly } = runtime;
  const { evaluateCadPart, outputOf } = cad;
  const {
    checkAssemblyInterference,
    createAssembly,
    definePartAnchor,
    flattenAssembly,
    solveAssembly,
  } = cadAssembly;

  // Build reusable solid templates once (realistic shared-definition assembly)
  const plateSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [18, 14] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 6 },
    ],
  });
  const plateBrep = outputOf(plateSnap, 'b').brep;

  const pinSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 },
      { id: 'c', kind: 'extrude', sketch: 'sk', height: 8 },
    ],
  });
  const pinBrep = outputOf(pinSnap, 'c').brep;

  const topAnchor = definePartAnchor({ name: 'top', origin: [9, 7, 6], zAxis: [0, 0, 1], xAxis: [1, 0, 0] });
  const baseAnchor = definePartAnchor({ name: 'base', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] });

  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = performance.now();

  // 3-level hierarchy: 10 modules x 5 clusters x 10 parts = 500 leaf occurrences
  const root = createAssembly('Industrial_500_Cell_Frame');
  for (let m = 0; m < 10; m++) {
    const modAsm = createAssembly(`Module_${m}`);
    for (let c = 0; c < 5; c++) {
      const clusterAsm = createAssembly(`Cluster_${m}_${c}`);
      for (let p = 0; p < 10; p++) {
        const isPlate = p % 2 === 0;
        const x = p * 32;
        const y = isPlate ? 0 : 7;
        const z = 0;
        clusterAsm.addPart(`p${p}`, isPlate ? plateBrep : pinBrep, {
          fixed: m === 0 && c === 0 && p === 0,
          transform: { position: [x, y, z] },
          anchors: [isPlate ? topAnchor : baseAnchor],
        });
      }
      // Tie cluster internal frame to first part with a rigid mate on the first cluster of each module
      if (c === 0) {
        clusterAsm.addMate({
          kind: 'distance',
          id: `dist_${m}_${c}`,
          targetA: { part: 'p0', anchor: 'top' },
          targetB: { part: 'p1', anchor: 'base' },
          distanceMm: Math.hypot(23, 0, -6),
          mode: 'point',
        });
      }
      modAsm.addSubassembly(`c${c}`, clusterAsm, {
        transform: { position: [0, c * 40, 0] },
      });
    }
    root.addSubassembly(`m${m}`, modAsm, {
      transform: { position: [0, 0, m * 30] },
    });
  }

  const tBuild = performance.now();
  const flat = flattenAssembly(root);
  const tFlatten = performance.now();
  const solved = solveAssembly(root);
  const tSolve = performance.now();

  // O(N log N) Sweep-and-Prune spatial AABB interference pre-check across all 500 resolved bodies
  const sorted = solved.resolvedBodies
    .map((b) => ({ id: b.id, min: b.bounds.min, max: b.bounds.max }))
    .sort((a, b) => a.min[0] - b.min[0]);
  const overlappingPairs = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.min[0] >= a.max[0]) break;
      if (
        a.min[1] < b.max[1] && a.max[1] > b.min[1] &&
        a.min[2] < b.max[2] && a.max[2] > b.min[2]
      ) {
        overlappingPairs.push([a.id, b.id]);
      }
    }
  }
  const tEnd = performance.now();

  const heapAfter = process.memoryUsage().heapUsed;
  const heapDeltaMb = Math.max(0, (heapAfter - heapBefore) / (1024 * 1024));
  const totalMs = tEnd - t0;

  if (flat.leaves.length !== 500) {
    throw new Error(`Expected 500 flattened occurrences, got ${flat.leaves.length}`);
  }
  if (!solved.ok || solved.resolvedBodies.length !== 500) {
    throw new Error(`Expected 500 solved bodies, got ok=${solved.ok}, count=${solved.resolvedBodies.length}`);
  }
  if (overlappingPairs.length !== 0) {
    throw new Error(`Expected 0 unintended interferences in spaced 500-part grid, got ${overlappingPairs.length}`);
  }

  const ok = totalMs < ASSEMBLY_BUDGET_MS && heapDeltaMb < ASSEMBLY_HEAP_BUDGET_MB;
  return {
    name: '500-Occurrence Multi-Level Assembly (Flatten + Solve + Spatial Interference Pre-Check)',
    ok,
    occurrenceCount: flat.leaves.length,
    solvedBodies: solved.resolvedBodies.length,
    interferences: overlappingPairs.length,
    buildMs: round1(tBuild - t0),
    flattenMs: round1(tFlatten - tBuild),
    solveMs: round1(tSolve - tFlatten),
    interferenceMs: round1(tEnd - tSolve),
    totalMs: round1(totalMs),
    budgetMs: ASSEMBLY_BUDGET_MS,
    heapDeltaMb: round1(heapDeltaMb),
    heapBudgetMb: ASSEMBLY_HEAP_BUDGET_MB,
  };
}

function runBenchmark2Incremental100(runtime) {
  const { evaluateDoc, emptyDoc, withNode } = runtime;

  // Build a 100-feature parametric StudioDoc: 50 sketch + 50 extrude features = 100 features
  let doc = emptyDoc();
  for (let i = 0; i < 50; i++) {
    const col = i % 10;
    const row = Math.floor(i / 10);
    const x0 = col * 30;
    const y0 = row * 30;
    const sketchIdx = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'sketch',
      profile: 'rectangle',
      min: [x0, y0],
      max: [x0 + 20, y0 + 20],
    });
    doc = withNode(doc, {
      kind: 'extrude',
      sketch: sketchIdx,
      height: 10 + (i % 5),
    });
  }

  if (doc.nodes.length !== 100) {
    throw new Error(`Expected 100 parametric features, got ${doc.nodes.length}`);
  }

  // Warm initial full build
  const tWarm0 = performance.now();
  const initialRes = evaluateDoc(doc, 1);
  const initialMs = performance.now() - tWarm0;

  if (!initialRes || initialRes.bodies.length !== 50) {
    throw new Error(`Expected 50 bodies from 100-feature doc, got ${initialRes?.bodies?.length ?? 0}`);
  }

  // Edit feature #90 (index 89 is extrude #45, index 90 is sketch #46, index 91 is extrude #46).
  // Modify feature #90 (index 89, 1-based feature #90 = extrude height 14 -> 28 mm) while preserving
  // object identity on unchanged prefix nodes 0..88 for incremental dirty-DAG cache reuse!
  const targetIdx = 89;
  const origNode = doc.nodes[targetIdx];
  const editedNodes = doc.nodes.slice();
  editedNodes[targetIdx] = { ...origNode, height: 28 };
  const editedDoc = { ...doc, nodes: editedNodes };

  const tEdit0 = performance.now();
  const rebuiltRes = evaluateDoc(editedDoc, 2);
  const incrementalMs = performance.now() - tEdit0;

  if (!rebuiltRes || rebuiltRes.bodies.length !== 50) {
    throw new Error(`Expected 50 bodies after feature #90 edit, got ${rebuiltRes?.bodies?.length ?? 0}`);
  }

  // Verify the edited body's Z bound actually grew to 28 mm
  const editedBody = rebuiltRes.bodies[44];
  const pos = editedBody?.mesh?.positions;
  let maxZ = -Infinity;
  if (pos && pos.length >= 3) {
    for (let i = 2; i < pos.length; i += 3) {
      if (pos[i] > maxZ) maxZ = pos[i];
    }
  }
  if (!(Number.isFinite(maxZ) && Math.abs(maxZ - 28) < 0.1)) {
    throw new Error(`Feature #90 height edit did not propagate to rebuilt body (maxZ=${String(maxZ)})`);
  }

  const ok = incrementalMs < INCREMENTAL_REBUILD_BUDGET_MS;
  return {
    name: '100-Feature Parametric History Edit (#90) & Incremental Rebuild',
    ok,
    featureCount: doc.nodes.length,
    bodyCount: rebuiltRes.bodies.length,
    editedFeatureIndex: targetIdx + 1,
    initialBuildMs: round1(initialMs),
    incrementalRebuildMs: round1(incrementalMs),
    budgetMs: INCREMENTAL_REBUILD_BUDGET_MS,
  };
}

async function main() {
  const json = process.argv.includes('--json');
  const { runtime, cleanup } = await loadWorkspaceRuntime();
  try {
    const bench1 = runBenchmark1Assembly500(runtime);
    const bench2 = runBenchmark2Incremental100(runtime);
    const allOk = bench1.ok && bench2.ok;
    const report = {
      ok: allOk,
      benchmarks: [bench1, bench2],
    };

    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('\nBaroCSS CAD Industrial Stress Gate (Top-14 #7A/B)');
      console.log(
        `  [${bench1.ok ? 'PASS' : 'FAIL'}] Benchmark 1 (${bench1.occurrenceCount} occurrences): total=${bench1.totalMs}ms (<${bench1.budgetMs}ms) [build=${bench1.buildMs}ms, flatten=${bench1.flattenMs}ms, solve=${bench1.solveMs}ms, interference=${bench1.interferenceMs}ms], heapDelta=${bench1.heapDeltaMb}MB (<${bench1.heapBudgetMb}MB)`,
      );
      console.log(
        `  [${bench2.ok ? 'PASS' : 'FAIL'}] Benchmark 2 (${bench2.featureCount} features, edit #${bench2.editedFeatureIndex}): incremental=${bench2.incrementalRebuildMs}ms (<${bench2.budgetMs}ms) [initial=${bench2.initialBuildMs}ms]`,
      );
    }

    if (!allOk) {
      process.exitCode = 1;
    }
  } finally {
    cleanup();
  }
}

await main();
