import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const root = resolve(import.meta.dirname, '..');
const srcDir = resolve(root, 'src');
const distDir = resolve(root, 'dist');

const DECLARATION_COMPILER_OPTIONS = Object.freeze({
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  jsx: ts.JsxEmit.ReactJSX,
  declaration: true,
  emitDeclarationOnly: true,
  isolatedDeclarations: true,
});

rmSync(distDir, { recursive: true, force: true });

const sourceFiles = readdirSync(srcDir)
  .filter(name => /\.(?:ts|tsx)$/.test(name) && !name.endsWith('.d.ts'))
  .sort();

const entryPoints = sourceFiles.map(name => resolve(srcDir, name));

await build({
  entryPoints,
  outdir: distDir,
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  sourcemap: false,
  logLevel: 'warning',
});

// Mark browser/hook React modules with Next.js App Router `'use client';` directive
// while keeping headless JSX/DSL compilers (`index.js`, `dsl.js`) pure Server-Component safe.
const CLIENT_MODULE_PATTERN = /^(?:sdk(?:-[a-z0-9-]+)?|viewer)\.js$/;
for (const name of readdirSync(distDir)) {
  if (!CLIENT_MODULE_PATTERN.test(name)) continue;
  const outPath = resolve(distDir, name);
  const code = readFileSync(outPath, 'utf8');
  if (!code.startsWith("'use client';") && !code.startsWith('"use client";')) {
    writeFileSync(outPath, `'use client';\n${code}`, 'utf8');
  }
}

const errors = [];
for (const name of sourceFiles) {
  const filePath = resolve(srcDir, name);
  const sourceText = readFileSync(filePath, 'utf8');
  const result = ts.transpileDeclaration(sourceText, {
    fileName: filePath,
    compilerOptions: DECLARATION_COMPILER_OPTIONS,
  });
  if (result.diagnostics?.length) {
    const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022);
    for (const diagnostic of result.diagnostics) {
      const pos = diagnostic.start !== undefined ? sf.getLineAndCharacterOfPosition(diagnostic.start) : null;
      const loc = pos ? `${name}:${pos.line + 1}:${pos.character + 1}` : name;
      errors.push(`${loc} - TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
    }
    continue;
  }
  const dtsName = name.replace(/\.tsx?$/, '.d.ts');
  writeFileSync(resolve(distDir, dtsName), result.outputText, 'utf8');
}

if (errors.length > 0) {
  process.stderr.write(`Declaration emit failed for @barocss/cad-react:\n${errors.join('\n')}\n`);
  process.exitCode = 1;
}
