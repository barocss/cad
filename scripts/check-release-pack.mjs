#!/usr/bin/env node
/**
 * Production release readiness & tarball pack auditor for all BaroCSS public MIT SDK packages (#2918).
 *
 * Usage:
 *   node scripts/check-release-pack.mjs         # fast manifest + dependency + browser-safety + hygiene check
 *   node scripts/check-release-pack.mjs --pack  # also packs each SDK via `pnpm pack` and verifies dist/ exports
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** All 24 publishable MIT SDK & plugin packages in topological publish order. */
export const PUBLIC_SDKS = Object.freeze([
  'packages/barocss-cad',
  'packages/barocss-cad-solver',
  'packages/barocss-plugin-plm-streaming',
  'packages/barocss-plugin-ai-diff',
  'packages/barocss-plugin-mold-plastics',
  'packages/barocss-plugin-convergent-mesh',
  'packages/barocss-plugin-lattice-3mf',
  'packages/barocss-plugin-vcarve-text',
  'packages/barocss-cad-frames',
  'packages/barocss-cad-sheet',
  'packages/barocss-cad-parts',
  'packages/barocss-cad-cae',
  'packages/barocss-cad-interop',
  'packages/barocss-cad-projection',
  'packages/barocss-physics',
  'packages/barocss-gpu',
  'packages/barocss-viewer',
  'packages/barocss-cad-react',
  'packages/barocss-cad-model',
  'packages/barocss-cad-drawing',
  'packages/barocss-cad-agent',
  'packages/barocss-barocad',
  'packages/barocss-plugin-runtime',
  'packages/barocss-cad-cli',
]);

/** Browser-facing UI/viewer/projection SDKs (subset of PUBLIC_SDKS). */
export const PUBLIC_BROWSER_SDKS = Object.freeze([
  'packages/barocss-cad-projection',
  'packages/barocss-cad-react',
  'packages/barocss-gpu',
  'packages/barocss-viewer',
]);

/** Node.js-only publishable CLI/MCP packages permitted to import `node:*` builtins. */
export const NODE_ONLY_SDKS = Object.freeze([
  'packages/barocss-cad-cli',
]);

const NODE_ONLY_SDK_SET = new Set(NODE_ONLY_SDKS);
const NODE_BUILTIN_IMPORT_RE = /(?:from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"]node:)/;
const PRIVATE_STUDIO_IMPORT_RE = /(?:from\s+['"]@barocss\/(?:cad-worker|studio-ui)|import\s*\(\s*['"]@barocss\/(?:cad-worker|studio-ui))/;
const UPPER_LAYER_IMPORT_RE = /(?:from\s+['"]@barocss\/(?:cad-model|cad-drawing|cad-agent|barocad|plugin-runtime|cad-cli)|import\s*\(\s*['"]@barocss\/(?:cad-model|cad-drawing|cad-agent|barocad|plugin-runtime|cad-cli))/;
const MODEL_UPPER_IMPORT_RE = /(?:from\s+['"]@barocss\/(?:cad-drawing|cad-agent|barocad|plugin-runtime|cad-cli)|import\s*\(\s*['"]@barocss\/(?:cad-drawing|cad-agent|barocad|plugin-runtime|cad-cli))/;
const DRAWING_UPPER_IMPORT_RE = /(?:from\s+['"]@barocss\/(?:cad-agent|barocad|plugin-runtime|cad-cli)|import\s*\(\s*['"]@barocss\/(?:cad-agent|barocad|plugin-runtime|cad-cli))/;
const CLI_IMPORT_RE = /(?:from\s+['"]@barocss\/cad-cli|import\s*\(\s*['"]@barocss\/cad-cli)/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const DEPENDENCY_FIELDS = Object.freeze(['dependencies', 'peerDependencies']);
const PACKED_DEPENDENCY_FIELDS = Object.freeze(['dependencies', 'peerDependencies', 'optionalDependencies']);

function walkRuntimeSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkRuntimeSourceFiles(full, out);
    else if (/\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function readAllWorkspacePackages(rootDir) {
  const byName = new Map();
  const packagesDir = resolve(rootDir, 'packages');
  if (!existsSync(packagesDir)) return byName;
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = join(packagesDir, entry.name, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (pkg.name) {
      byName.set(pkg.name, { relPath: `packages/${entry.name}`, pkg });
    }
  }
  return byName;
}

export function auditSdkManifests(rootDir = ROOT, targets = PUBLIC_SDKS) {
  const workspaceByName = readAllWorkspacePackages(rootDir);
  const publicSdkPaths = new Set(PUBLIC_SDKS);
  const results = [];
  const errors = [];

  for (const relPath of targets) {
    const pkgDir = resolve(rootDir, relPath);
    const pkgPath = join(pkgDir, 'package.json');
    if (!existsSync(pkgPath)) {
      errors.push(`${relPath}: missing package.json`);
      continue;
    }
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const pkgErrors = [];

    if (pkg.private === true) pkgErrors.push('private must not be true');
    if (typeof pkg.version !== 'string' || !SEMVER_RE.test(pkg.version)) {
      pkgErrors.push(`version must be valid SemVer, got ${JSON.stringify(pkg.version)}`);
    } else if (pkg.version === '0.0.0') {
      pkgErrors.push('version must not be 0.0.0 (promote to a real SemVer release such as 0.1.0)');
    }
    if (pkg.license !== 'MIT') pkgErrors.push(`license must be "MIT", got ${JSON.stringify(pkg.license)}`);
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

    // Verify no public SDK depends on a private or unbuildable internal workspace package.
    for (const field of DEPENDENCY_FIELDS) {
      const deps = pkg[field] ?? {};
      for (const depName of Object.keys(deps)) {
        if (!depName.startsWith('@barocss/')) continue;
        const target = workspaceByName.get(depName);
        if (!target) {
          pkgErrors.push(`${field}.${depName} does not exist in packages/`);
          continue;
        }
        if (target.pkg.private === true) {
          pkgErrors.push(`${field}.${depName} is private: true and cannot be published`);
        }
        if (!target.pkg.scripts?.['build:library']) {
          pkgErrors.push(`${field}.${depName} has no build:library script`);
        }
        if (!publicSdkPaths.has(target.relPath)) {
          pkgErrors.push(`${field}.${depName} (${target.relPath}) is not listed in PUBLIC_SDKS`);
        }
      }
    }

    const nodeImportFiles = [];
    const studioImportFiles = [];
    const upwardLayerImportFiles = [];
    const allowNodeBuiltins = NODE_ONLY_SDK_SET.has(relPath);
    const isDrawingSdk = relPath === 'packages/barocss-cad-drawing';
    const isModelConsumerSdk = isDrawingSdk || relPath === 'packages/barocss-cad-agent' || relPath === 'packages/barocss-barocad' || relPath === 'packages/barocss-plugin-runtime';
    const isLowerSdk = relPath !== 'packages/barocss-cad-model' && !isModelConsumerSdk && relPath !== 'packages/barocss-cad-cli';
    const isModelSdk = relPath === 'packages/barocss-cad-model';

    for (const file of walkRuntimeSourceFiles(join(pkgDir, 'src'))) {
      const content = readFileSync(file, 'utf8');
      if (!allowNodeBuiltins && NODE_BUILTIN_IMPORT_RE.test(content)) {
        nodeImportFiles.push(file.slice(pkgDir.length + 1));
      }
      if (PRIVATE_STUDIO_IMPORT_RE.test(content)) {
        studioImportFiles.push(file.slice(pkgDir.length + 1));
      }
      if (
        (isLowerSdk && UPPER_LAYER_IMPORT_RE.test(content))
        || (isModelSdk && MODEL_UPPER_IMPORT_RE.test(content))
        || (isDrawingSdk && DRAWING_UPPER_IMPORT_RE.test(content))
        || (isModelConsumerSdk && CLI_IMPORT_RE.test(content))
      ) {
        upwardLayerImportFiles.push(file.slice(pkgDir.length + 1));
      }
    }
    if (nodeImportFiles.length > 0) {
      pkgErrors.push(`runtime src/ imports node:* builtins: ${nodeImportFiles.join(', ')}`);
    }
    if (studioImportFiles.length > 0) {
      pkgErrors.push(`runtime src/ imports private Studio packages: ${studioImportFiles.join(', ')}`);
    }
    if (upwardLayerImportFiles.length > 0) {
      pkgErrors.push(`runtime src/ violates one-way DAG firewall (imports higher layer): ${upwardLayerImportFiles.join(', ')}`);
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

  const distinctVersions = [...new Set(results.map(r => r.version).filter(Boolean))];
  if (distinctVersions.length > 1) {
    errors.push(`lockstep version drift across public SDKs: found ${distinctVersions.join(', ')}`);
  }

  return { ok: errors.length === 0, version: distinctVersions[0] ?? null, results, errors };
}

export function auditPackedTarballs(rootDir = ROOT, targets = PUBLIC_SDKS) {
  const packDir = mkdtempSync(join(tmpdir(), 'barocss-release-pack-'));
  const results = [];
  const errors = [];
  try {
    for (const relPath of targets) {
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
      if (typeof pkgJson.version !== 'string' || !SEMVER_RE.test(pkgJson.version) || pkgJson.version === '0.0.0') {
        pkgErrors.push(`packed package.json has invalid release version: ${JSON.stringify(pkgJson.version)}`);
      }
      for (const field of PACKED_DEPENDENCY_FIELDS) {
        const deps = pkgJson[field] ?? {};
        for (const [depName, spec] of Object.entries(deps)) {
          if (typeof spec === 'string' && spec.startsWith('workspace:')) {
            pkgErrors.push(`packed ${field}.${depName} still contains unresolved "${spec}"`);
          }
        }
      }
      const srcLeaks = entries.filter(entry => entry.startsWith('package/src/'));
      if (srcLeaks.length > 0) pkgErrors.push(`leaked ${srcLeaks.length} raw src/ files`);

      const exportsField = pkgJson.exports ?? {};
      for (const [subpath, target] of Object.entries(exportsField)) {
        const values = typeof target === 'string' ? [target] : Object.values(target ?? {});
        for (const value of values) {
          if (typeof value !== 'string') continue;
          const norm = `package/${value.replace(/^\.\//, '')}`;
          if (norm.includes('*')) {
            const escaped = norm.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.+');
            const wildcardRe = new RegExp(`^${escaped}$`);
            if (!entries.some(e => wildcardRe.test(e))) {
              pkgErrors.push(`missing packed wildcard export target ${subpath} -> ${value}`);
            }
          } else if (!entrySet.has(norm)) {
            pkgErrors.push(`missing packed export target ${subpath} -> ${value}`);
          }
        }
      }

      if (pkgJson.bin) {
        const binTargets = typeof pkgJson.bin === 'string' ? [pkgJson.bin] : Object.values(pkgJson.bin);
        for (const binRel of binTargets) {
          if (typeof binRel !== 'string') continue;
          const norm = `package/${binRel.replace(/^\.\//, '')}`;
          if (!entrySet.has(norm)) pkgErrors.push(`missing packed bin target -> ${binRel}`);
        }
      }

      results.push({
        name: pkgJson.name,
        version: pkgJson.version,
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

  const distinctVersions = [...new Set(results.map(r => r.version).filter(Boolean))];
  if (distinctVersions.length > 1) {
    errors.push(`lockstep version drift across public SDKs: found ${distinctVersions.join(', ')}`);
  }

  return { ok: errors.length === 0, version: distinctVersions[0] ?? null, results, errors };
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
      console.log(`[tarball]  ${r.name}@${r.version} | ${r.sizeKb} KB | ${r.fileCount} files -> ${r.ok ? 'OK' : 'FAIL'}`);
      for (const err of r.errors) console.error(`  - ${err}`);
    }
    if (!packAudit.ok) process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
