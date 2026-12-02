import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);

const root = resolve(import.meta.dirname, '..');
const srcDir = resolve(root, 'src');
const distDir = resolve(root, 'dist');

rmSync(distDir, { recursive: true, force: true });

const entryPoints = readdirSync(srcDir)
  .filter(name => /\.(?:ts|tsx)$/.test(name) && !name.endsWith('.d.ts'))
  .sort()
  .map(name => resolve(srcDir, name));

await build({
  entryPoints,
  outdir: distDir,
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  sourcemap: false,
  logLevel: 'warning',
});

const baseConfig = JSON.parse(readFileSync(resolve(root, 'tsconfig.json'), 'utf8'));
const dtsConfig = {
  ...baseConfig,
  compilerOptions: {
    ...baseConfig.compilerOptions,
    noEmit: false,
    incremental: false,
    declaration: true,
    emitDeclarationOnly: true,
    outDir: './dist',
    rootDir: './src',
    preserveSymlinks: true,
    paths: undefined,
  },
  include: ['src/**/*.ts', 'src/**/*.tsx'],
};
delete dtsConfig.compilerOptions.paths;
delete dtsConfig.compilerOptions.tsBuildInfoFile;

const tempTsconfig = resolve(root, '.build-tsconfig.json');
writeFileSync(tempTsconfig, JSON.stringify(dtsConfig, null, 2));

try {
  const tscBin = require.resolve('typescript/bin/tsc');
  const result = spawnSync(process.execPath, [tscBin, '-p', tempTsconfig], {
    cwd: root,
    stdio: 'inherit',
  });
  if ((result.status ?? 1) !== 0) {
    process.exitCode = result.status ?? 1;
  }
} finally {
  rmSync(tempTsconfig, { force: true });
}
