#!/usr/bin/env node
/**
 * Deterministic Public Package Exports & Built `.d.ts` Integrity Guard for all 19 publishable MIT SDK & plugin packages.
 *
 * Audits what `tsc` cannot catch:
 *   1. Exact subpath parity between `exports` and `publishConfig.exports` in every publishable `package.json`.
 *   2. Every `publishConfig.exports` `.js` (`import`) and `.d.ts` (`types`) target actually exists in `dist/`
 *      (including wildcard patterns).
 *   3. Every built `.d.ts` entrypoint is non-empty and parses as valid TypeScript with zero syntax diagnostics.
 *
 * Usage:
 *   node scripts/check-api-surface.mjs
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_SDKS } from './check-release-pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const ts = require('typescript');

/**
 * Validate that a built `.d.ts` entrypoint exists, is non-empty, contains at least one
 * TypeScript statement, and parses with zero TypeScript syntax errors.
 * Returns `null` when valid, or an error description string.
 */
export function validateDtsEntrypoint(dtsPath) {
  const abs = resolve(dtsPath);
  if (!existsSync(abs)) {
    return `missing declaration file ${dtsPath}`;
  }
  const source = readFileSync(abs, 'utf8');
  if (source.trim().length === 0) {
    return `empty declaration file ${dtsPath}`;
  }
  const sf = ts.createSourceFile(abs, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const parseDiagnostics = sf.parseDiagnostics ?? [];
  if (parseDiagnostics.length > 0) {
    const first = parseDiagnostics[0];
    const msg = ts.flattenDiagnosticMessageText(first.messageText, '\n');
    return `syntax error in declaration file ${dtsPath}: ${msg}`;
  }
  if (sf.statements.length === 0) {
    return `declaration file has no TypeScript statements ${dtsPath}`;
  }
  return null;
}

function findMatchingWildcardFiles(pkgDir, relPattern) {
  const normPattern = relPattern.replace(/^\.\//, '');
  const starIdx = normPattern.indexOf('*');
  const prefix = normPattern.slice(0, starIdx);
  const searchRoot = resolve(pkgDir, prefix.endsWith('/') ? prefix.slice(0, -1) : dirname(prefix));
  if (!existsSync(searchRoot)) return [];
  const escaped = normPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.+');
  const re = new RegExp(`^${escaped}$`);

  const matches = [];
  const stack = [searchRoot];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const rel = relative(pkgDir, full).split(sep).join('/');
        if (re.test(rel)) matches.push(full);
      }
    }
  }
  return matches.sort();
}

/**
 * Audit manifest-only subpath parity (`exports` vs `publishConfig.exports`) across all target packages.
 * Does not require `dist/` to be built.
 */
export function checkPackageExportsParity(rootDir = ROOT, targets = PUBLIC_SDKS) {
  let packageCount = 0;
  let subpathCount = 0;
  const structuralErrors = [];

  for (const relPath of targets) {
    packageCount++;
    const pkgDir = resolve(rootDir, relPath);
    const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    const pkgName = pkgJson.name;
    const devExports = pkgJson.exports ?? {};
    const pubExports = pkgJson.publishConfig?.exports ?? {};

    const devKeys = Object.keys(devExports).sort();
    const pubKeys = Object.keys(pubExports).sort();
    if (pubKeys.length === 0) {
      structuralErrors.push(`${pkgName}: publishConfig.exports is missing or empty`);
    }
    if (JSON.stringify(devKeys) !== JSON.stringify(pubKeys)) {
      structuralErrors.push(
        `${pkgName}: exports keys (${devKeys.join(', ')}) do not match publishConfig.exports (${pubKeys.join(', ')})`,
      );
    }
    subpathCount += pubKeys.length;
  }

  return { packageCount, subpathCount, structuralErrors };
}

/**
 * Audit subpath parity, built `dist/` `.js`/`.d.ts` existence (including wildcards),
 * and non-empty valid `.d.ts` entrypoints across all target packages.
 */
export function checkApiSurface(rootDir = ROOT, targets = PUBLIC_SDKS) {
  let packageCount = 0;
  let subpathCount = 0;
  let dtsCheckedCount = 0;
  const structuralErrors = [];

  for (const relPath of targets) {
    packageCount++;
    const pkgDir = resolve(rootDir, relPath);
    const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    const pkgName = pkgJson.name;
    const devExports = pkgJson.exports ?? {};
    const pubExports = pkgJson.publishConfig?.exports ?? {};

    const devKeys = Object.keys(devExports).sort();
    const pubKeys = Object.keys(pubExports).sort();
    if (pubKeys.length === 0) {
      structuralErrors.push(`${pkgName}: publishConfig.exports is missing or empty`);
    }
    if (JSON.stringify(devKeys) !== JSON.stringify(pubKeys)) {
      structuralErrors.push(
        `${pkgName}: exports keys (${devKeys.join(', ')}) do not match publishConfig.exports (${pubKeys.join(', ')})`,
      );
    }

    for (const subpath of pubKeys) {
      subpathCount++;
      const entry = pubExports[subpath];
      const importRel = typeof entry === 'string' ? entry : entry?.import;
      const typesRel = typeof entry === 'string' ? null : entry?.types;

      if (subpath.includes('*')) {
        const importMatches = importRel ? findMatchingWildcardFiles(pkgDir, importRel) : [];
        if (!importRel || importMatches.length === 0) {
          structuralErrors.push(`${pkgName} wildcard subpath "${subpath}": no built file matches ${importRel}`);
        }
        if (typesRel) {
          const typeMatches = findMatchingWildcardFiles(pkgDir, typesRel);
          if (typeMatches.length === 0) {
            structuralErrors.push(`${pkgName} wildcard subpath "${subpath}": no built declaration matches ${typesRel}`);
          } else {
            for (const dtsFile of typeMatches) {
              dtsCheckedCount++;
              const err = validateDtsEntrypoint(dtsFile);
              if (err) {
                structuralErrors.push(`${pkgName} wildcard subpath "${subpath}": ${err}`);
              }
            }
          }
        }
        continue;
      }

      if (!importRel || !existsSync(resolve(pkgDir, importRel))) {
        structuralErrors.push(`${pkgName} subpath "${subpath}": missing built import file ${importRel}`);
      }
      if (!typesRel || !existsSync(resolve(pkgDir, typesRel))) {
        structuralErrors.push(`${pkgName} subpath "${subpath}": missing built declaration file ${typesRel}`);
        continue;
      }
      dtsCheckedCount++;
      const dtsErr = validateDtsEntrypoint(resolve(pkgDir, typesRel));
      if (dtsErr) {
        structuralErrors.push(`${pkgName} subpath "${subpath}": ${dtsErr}`);
      }
    }
  }

  return { packageCount, subpathCount, dtsCheckedCount, structuralErrors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { packageCount, subpathCount, dtsCheckedCount, structuralErrors } = checkApiSurface(ROOT, PUBLIC_SDKS);

  if (structuralErrors.length > 0) {
    console.error('Public API exports & .d.ts integrity check FAILED:');
    for (const err of structuralErrors) console.error(`  - ${err}`);
    process.exit(1);
  }

  console.log(
    `API exports check PASSED: ${packageCount} SDKs, ${subpathCount} subpaths, ${dtsCheckedCount} .d.ts entrypoints verified`,
  );
}
