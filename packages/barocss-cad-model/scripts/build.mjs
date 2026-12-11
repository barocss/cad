/**
 * Builds `@barocss/cad-model` into `dist/` (.js + .d.ts + JSON assets) and normalizes
 * emitted relative ESM specifiers so Node.js 22+ and bundlers load packed tarballs cleanly.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

const PKG_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(PKG_ROOT, '..', '..');
const SRC_DIR = join(PKG_ROOT, 'src');
const DIST_DIR = join(PKG_ROOT, 'dist');
const BUILD_TSC = join(REPO_ROOT, 'scripts/build-workspace-tsc.mjs');

const require = createRequire(join(REPO_ROOT, 'package.json'));
const ts = require('typescript');

const RUNTIME_EXT_RE = /\.(?:mjs|cjs|js|json)$/;

function walkFiles(dir, predicate, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, predicate, out);
    else if (entry.isFile() && predicate(entry.name, full)) out.push(full);
  }
  return out;
}

function resolveRelativeJsSpecifier(jsFilePath, spec) {
  if (!spec.startsWith('.')) return spec;
  if (RUNTIME_EXT_RE.test(spec)) return spec;
  const cleaned = spec.replace(/\.(?:mts|cts|tsx?)$/, '');
  const base = resolve(dirname(jsFilePath), cleaned);
  if (existsSync(`${base}.js`)) return `${cleaned}.js`;
  if (existsSync(join(base, 'index.js'))) return `${cleaned.replace(/\/+$/, '')}/index.js`;
  return spec;
}

function normalizeEmittedJsFile(jsFilePath) {
  const source = readFileSync(jsFilePath, 'utf8');
  const sf = ts.createSourceFile(jsFilePath, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const replacements = [];

  const recordSpecifierRewrite = literalNode => {
    const raw = literalNode.text;
    const next = resolveRelativeJsSpecifier(jsFilePath, raw);
    if (next !== raw) {
      const start = literalNode.getStart(sf);
      const end = literalNode.getEnd();
      const quote = source[start] === '"' ? '"' : "'";
      replacements.push({ start, end, text: `${quote}${next}${quote}` });
    }
  };

  const visit = node => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const raw = node.moduleSpecifier.text;
      if (raw.startsWith('.') && raw.endsWith('.json') && !node.attributes) {
        const specEnd = node.moduleSpecifier.getEnd();
        replacements.push({ start: specEnd, end: specEnd, text: ' with { type: "json" }' });
      } else {
        recordSpecifierRewrite(node.moduleSpecifier);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      recordSpecifierRewrite(node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length > 0
      && ts.isStringLiteral(node.arguments[0])
    ) {
      recordSpecifierRewrite(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (replacements.length === 0) return;
  replacements.sort((a, b) => b.start - a.start || b.end - a.end);
  let nextSource = source;
  for (const r of replacements) {
    nextSource = nextSource.slice(0, r.start) + r.text + nextSource.slice(r.end);
  }
  writeFileSync(jsFilePath, nextSource, 'utf8');
}

function main() {
  const res = spawnSync(
    process.execPath,
    [BUILD_TSC, '--tsconfig', 'tsconfig.build.json', '--clean-dist'],
    { cwd: PKG_ROOT, stdio: 'inherit' },
  );
  if (res.error) throw res.error;
  if ((res.status ?? 1) !== 0) process.exit(res.status ?? 1);

  for (const jsonSrc of walkFiles(SRC_DIR, name => name.endsWith('.json'))) {
    const dest = join(DIST_DIR, relative(SRC_DIR, jsonSrc));
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(jsonSrc, dest);
  }

  for (const jsFile of walkFiles(DIST_DIR, name => name.endsWith('.js'))) {
    normalizeEmittedJsFile(jsFile);
  }
}

main();
