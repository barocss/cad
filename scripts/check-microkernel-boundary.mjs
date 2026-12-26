#!/usr/bin/env node
/**
 * Permanent Layer 0 Micro-Kernel Boundary Enforcement Gate (#3585, #3599 HARD ZERO).
 *
 * Enforces that the Layer 0 pure geometry/topology core:
 *   `packages/barocss-cad/src/{core,brep,nurbs,intersect,blend,mesh}`
 * NEVER introduces upward dependencies into:
 *   - `packages/barocss-cad/src/part/` (hard-forbidden: 0 allowed)
 *   - `packages/barocss-cad/src/io/` (hard-forbidden: 0 allowed)
 *   - `packages/barocss-cad/src/features/` from ANY Layer 0 directory (hard-forbidden: 0 allowed, no baseline exemptions)
 *   - Domain/higher-layer packages `@barocss/cad-{parts,sheet,frames,cae,model,interop,projection,react}` or `@barocss/viewer` (hard-forbidden: 0 allowed)
 *
 * Usage:
 *   node scripts/check-microkernel-boundary.mjs --check   # fail on any Layer 0 upward import (hard 0)
 *   node scripts/check-microkernel-boundary.mjs --write   # verify hard 0 and write empty baseline file
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FILE = join(ROOT, 'scripts/microkernel-boundary-baseline.json');
const require = createRequire(join(ROOT, 'package.json'));
const ts = require('typescript');

export const LAYER0_DIRS = Object.freeze([
  'core',
  'brep',
  'nurbs',
  'intersect',
  'blend',
  'mesh',
]);

export const STRICT_ZERO_LAYER0_DIRS = new Set(LAYER0_DIRS);

export const HARD_FORBIDDEN_INTERNAL_DIRS = new Set(['part', 'io']);

export const FORBIDDEN_DOMAIN_PACKAGES = Object.freeze([
  '@barocss/cad-solver',
  '@barocss/cad-drawing',
  '@barocss/cad-agent',
  '@barocss/cad-parts',
  '@barocss/cad-sheet',
  '@barocss/cad-frames',
  '@barocss/cad-cae',
  '@barocss/cad-model',
  '@barocss/cad-interop',
  '@barocss/cad-projection',
  '@barocss/cad-react',
  '@barocss/viewer',
  '@barocss/barocad',
  '@barocss/plugin-runtime',
]);

/**
 * Package prefixes that `@barocss/cad` (all layers, not only Layer 0) must NEVER import,
 * enforcing strict one-way `plugin -> @barocss/cad` micro-kernel dependency direction.
 */
export const FORBIDDEN_DOMAIN_PACKAGE_PREFIXES = Object.freeze([
  '@barocss/plugin-',
]);

/**
 * Extracted Stage 2B plugin domain modules that must NEVER be re-introduced under
 * `packages/barocss-cad/src/` (canonical implementations live exclusively in `@barocss/plugin-*`).
 */
export const FORBIDDEN_EXTRACTED_PLUGIN_FILES = Object.freeze([
  'analysis/ai-copilot-brep.ts',
  'analysis/differentiable-brep.ts',
  'analysis/profile-similarity.ts',
  'document/assembly-streaming-hlod.ts',
  'document/plm-revision-graph.ts',
  'features/convergent-mesh-brep.ts',
  'features/equation-surface-vcarve.ts',
  'features/explode-text.ts',
  'features/mold-tooling-split.ts',
  'features/plastic-enclosure-suite.ts',
  'io/point-cloud.ts',
  'mesh/tpms-lattice-3mf.ts',
]);

const FORBIDDEN_EXTRACTED_PLUGIN_FILE_SET = new Set(FORBIDDEN_EXTRACTED_PLUGIN_FILES);

function toPosix(p) {
  return p.split(sep).join('/');
}

function walkSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir).sort();
  for (const name of entries) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(?:ts|mts|js|mjs)$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

function collectSpecifiers(sourcePath) {
  const source = readFileSync(sourcePath, 'utf8');
  const sf = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const found = [];

  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push({
        specifier: node.moduleSpecifier.text,
        typeOnly: Boolean(
          (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)
          || (ts.isExportDeclaration(node) && node.isTypeOnly),
        ),
      });
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1
      && ts.isStringLiteral(node.arguments[0])
    ) {
      found.push({ specifier: node.arguments[0].text, typeOnly: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function matchesForbiddenPluginPrefix(specifier) {
  for (const prefix of FORBIDDEN_DOMAIN_PACKAGE_PREFIXES) {
    if (specifier.startsWith(prefix)) return specifier.split('/').slice(0, 2).join('/');
  }
  return null;
}

function matchesForbiddenPackage(specifier) {
  for (const pkg of FORBIDDEN_DOMAIN_PACKAGES) {
    if (specifier === pkg || specifier.startsWith(`${pkg}/`)) return pkg;
  }
  return matchesForbiddenPluginPrefix(specifier);
}

/**
 * Scans `packages/barocss-cad/src/{core,brep,nurbs,intersect,blend,mesh}` under `rootDir`
 * for Layer 0 upward imports AND scans all of `packages/barocss-cad/src/` for any reverse
 * dependency on `@barocss/plugin-*` packages.
 */
export function scanMicrokernelBoundary(rootDir = ROOT) {
  const cadSrc = resolve(rootDir, 'packages/barocss-cad/src');
  const hardViolations = [];
  const legacyFeatureEdges = [];
  const layer0DirSet = new Set(LAYER0_DIRS);

  for (const layerDir of LAYER0_DIRS) {
    const absDir = join(cadSrc, layerDir);
    const files = walkSourceFiles(absDir);
    for (const file of files) {
      const relFile = toPosix(relative(cadSrc, file));
      const specs = collectSpecifiers(file);
      for (const { specifier } of specs) {
        const badPkg = matchesForbiddenPackage(specifier);
        if (badPkg) {
          hardViolations.push({
            file: relFile,
            specifier,
            reason: `Layer 0 (${layerDir}/) must never import domain/plugin package "${badPkg}"`,
          });
          continue;
        }
        if (!specifier.startsWith('.')) continue;

        const targetAbs = resolve(dirname(file), specifier);
        const relTarget = toPosix(relative(cadSrc, targetAbs));
        if (relTarget.startsWith('..')) continue;
        const targetTopDir = relTarget.split('/')[0];

        if (HARD_FORBIDDEN_INTERNAL_DIRS.has(targetTopDir)) {
          hardViolations.push({
            file: relFile,
            specifier,
            reason: `Layer 0 (${layerDir}/) must never import from ${targetTopDir}/ (${relTarget})`,
          });
        } else if (targetTopDir === 'features') {
          const edgeKey = `${relFile} -> ${relTarget}`;
          if (STRICT_ZERO_LAYER0_DIRS.has(layerDir)) {
            hardViolations.push({
              file: relFile,
              specifier,
              reason: `Pure Layer 0 (${layerDir}/) must have zero imports from features/ (${relTarget})`,
            });
          } else {
            legacyFeatureEdges.push(edgeKey);
          }
        }
      }
    }
  }

  // Enforce strict one-way `plugin -> @barocss/cad` across ALL non-Layer-0 files in `@barocss/cad/src/`
  // AND forbid re-introducing any Stage 2B extracted plugin domain module under `packages/barocss-cad/src/`.
  for (const file of walkSourceFiles(cadSrc)) {
    const relFile = toPosix(relative(cadSrc, file));
    if (FORBIDDEN_EXTRACTED_PLUGIN_FILE_SET.has(relFile)) {
      hardViolations.push({
        file: relFile,
        specifier: relFile,
        reason: `Extracted plugin module "${relFile}" must not exist under packages/barocss-cad/src/ (canonical source lives in @barocss/plugin-*)`,
      });
    }
    const topDir = relFile.includes('/') ? relFile.split('/')[0] : '';
    if (layer0DirSet.has(topDir)) continue;
    for (const { specifier } of collectSpecifiers(file)) {
      const badPlugin = matchesForbiddenPluginPrefix(specifier);
      if (badPlugin) {
        hardViolations.push({
          file: relFile,
          specifier,
          reason: `@barocss/cad must never import plugin package "${badPlugin}" (one-way plugin -> core boundary)`,
        });
      }
    }
  }

  return {
    hardViolations,
    legacyFeatureEdges: Array.from(new Set(legacyFeatureEdges)).sort(),
  };
}

export function checkMicrokernelBoundary(rootDir = ROOT, baselinePath = join(rootDir, 'scripts/microkernel-boundary-baseline.json')) {
  const scan = scanMicrokernelBoundary(rootDir);
  const baseline = existsSync(baselinePath)
    ? JSON.parse(readFileSync(baselinePath, 'utf8'))
    : { version: 1, legacyFeatureEdges: [] };
  const allowed = new Set(baseline.legacyFeatureEdges ?? []);
  const newFeatureEdges = scan.legacyFeatureEdges.filter(e => !allowed.has(e));
  const retiredFeatureEdges = (baseline.legacyFeatureEdges ?? []).filter(e => !scan.legacyFeatureEdges.includes(e));

  return {
    ok: scan.hardViolations.length === 0 && newFeatureEdges.length === 0,
    hardViolations: scan.hardViolations,
    newFeatureEdges,
    retiredFeatureEdges,
    legacyFeatureEdges: scan.legacyFeatureEdges,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const mode = process.argv.includes('--write') ? 'write' : 'check';
  if (mode === 'write') {
    const scan = scanMicrokernelBoundary(ROOT);
    if (scan.hardViolations.length > 0) {
      console.error('Refusing to write baseline: hard Layer 0 micro-kernel violations exist:');
      for (const v of scan.hardViolations) console.error(`  - ${v.file}: ${v.reason}`);
      process.exit(1);
    }
    const payload = {
      version: 1,
      note: 'Hard-zero Layer 0 micro-kernel boundary (#3599): all legacy Layer 0 -> features/ edges have been eliminated. All Layer 0 directories enforce permanent hard-zero upward imports.',
      legacyFeatureEdges: [],
    };
    writeFileSync(BASELINE_FILE, JSON.stringify(payload, null, 2) + '\n');
    console.log('Wrote micro-kernel boundary baseline (0 legacy edges, 0 hard violations — hard zero).');
    process.exit(0);
  }

  const report = checkMicrokernelBoundary(ROOT, BASELINE_FILE);
  if (!report.ok) {
    console.error('Layer 0 Micro-Kernel Boundary Violation (#3585, #3599 hard zero):');
    for (const v of report.hardViolations) {
      console.error(`  [HARD] ${v.file}: ${v.reason}`);
    }
    for (const e of report.newFeatureEdges) {
      console.error(`  [NEW UPWARD EDGE] ${e}`);
    }
    process.exit(1);
  }
  console.log(
    `check-microkernel-boundary: OK (hard-zero enforced: hard-violations=0, legacy-feature-edges=${report.legacyFeatureEdges.length})`,
  );
}
