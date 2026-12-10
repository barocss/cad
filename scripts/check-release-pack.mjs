#!/usr/bin/env node
/**
 * Production release readiness & tarball pack auditor for BaroCSS public SDK packages (#2918).
 *
 * Usage:
 *   node scripts/check-release-pack.mjs         # fast manifest + browser-safety + hygiene check
 *   node scripts/check-release-pack.mjs --pack  # also packs each SDK via `pnpm pack` and verifies dist/ exports
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const PUBLIC_BROWSER_SDKS = [
  'packages/barocss-cad-projection',
  'packages/barocss-cad-react',
  'packages/barocss-gpu',
  'packages/barocss-viewer',
];

const NODE_BUILTIN_IMPORT_RE = /(?:from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"]node:)/;

function walkSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, out);
    else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function auditSdkManifests(rootDir = ROOT) {
  const results = [];
  const errors = [];

  for (const relPath of PUBLIC_BROWSER_SDKS) {
    const pkgDir = resolve(rootDir, relPath);
    const pkgPath = join(pkgDir, 'package.json');
    if (!existsSync(pkgPath)) {
      errors.push(`${relPath}: missing package.json`);
      continue;
    }
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const pkgErrors = [];

    if (pkg.private === true) pkgErrors.push('private must not be true');
    if (pkg.publishConfig?.access !== 'public') pkgErrors.push('publishConfig.access must be "public"');
    if (!pkg.scripts?.lint) pkgErrors.push('missing "lint" script');
    if (!pkg.scripts?.['build:library']) pkgErrors.push('missing "build:library" script');

    const files = Array.isArray(pkg.files) ? pkg.files : [];
    if (!files.includes('dist')) pkgErrors.push('files must include "dist"');
    if (files.includes('src')) pkgErrors.push('files must not ship raw "src" alongside "dist"');
    if (!files.includes('README.md') || !existsSync(join(pkgDir, 'README.md'))) {
      pkgErrors.push('README.md must exist and be listed in files');
    }
    if (!files.includes('LICENSE') || !existsSync(join(pkgDir, 'LICENSE'))) {
      pkgErrors.push('LICENSE must exist and be listed in files');
    }

    const nodeImportFiles = [];
    for (const file of walkSourceFiles(join(pkgDir, 'src'))) {
      const content = readFileSync(file, 'utf8');
      if (NODE_BUILTIN_IMPORT_RE.test(content)) {
        nodeImportFiles.push(file.slice(pkgDir.length + 1));
      }
    }
    if (nodeImportFiles.length > 0) {
      pkgErrors.push(`browser src/ imports node:* builtins: ${nodeImportFiles.join(', ')}`);
    }

    results.push({
      relPath,
      name: pkg.name,
      version: pkg.version,
      ok: pkgErrors.length === 0,
      errors: pkgErrors,
    });
    for (const err of pkgErrors) errors.push(`${pkg.name || relPath}: ${err}`);
  }

  return { ok: errors.length === 0, results, errors };
}

export function auditPackedTarballs(rootDir = ROOT) {
  const packDir = mkdtempSync(join(tmpdir(), 'barocss-release-pack-'));
  const results = [];
  const errors = [];
  try {
    for (const relPath of PUBLIC_BROWSER_SDKS) {
      const pkgDir = resolve(rootDir, relPath);
      const packOut = execFileSync('pnpm', ['pack', '--pack-destination', packDir], {
        cwd: pkgDir,
        encoding: 'utf8',
      }).trim();
      const tgzPath = packOut.split('\n').at(-1).trim();
      const sizeBytes = statSync(tgzPath).size;
      const entries = execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .filter(Boolean);
      const entrySet = new Set(entries);
      const pkgJson = JSON.parse(
        execFileSync('tar', ['-xOf', tgzPath, 'package/package.json'], { encoding: 'utf8' }),
      );

      const pkgErrors = [];
      if (pkgJson.private === true) pkgErrors.push('packed package.json has private: true');
      const srcLeaks = entries.filter(entry => entry.startsWith('package/src/'));
      if (srcLeaks.length > 0) pkgErrors.push(`leaked ${srcLeaks.length} raw src/ files`);

      const exportsField = pkgJson.exports ?? {};
      for (const [subpath, target] of Object.entries(exportsField)) {
        const values = typeof target === 'string' ? [target] : Object.values(target ?? {});
        for (const value of values) {
          if (typeof value !== 'string') continue;
          const norm = `package/${value.replace(/^\.\//, '')}`;
          if (!entrySet.has(norm)) pkgErrors.push(`missing packed export target ${subpath} -> ${value}`);
        }
      }

      results.push({
        name: pkgJson.name,
        sizeKb: Number((sizeBytes / 1024).toFixed(1)),
        fileCount: entries.length,
        ok: pkgErrors.length === 0,
        errors: pkgErrors,
      });
      for (const err of pkgErrors) errors.push(`${pkgJson.name}: ${err}`);
    }
  } finally {
    rmSync(packDir, { recursive: true, force: true });
  }

  return { ok: errors.length === 0, results, errors };
}

function main() {
  const args = process.argv.slice(2);
  const runPack = args.includes('--pack');

  const manifestAudit = auditSdkManifests(ROOT);
  for (const r of manifestAudit.results) {
    console.log(`[manifest] ${r.name}@${r.version} -> ${r.ok ? 'OK' : 'FAIL'}`);
    for (const err of r.errors) console.error(`  - ${err}`);
  }
  if (!manifestAudit.ok) process.exit(1);

  if (runPack) {
    const packAudit = auditPackedTarballs(ROOT);
    for (const r of packAudit.results) {
      console.log(`[tarball]  ${r.name} | ${r.sizeKb} KB | ${r.fileCount} files -> ${r.ok ? 'OK' : 'FAIL'}`);
      for (const err of r.errors) console.error(`  - ${err}`);
    }
    if (!packAudit.ok) process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
