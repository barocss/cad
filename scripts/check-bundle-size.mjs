#!/usr/bin/env node
// Fast esbuild tree-shaken consumer bundle size audit across key browser/universal MIT SDK entrypoints (#3362).
// Usage: node scripts/check-bundle-size.mjs [--json] [--breakdown] [--check]
import { build } from 'esbuild';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(import.meta.dirname, '..');
const REACT_EXTERNALS = Object.freeze(['react', 'react-dom', 'react/jsx-runtime']);
const NO_EXTERNALS = Object.freeze([]);
const DEFAULT_BREAKDOWN_LIMIT = 10;

/** Build an exact specifier -> dist file map from every workspace package's publishConfig.exports. */
function loadPublishedExportMap() {
  const map = new Map();
  const pkgsDir = join(ROOT, 'packages');
  for (const dir of readdirSync(pkgsDir)) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(pkgsDir, dir, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    const exportsMap = pkg.publishConfig?.exports ?? pkg.exports;
    if (!pkg.name || !exportsMap) continue;
    for (const [subpath, target] of Object.entries(exportsMap)) {
      const rel = typeof target === 'string' ? target : target?.import ?? target?.default;
      if (typeof rel !== 'string') continue;
      const spec = subpath === '.' ? pkg.name : `${pkg.name}/${subpath.replace(/^\.\//, '')}`;
      map.set(spec, resolve(pkgsDir, dir, rel));
    }
  }
  return map;
}

const PUBLISHED_EXPORTS = loadPublishedExportMap();

const workspaceDistPlugin = {
  name: 'barocss-published-dist',
  setup(b) {
    b.onResolve({ filter: /^@barocss\// }, args => {
      const resolved = PUBLISHED_EXPORTS.get(args.path);
      return resolved ? { path: resolved } : null;
    });
  },
};

const ENTRYPOINTS = Object.freeze([
  Object.freeze({
    id: '@barocss/cad/api#primitives',
    description: 'Tree-shakeable Box/Cylinder/Extrude + Mesh + STEP/STL (no part-model)',
    budgetGzipKb: 150,
    external: NO_EXTERNALS,
    contents: `
      import {
        createBoxBrep,
        createCylinderBrep,
        createExtrudedBrep,
        tessellateBrepToMeshData,
        exportBrepToStep,
        exportBrepToStl,
      } from '@barocss/cad/api';
      export function buildPrimitives(w, d, h) {
        const box = createBoxBrep(w, d, h);
        const cyl = createCylinderBrep(w * 0.25, h);
        return {
          mesh: tessellateBrepToMeshData(box),
          step: exportBrepToStep([box, cyl]),
          stl: exportBrepToStl(box),
          createExtrudedBrep,
        };
      }
    `,
  }),
  Object.freeze({
    id: '@barocss/cad/api#box-mesh',
    description: 'Tree-shakeable Box + GPU MeshData only',
    budgetGzipKb: 65,
    external: NO_EXTERNALS,
    contents: `
      import { createBoxBrep, tessellateBrepToMeshData } from '@barocss/cad/api';
      export const buildBoxMesh = (w, d, h) => tessellateBrepToMeshData(createBoxBrep(w, d, h));
    `,
  }),
  Object.freeze({
    id: '@barocss/cad/brep',
    description: 'Direct B-rep extrusion + watertight NURBS tessellation',
    budgetGzipKb: 65,
    external: NO_EXTERNALS,
    contents: `
      import { extrudeProfileWithHoles, tessellateBrep } from '@barocss/cad/brep';
      export { extrudeProfileWithHoles, tessellateBrep };
    `,
  }),
  Object.freeze({
    id: '@barocss/cad-projection/pdf',
    description: 'Pure-TS PDF 1.4 drawing sheet & engineering report renderer',
    budgetGzipKb: 35,
    external: NO_EXTERNALS,
    contents: `
      import { renderPdf, renderEngineeringReportPdf } from '@barocss/cad-projection/pdf';
      export { renderPdf, renderEngineeringReportPdf };
    `,
  }),
  Object.freeze({
    id: '@barocss/cad-cae/solver-bridge',
    description: 'Pure-TS CalculiX / OpenFOAM / Elmer solver bridge SPI',
    budgetGzipKb: 65,
    external: NO_EXTERNALS,
    contents: `
      import {
        exportCalculixDeck,
        exportOpenFoamCase,
        exportElmerSif,
        parseCalculixFrd,
        parseLegacyVtkAscii,
      } from '@barocss/cad-cae/solver-bridge';
      export { exportCalculixDeck, exportOpenFoamCase, exportElmerSif, parseCalculixFrd, parseLegacyVtkAscii };
    `,
  }),
  Object.freeze({
    id: '@barocss/viewer',
    description: '3D WebGPU viewport engine consumer',
    budgetGzipKb: 350,
    external: NO_EXTERNALS,
    contents: `
      import { createViewer } from '@barocss/viewer';
      export { createViewer };
    `,
  }),
  Object.freeze({
    id: '@barocss/cad-react/sdk#controls',
    description: 'Pure React controls (useCadSelection + useCadParameters + CadParameterPanel)',
    budgetGzipKb: 15,
    external: REACT_EXTERNALS,
    contents: `
      import { useCadSelection, useCadParameters, CadParameterPanel } from '@barocss/cad-react/sdk';
      export { useCadSelection, useCadParameters, CadParameterPanel };
    `,
  }),
  Object.freeze({
    id: '@barocss/cad-react/sdk#worker-app',
    description: 'Worker-backed 3D React app (useCadWorkerDocument + CadViewport + Controls, <= 500 KB KPI)',
    budgetGzipKb: 480,
    external: REACT_EXTERNALS,
    contents: `
      import {
        useCadWorkerDocument,
        CadViewport,
        CadParameterPanel,
        useCadSelection,
      } from '@barocss/cad-react/sdk';
      export { useCadWorkerDocument, CadViewport, CadParameterPanel, useCadSelection };
    `,
  }),
  Object.freeze({
    id: '@barocss/cad-react/sdk#export',
    description: 'Multi-format React export hook (STEP + STL + SVG + PDF + DXF, no part-model)',
    budgetGzipKb: 260,
    external: REACT_EXTERNALS,
    contents: `
      import { useCadExport } from '@barocss/cad-react/sdk';
      export { useCadExport };
    `,
  }),
  Object.freeze({
    id: '@barocss/cad/api#part',
    description: 'Full universal parametric part() evaluator (all 60+ feature kinds)',
    budgetGzipKb: 1250,
    external: NO_EXTERNALS,
    contents: `
      import { part } from '@barocss/cad/api';
      export function buildBoxStep(w, d, h) {
        const p = part().box(w, d, h);
        return { mass: p.mass(2.7), step: p.step() };
      }
    `,
  }),
]);

function fmtKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function measureEntry(entry, topLimit) {
  const result = await build({
    stdin: {
      contents: entry.contents,
      resolveDir: ROOT,
      loader: 'js',
    },
    bundle: true,
    minify: true,
    treeShaking: true,
    metafile: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    external: [...entry.external],
    logLevel: 'silent',
    plugins: [workspaceDistPlugin],
  });

  const code = result.outputFiles[0].contents;
  const gz = gzipSync(code, { level: 9 });
  const gzipKb = Number((gz.byteLength / 1024).toFixed(1));
  const outMeta = Object.values(result.metafile.outputs)[0];
  const retained = Object.entries(outMeta?.inputs ?? {})
    .filter(([, info]) => info.bytesInOutput > 0)
    .sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput);

  const topModules = retained.slice(0, topLimit).map(([file, info]) => ({
    file,
    bytesInOutput: info.bytesInOutput,
    kb: Number((info.bytesInOutput / 1024).toFixed(1)),
  }));

  return {
    id: entry.id,
    description: entry.description,
    minifiedBytes: code.byteLength,
    gzipBytes: gz.byteLength,
    minifiedKb: Number((code.byteLength / 1024).toFixed(1)),
    gzipKb,
    budgetGzipKb: entry.budgetGzipKb,
    passed: gzipKb <= entry.budgetGzipKb,
    retainedModules: retained.length,
    topModules,
  };
}

async function main() {
  const asJson = process.argv.includes('--json');
  const showBreakdown = process.argv.includes('--breakdown');
  const enforceBudget = process.argv.includes('--check');
  const rows = [];
  for (const entry of ENTRYPOINTS) {
    rows.push(await measureEntry(entry, DEFAULT_BREAKDOWN_LIMIT));
  }

  const failures = rows.filter(r => !r.passed);

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ passed: failures.length === 0, rows }, null, 2)}\n`);
    if (enforceBudget && failures.length > 0) process.exit(1);
    return;
  }

  const col1 = Math.max(10, ...rows.map(r => r.id.length));
  const col2 = 11;
  const col3 = 11;
  const col4 = 11;
  const col5 = 6;
  const pad = (s, n) => s.padEnd(n);
  const rpad = (s, n) => s.padStart(n);
  console.log(
    `${pad('Entrypoint', col1)}  ${rpad('Minified', col2)}  ${rpad('Gzip (L9)', col3)}  ${rpad('Budget', col4)}  ${rpad('Mods', col5)}  Status  Notes`,
  );
  console.log(
    `${'-'.repeat(col1)}  ${'-'.repeat(col2)}  ${'-'.repeat(col3)}  ${'-'.repeat(col4)}  ${'-'.repeat(col5)}  ------  ${'-'.repeat(44)}`,
  );
  for (const r of rows) {
    const status = r.passed ? 'PASS  ' : 'FAIL  ';
    console.log(
      `${pad(r.id, col1)}  ${rpad(fmtKb(r.minifiedBytes), col2)}  ${rpad(fmtKb(r.gzipBytes), col3)}  ${rpad(`${r.budgetGzipKb.toFixed(1)} KB`, col4)}  ${rpad(String(r.retainedModules), col5)}  ${status}  ${r.description}`,
    );
  }

  if (showBreakdown) {
    console.log('\nTop Retained Modules (minified bytes in output):');
    for (const r of rows) {
      console.log(`\n  ${r.id} (${r.gzipKb.toFixed(1)} KB gzip / ${r.retainedModules} retained modules):`);
      for (const m of r.topModules) {
        console.log(`    ${m.kb.toFixed(1).padStart(7)} KB  ${m.file}`);
      }
    }
  }

  if (enforceBudget && failures.length > 0) {
    console.error('\nBundle size budget exceeded:');
    for (const f of failures) {
      console.error(`  - ${f.id}: ${f.gzipKb.toFixed(1)} KB gzip > ${f.budgetGzipKb.toFixed(1)} KB budget`);
    }
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err?.stack ?? String(err));
  process.exit(1);
});
