#!/usr/bin/env node
// Migration ratchet + ESLint rule (barocss/cad#906):
// Curated domain entrypoints are the public surface of `@barocss/cad-model` for `apps/*`.
// Legacy deep internal imports recorded in `deep-imports-ratchet.json` are grandfathered per file;
// any new deep internal import (in a new file or an existing file) is rejected.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '../../..');
export const BASELINE_PATH = join(SCRIPT_DIR, 'deep-imports-ratchet.json');

export const CURATED_SUBPATHS = Object.freeze([
  './api',
  './doc',
  './engine',
  './sketch',
  './assembly',
  './drawing',
  './chat',
  './versions',
  './app',
  './mfg',
  './robot',
]);

export const CURATED_ENTRYPOINTS = Object.freeze(
  CURATED_SUBPATHS.map(sub => `@barocss/cad-model/${sub.slice(2)}`),
);

const CURATED_SET = new Set(CURATED_ENTRYPOINTS);

const DOMAIN_HINTS = Object.freeze({
  api: '@barocss/cad-model/api',
  engine: '@barocss/cad-model/engine (or @barocss/cad-model/doc for document/container/blobs)',
  sketch: '@barocss/cad-model/sketch',
  assembly: '@barocss/cad-model/assembly',
  drawing: '@barocss/cad-model/drawing',
  chat: '@barocss/cad-model/chat',
  versions: '@barocss/cad-model/versions',
  app: '@barocss/cad-model/app',
  print: '@barocss/cad-model/mfg',
  mould: '@barocss/cad-model/mfg',
  machining: '@barocss/cad-model/mfg',
  casting: '@barocss/cad-model/mfg',
  robot: '@barocss/cad-model/robot',
});

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.vitepress',
  'handover',
]);

const SOURCE_EXT_RE = /\.(?:ts|tsx|js|mjs|cjs)$/;

export const toPosix = p => p.split(sep).join('/');

export function isCadModelDeepImport(specifier) {
  if (typeof specifier !== 'string') return false;
  if (!specifier.startsWith('@barocss/cad-model/')) return false;
  if (CURATED_SET.has(specifier)) return false;
  if (specifier.startsWith('@barocss/cad-model/samples/')) return false;
  if (specifier.endsWith('.json')) return false;
  return true;
}

export function suggestionFor(specifier) {
  const rest = specifier.slice('@barocss/cad-model/'.length);
  const top = rest.split('/')[0];
  if (rest === 'engine/doc' || rest === 'engine/ids' || rest === 'engine/container' || rest === 'engine/migrate'
    || rest === 'engine/blobs' || rest === 'engine/render' || rest === 'engine/rowFiles' || rest === 'engine/bounds') {
    return '@barocss/cad-model/doc';
  }
  return DOMAIN_HINTS[top] ?? `one of the curated entrypoints (${CURATED_ENTRYPOINTS.join(', ')})`;
}

export function formatViolationMessage(specifier) {
  return `New deep internal import '${specifier}' is forbidden (barocss/cad#906). Import from ${suggestionFor(specifier)} instead.`;
}

export function loadBaseline(baselinePath = BASELINE_PATH) {
  if (!existsSync(baselinePath)) return { schemaVersion: 1, curatedEntrypoints: [...CURATED_ENTRYPOINTS], files: {} };
  return JSON.parse(readFileSync(baselinePath, 'utf8'));
}

export function createEslintPlugin(baselinePath = BASELINE_PATH, repoRoot = REPO_ROOT) {
  let cachedBaseline = null;
  const getBaseline = () => (cachedBaseline ??= loadBaseline(baselinePath));

  return {
    meta: { name: 'cad-model-imports-guard' },
    rules: {
      'no-new-deep-imports': {
        meta: {
          type: 'problem',
          docs: {
            description: 'Disallow new deep internal @barocss/cad-model/* imports in apps/* outside curated domain entrypoints.',
          },
          schema: [],
        },
        create(context) {
          const filename = context.filename ?? context.getFilename?.();
          if (!filename || filename === '<input>') return {};
          const relPath = toPosix(relative(repoRoot, resolve(filename)));
          if (!relPath.startsWith('apps/')) return {};
          const baseline = getBaseline();
          const grandfathered = new Set(baseline.files?.[relPath] ?? []);

          const checkSpecifier = (node, specifier) => {
            if (!isCadModelDeepImport(specifier)) return;
            if (grandfathered.has(specifier)) return;
            context.report({ node, message: formatViolationMessage(specifier) });
          };

          return {
            ImportDeclaration(node) {
              checkSpecifier(node.source, node.source?.value);
            },
            ExportNamedDeclaration(node) {
              if (node.source) checkSpecifier(node.source, node.source.value);
            },
            ExportAllDeclaration(node) {
              checkSpecifier(node.source, node.source?.value);
            },
            ImportExpression(node) {
              if (node.source?.type === 'Literal' && typeof node.source.value === 'string') {
                checkSpecifier(node.source, node.source.value);
              }
            },
          };
        },
      },
    },
  };
}

let cachedTs = null;
function getTs(repoRoot = REPO_ROOT) {
  return (cachedTs ??= createRequire(join(repoRoot, 'package.json'))('typescript'));
}

export function extractDeepImportsFromSource(filePath, sourceText, repoRoot = REPO_ROOT) {
  const ts = getTs(repoRoot);
  const kind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.ts')
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, false, kind);
  const found = [];

  const record = (specifier, pos) => {
    if (!isCadModelDeepImport(specifier)) return;
    const { line } = sf.getLineAndCharacterOfPosition(pos);
    found.push({ specifier, line: line + 1 });
  };

  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      record(node.moduleSpecifier.text, node.moduleSpecifier.getStart(sf));
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length >= 1 && ts.isStringLiteral(node.arguments[0])) {
      record(node.arguments[0].text, node.arguments[0].getStart(sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

export function listAppSourceFiles(repoRoot = REPO_ROOT) {
  const appsDir = join(repoRoot, 'apps');
  const results = [];
  if (!existsSync(appsDir)) return results;

  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      const rel = toPosix(relative(repoRoot, full));
      if (rel === 'apps/barocss-docs') continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && SOURCE_EXT_RE.test(entry.name)) results.push(rel);
    }
  };
  walk(appsDir);
  return results.sort();
}

export function scanAppsDeepImports(repoRoot = REPO_ROOT) {
  const files = {};
  const occurrences = [];
  for (const relPath of listAppSourceFiles(repoRoot)) {
    const text = readFileSync(join(repoRoot, relPath), 'utf8');
    if (!text.includes('@barocss/cad-model/')) continue;
    const found = extractDeepImportsFromSource(relPath, text, repoRoot);
    if (!found.length) continue;
    files[relPath] = [...new Set(found.map(f => f.specifier))].sort();
    for (const item of found) occurrences.push({ file: relPath, ...item });
  }
  return { files, occurrences };
}

export function checkRatchet(scanned, baseline) {
  const violations = [];
  const allowedByFile = baseline?.files ?? {};
  for (const item of scanned.occurrences) {
    const allowed = allowedByFile[item.file];
    if (!allowed || !allowed.includes(item.specifier)) {
      violations.push({
        file: item.file,
        line: item.line,
        specifier: item.specifier,
        message: formatViolationMessage(item.specifier),
      });
    }
  }
  return {
    ok: violations.length === 0,
    violations,
    fileCount: Object.keys(scanned.files).length,
    distinctSpecifiers: new Set(Object.values(scanned.files).flat()).size,
  };
}

function main(argv) {
  const mode = argv[0] ?? '--check';
  const scanned = scanAppsDeepImports(REPO_ROOT);

  if (mode === '--write-baseline') {
    const payload = {
      schemaVersion: 1,
      description: 'Grandfathered legacy deep @barocss/cad-model/* imports in apps/* (barocss/cad#906). Entries may only be removed, never added.',
      curatedEntrypoints: [...CURATED_ENTRYPOINTS],
      files: scanned.files,
    };
    writeFileSync(BASELINE_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    const distinct = new Set(Object.values(scanned.files).flat()).size;
    console.log(JSON.stringify({
      status: 'WRITTEN',
      path: toPosix(relative(REPO_ROOT, BASELINE_PATH)),
      files: Object.keys(scanned.files).length,
      distinctSpecifiers: distinct,
    }));
    return;
  }

  if (mode === '--check') {
    const baseline = loadBaseline(BASELINE_PATH);
    const result = checkRatchet(scanned, baseline);
    if (!result.ok) {
      for (const v of result.violations) {
        console.error(`${v.file}:${v.line}: ${v.message}`);
      }
      console.error(`Found ${result.violations.length} new deep @barocss/cad-model/* import violation(s).`);
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({
      status: 'PASS',
      grandfatheredFiles: result.fileCount,
      grandfatheredDistinctSpecifiers: result.distinctSpecifiers,
    }));
    return;
  }

  throw new Error(`Unknown mode: ${mode}. Use --check or --write-baseline.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
