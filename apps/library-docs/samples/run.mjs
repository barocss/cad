// Runs the site's samples (pnpm test:samples): each samples/*.test.mjs bundled with esbuild, the packages it imports as a
// user would — `@barocss/cad`, `@barocss/cad-model/<module>`, `@barocss/gpu`, `@barocss/physics` — taken from their TypeScript sources,
// then node --test on the bundles. The pages include the samples' #region blocks, so what a page shows is code that ran.
//   node samples/run.mjs [name-filter]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const here = import.meta.dirname, repo = resolve(here, '../../..');
const { build } = createRequire(join(repo, 'apps/cad-studio/package.json'))('esbuild');
const filter = process.argv[2] ?? '';
const tests = readdirSync(here).filter(f => f.endsWith('.test.mjs') && f.includes(filter)).sort();
const provider = spawnSync(process.execPath, [join(repo, 'packages/barocss-physics/src/generate-provider.mjs')], { stdio: 'pipe' });
if (provider.status !== 0) throw new Error(provider.stderr?.toString() || 'Physics provider generation failed');

function packageExportAliases(pkgDir) {
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  const aliases = { [pkg.name]: join(pkgDir, 'src') };
  for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
    if (subpath === '.' || subpath.includes('*')) continue;
    const resolved = typeof target === 'string'
      ? target
      : target?.['barocss-source'] ?? target?.import ?? target?.default;
    if (typeof resolved === 'string') aliases[pkg.name + subpath.slice(1)] = join(pkgDir, resolved);
  }
  return aliases;
}

const alias = Object.assign(
  {},
  ...['barocss-physics', 'barocss-cad', 'barocss-cad-model', 'barocss-gpu'].map(dir => packageExportAliases(join(repo, 'packages', dir))),
);
const out = mkdtempSync(join(tmpdir(), 'library-docs-samples-'));
try {
  await build({
    entryPoints: tests.map(f => join(here, f)), outdir: out, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    // (The samples' own paths, import.meta.dirname among them, stay as written: the bundles are told where they came from.)
    define: { 'import.meta.dirname': JSON.stringify(here) },
    alias,
    outExtension: { '.js': '.mjs' }, logLevel: 'warning',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  const r = spawnSync(process.execPath, ['--test', ...tests.map(f => join(out, f))], { stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
} finally { rmSync(out, { recursive: true, force: true }); }
