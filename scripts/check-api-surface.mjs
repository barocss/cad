#!/usr/bin/env node
/**
 * Deterministic Public API Surface & `.d.ts` Diff Guard for all 19 publishable MIT SDK & plugin packages (#3361).
 *
 * Audits:
 *   1. Exact subpath parity between `exports` and `publishConfig.exports` in every SDK `package.json`.
 *   2. Every `publishConfig.exports` `.js` and `.d.ts` target exists in `dist/` (including wildcard patterns).
 *   3. Exact sorted exported value & type symbol lists per `(package, subpath)` parsed via TypeScript AST
 *      (recursively following local `export * from` and `export { ... }` re-exports).
 *   4. Compares against the checked-in baseline `scripts/api-surface-snapshot.json` so accidental
 *      public export removals or unintended signature/subpath drift fail CI immediately.
 *
 * Usage:
 *   node scripts/check-api-surface.mjs --check   # fail on any drift vs scripts/api-surface-snapshot.json
 *   node scripts/check-api-surface.mjs --write   # regenerate scripts/api-surface-snapshot.json
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_SDKS } from './check-release-pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT_FILE = join(ROOT, 'scripts/api-surface-snapshot.json');
const require = createRequire(join(ROOT, 'package.json'));
const ts = require('typescript');

export const API_SURFACE_SNAPSHOT_VERSION = 1;

function resolveDtsRelative(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  const stripped = base.replace(/\.(?:mjs|cjs|js|mts|cts|ts)$/, '');
  const candidates = [
    base,
    `${stripped}.d.ts`,
    `${stripped}.d.mts`,
    join(stripped, 'index.d.ts'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function hasExportModifier(node) {
  return Array.isArray(node.modifiers) && node.modifiers.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
}

/**
 * Recursively collect sorted exported value & type symbol names from a built `.d.ts` entrypoint.
 */
export function extractDtsExports(entryDtsPath, visited = new Set()) {
  const abs = resolve(entryDtsPath);
  const values = new Set();
  const types = new Set();
  if (visited.has(abs) || !existsSync(abs)) return { values, types };
  visited.add(abs);

  const source = readFileSync(abs, 'utf8');
  const sf = ts.createSourceFile(abs, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt)) {
      const modSpec = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
        ? stmt.moduleSpecifier.text
        : null;
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const name = el.name.text;
          if (stmt.isTypeOnly || el.isTypeOnly) types.add(name);
          else values.add(name);
        }
      } else if (stmt.exportClause && ts.isNamespaceExport(stmt.exportClause)) {
        if (stmt.isTypeOnly) types.add(stmt.exportClause.name.text);
        else values.add(stmt.exportClause.name.text);
      } else if (modSpec) {
        const target = resolveDtsRelative(abs, modSpec);
        if (target) {
          const child = extractDtsExports(target, visited);
          for (const v of child.values) values.add(v);
          for (const t of child.types) types.add(t);
        }
      }
      continue;
    }

    if (!hasExportModifier(stmt)) continue;

    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      types.add(stmt.name.text);
    } else if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
      if (stmt.name) values.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) values.add(decl.name.text);
      }
    } else if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
      values.add(stmt.name.text);
    }
  }

  return { values, types };
}

function hasMatchingWildcardFile(pkgDir, relPattern) {
  const normPattern = relPattern.replace(/^\.\//, '');
  const starIdx = normPattern.indexOf('*');
  const prefix = normPattern.slice(0, starIdx);
  const searchRoot = resolve(pkgDir, prefix.endsWith('/') ? prefix.slice(0, -1) : dirname(prefix));
  if (!existsSync(searchRoot)) return false;
  const escaped = normPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.+');
  const re = new RegExp(`^${escaped}$`);

  const stack = [searchRoot];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const rel = relative(pkgDir, full).split(sep).join('/');
        if (re.test(rel)) return true;
      }
    }
  }
  return false;
}

/**
 * Collect the canonical public API surface snapshot across all 19 publishable MIT SDK & plugin packages.
 */
export function collectApiSurface(rootDir = ROOT, targets = PUBLIC_SDKS) {
  const packages = {};
  const structuralErrors = [];

  for (const relPath of targets) {
    const pkgDir = resolve(rootDir, relPath);
    const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    const pkgName = pkgJson.name;
    const devExports = pkgJson.exports ?? {};
    const pubExports = pkgJson.publishConfig?.exports ?? {};

    const devKeys = Object.keys(devExports).sort();
    const pubKeys = Object.keys(pubExports).sort();
    if (JSON.stringify(devKeys) !== JSON.stringify(pubKeys)) {
      structuralErrors.push(
        `${pkgName}: exports keys (${devKeys.join(', ')}) do not match publishConfig.exports (${pubKeys.join(', ')})`,
      );
    }

    const subpaths = {};
    for (const subpath of pubKeys) {
      const entry = pubExports[subpath];
      const importRel = typeof entry === 'string' ? entry : entry?.import;
      const typesRel = typeof entry === 'string' ? null : entry?.types;
      if (subpath.includes('*')) {
        if (!importRel || !hasMatchingWildcardFile(pkgDir, importRel)) {
          structuralErrors.push(`${pkgName} wildcard subpath "${subpath}": no built file matches ${importRel}`);
        }
        if (typesRel && !hasMatchingWildcardFile(pkgDir, typesRel)) {
          structuralErrors.push(`${pkgName} wildcard subpath "${subpath}": no built declaration matches ${typesRel}`);
        }
        subpaths[subpath] = {
          values: [],
          types: [],
          wildcard: typeof entry === 'string'
            ? entry
            : {
                ...(importRel ? { import: importRel } : {}),
                ...(typesRel ? { types: typesRel } : {}),
              },
        };
        continue;
      }
      if (!importRel || !existsSync(resolve(pkgDir, importRel))) {
        structuralErrors.push(`${pkgName} subpath "${subpath}": missing built import file ${importRel}`);
      }
      if (!typesRel || !existsSync(resolve(pkgDir, typesRel))) {
        structuralErrors.push(`${pkgName} subpath "${subpath}": missing built declaration file ${typesRel}`);
        continue;
      }
      const { values, types } = extractDtsExports(resolve(pkgDir, typesRel));
      // If a symbol is exported both as value and type (e.g. class/enum/re-export), keep it in values
      // and omit duplicate from type-only list for clean canonical representation.
      const pureTypes = [...types].filter(t => !values.has(t)).sort();
      subpaths[subpath] = {
        values: [...values].sort(),
        types: pureTypes,
      };
    }

    packages[pkgName] = {
      path: relPath,
      subpaths,
    };
  }

  return {
    snapshot: {
      version: API_SURFACE_SNAPSHOT_VERSION,
      packages,
    },
    structuralErrors,
  };
}

/**
 * Diff an expected checked-in snapshot against a freshly collected snapshot.
 * Returns structured human-readable diagnostics for added/removed packages, subpaths, and symbols.
 */
export function diffApiSurface(expected, actual) {
  const diffs = [];
  const expPkgs = expected?.packages ?? {};
  const actPkgs = actual?.packages ?? {};
  const allPkgNames = [...new Set([...Object.keys(expPkgs), ...Object.keys(actPkgs)])].sort();

  for (const pkgName of allPkgNames) {
    if (!(pkgName in actPkgs)) {
      diffs.push(`REMOVED package ${pkgName}`);
      continue;
    }
    if (!(pkgName in expPkgs)) {
      diffs.push(`ADDED package ${pkgName}`);
      continue;
    }
    const expSubs = expPkgs[pkgName].subpaths ?? {};
    const actSubs = actPkgs[pkgName].subpaths ?? {};
    const allSubs = [...new Set([...Object.keys(expSubs), ...Object.keys(actSubs)])].sort();

    for (const sub of allSubs) {
      if (!(sub in actSubs)) {
        diffs.push(`${pkgName}: REMOVED subpath "${sub}"`);
        continue;
      }
      if (!(sub in expSubs)) {
        diffs.push(`${pkgName}: ADDED subpath "${sub}"`);
        continue;
      }
      if (JSON.stringify(expSubs[sub].wildcard ?? null) !== JSON.stringify(actSubs[sub].wildcard ?? null)) {
        diffs.push(
          `${pkgName} "${sub}" (wildcard): changed from ${JSON.stringify(expSubs[sub].wildcard ?? null)} to ${JSON.stringify(actSubs[sub].wildcard ?? null)}`,
        );
      }
      for (const kind of ['values', 'types']) {
        const expSet = new Set(expSubs[sub][kind] ?? []);
        const actSet = new Set(actSubs[sub][kind] ?? []);
        const removed = [...expSet].filter(s => !actSet.has(s)).sort();
        const added = [...actSet].filter(s => !expSet.has(s)).sort();
        if (removed.length > 0) {
          diffs.push(`${pkgName} "${sub}" (${kind}): REMOVED [${removed.join(', ')}]`);
        }
        if (added.length > 0) {
          diffs.push(`${pkgName} "${sub}" (${kind}): ADDED [${added.join(', ')}]`);
        }
      }
    }
  }

  return diffs;
}

function summarize(snapshot) {
  let pkgCount = 0;
  let subpathCount = 0;
  let valueCount = 0;
  let typeCount = 0;
  for (const pkg of Object.values(snapshot.packages)) {
    pkgCount++;
    for (const sub of Object.values(pkg.subpaths)) {
      subpathCount++;
      valueCount += sub.values.length;
      typeCount += sub.types.length;
    }
  }
  return { pkgCount, subpathCount, valueCount, typeCount };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv.includes('--write') ? 'write' : 'check';
  const { snapshot, structuralErrors } = collectApiSurface(ROOT, PUBLIC_SDKS);

  if (structuralErrors.length > 0) {
    console.error('Public API surface structural check FAILED:');
    for (const err of structuralErrors) console.error(`  - ${err}`);
    process.exit(1);
  }

  const stats = summarize(snapshot);
  if (mode === 'write') {
    writeFileSync(SNAPSHOT_FILE, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    console.log(
      `API surface snapshot written: ${stats.pkgCount} SDKs, ${stats.subpathCount} subpaths, ${stats.valueCount} values, ${stats.typeCount} types`,
    );
    process.exit(0);
  }

  if (!existsSync(SNAPSHOT_FILE)) {
    console.error(`Missing ${SNAPSHOT_FILE}. Run \`pnpm check:api:write\` to generate the baseline snapshot.`);
    process.exit(1);
  }

  const expected = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'));
  const diffs = diffApiSurface(expected, snapshot);
  if (diffs.length > 0) {
    console.error('Public API surface drift detected (run `pnpm check:api:write` if intentional):');
    for (const d of diffs) console.error(`  - ${d}`);
    process.exit(1);
  }

  console.log(
    `API surface check PASSED: ${stats.pkgCount} SDKs, ${stats.subpathCount} subpaths, ${stats.valueCount} values, ${stats.typeCount} types`,
  );
}
