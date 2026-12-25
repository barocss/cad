import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
const root = resolve(import.meta.dirname, '../../..');
const require = createRequire(resolve(process.env.REPO_DEPS_ROOT ?? root, 'package.json'));
function resolveCompilerBin() {
  const pref = (process.env.BAROCSS_TYPECHECK_BIN ?? '').trim().toLowerCase() || 'tsgo';
  if (pref !== 'tsc') {
    try {
      const pkgPath = require.resolve('@typescript/native-preview/package.json');
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const relBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.tsgo;
      if (typeof relBin === 'string') {
        const binPath = resolve(dirname(pkgPath), relBin);
        if (existsSync(binPath)) return binPath;
      }
    } catch {
      // Fallback to tsc when @typescript/native-preview is unavailable.
    }
  }
  return require.resolve('typescript/bin/tsc');
}
const mode = process.argv[2];
if (mode === 'build:fast') {
  // (For tests: each source transpiled alone by esbuild into dist — no type check, dist not cleared, so the last full
  // build's declarations stay. A full `build` and `type-check` remain the release and type gates.)
  const { buildSync } = require('esbuild'), src = resolve(import.meta.dirname, '../src');
  const files = readdirSync(src, { recursive: true }).filter(f => String(f).endsWith('.ts') && !String(f).endsWith('.d.ts')).map(f => resolve(src, String(f)));
  buildSync({ entryPoints: files, outdir: resolve(import.meta.dirname, '../dist'), outbase: src, format: 'esm', platform: 'node', target: 'es2022', bundle: false, logLevel: 'warning' });
} else if (mode === 'lint') {
  execFileSync(process.execPath, [resolve(dirname(require.resolve('eslint/package.json')), 'bin/eslint.js'), 'src'], { stdio: 'inherit' });
  // (The hot folders' code-shape counts may not grow: scripts/code-shape.mjs, P4.)
  execFileSync(process.execPath, [resolve(import.meta.dirname, 'code-shape.mjs'), '--check'], { stdio: 'inherit' });
  // (No new runtime SCCs or upward layer violations: root scripts/check-deps.mjs, #905.)
  execFileSync(process.execPath, [resolve(root, 'scripts/check-deps.mjs'), '--check', '--pkg', '@barocss/cad'], { stdio: 'inherit' });
} else {
  if (mode === 'build') rmSync(resolve(import.meta.dirname, '../dist'), {recursive:true,force:true});
  const extraArgs = mode === 'type-check'
    ? ['--noEmit', '--incremental', '--tsBuildInfoFile', '../../.tsbuild/standalone/barocss-cad.tsbuildinfo']
    : [];
  execFileSync(process.execPath, [resolveCompilerBin(), '-p', 'tsconfig.json', ...extraArgs], { stdio: 'inherit' });
}
