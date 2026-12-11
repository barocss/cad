#!/usr/bin/env node
// Fast esbuild tree-shaken consumer bundle size audit across key browser/universal MIT SDK entrypoints.
// Usage: node scripts/check-bundle-size.mjs [--json]
import { build } from 'esbuild';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(import.meta.dirname, '..');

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
    id: '@barocss/cad/api',
    description: 'Minimal parametric Part + STEP export consumer',
    external: Object.freeze([]),
    contents: `
      import { part } from '@barocss/cad/api';
      export function buildBoxStep(w, d, h) {
        const p = part().box(w, d, h);
        return { mass: p.mass(2.7), step: p.step() };
      }
    `,
  }),
  Object.freeze({
    id: '@barocss/cad-projection/pdf',
    description: 'Pure-TS PDF 1.4 drawing sheet & engineering report renderer',
    external: Object.freeze([]),
    contents: `
      import { renderPdf, renderEngineeringReportPdf } from './packages/barocss-cad-projection/dist/pdf.js';
      export { renderPdf, renderEngineeringReportPdf };
    `,
  }),
  Object.freeze({
    id: '@barocss/viewer',
    description: '3D viewport engine consumer',
    external: Object.freeze([]),
    contents: `
      import * as viewer from './packages/barocss-viewer/dist/index.js';
      export const create = viewer.createViewer ?? viewer.createCadViewer ?? Object.keys(viewer);
    `,
  }),
  Object.freeze({
    id: '@barocss/cad-react/sdk',
    description: 'React headless CAD hooks (react peer externalized)',
    external: Object.freeze(['react', 'react-dom', 'react/jsx-runtime']),
    contents: `
      import * as sdk from './packages/barocss-cad-react/dist/sdk.js';
      export { sdk };
    `,
  }),
  Object.freeze({
    id: '@barocss/cad-cae/solver-bridge',
    description: 'Pure-TS CalculiX / OpenFOAM / Elmer solver bridge SPI',
    external: Object.freeze([]),
    contents: `
      import { exportCalculixDeck, exportOpenFoamCase, exportElmerSif, parseCalculixFrd, parseLegacyVtkAscii } from './packages/barocss-cad-cae/dist/analysis/solver-bridge.js';
      export { exportCalculixDeck, exportOpenFoamCase, exportElmerSif, parseCalculixFrd, parseLegacyVtkAscii };
    `,
  }),
]);

function fmtKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function measureEntry(entry) {
  const result = await build({
    stdin: {
      contents: entry.contents,
      resolveDir: ROOT,
      loader: 'js',
    },
    bundle: true,
    minify: true,
    treeShaking: true,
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
  return {
    id: entry.id,
    description: entry.description,
    minifiedBytes: code.byteLength,
    gzipBytes: gz.byteLength,
    minifiedKb: Number((code.byteLength / 1024).toFixed(1)),
    gzipKb: Number((gz.byteLength / 1024).toFixed(1)),
  };
}

async function main() {
  const asJson = process.argv.includes('--json');
  const rows = [];
  for (const entry of ENTRYPOINTS) {
    rows.push(await measureEntry(entry));
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ rows }, null, 2)}\n`);
    return;
  }

  const col1 = Math.max(10, ...rows.map(r => r.id.length));
  const col2 = 12;
  const col3 = 12;
  const pad = (s, n) => s.padEnd(n);
  const rpad = (s, n) => s.padStart(n);
  console.log(`${pad('Entrypoint', col1)}  ${rpad('Minified', col2)}  ${rpad('Gzip (L9)', col3)}  Notes`);
  console.log(`${'-'.repeat(col1)}  ${'-'.repeat(col2)}  ${'-'.repeat(col3)}  ${'-'.repeat(48)}`);
  for (const r of rows) {
    console.log(`${pad(r.id, col1)}  ${rpad(fmtKb(r.minifiedBytes), col2)}  ${rpad(fmtKb(r.gzipBytes), col3)}  ${r.description}`);
  }
}

main().catch(err => {
  console.error(err?.stack ?? String(err));
  process.exit(1);
});
