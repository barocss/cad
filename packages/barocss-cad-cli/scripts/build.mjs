/**
 * Builds `@barocss/cad-cli` into `dist/` (.js + .d.ts + `dist/cli.mjs` entrypoint)
 * using workspace declaration boundaries so packed tarballs run directly on Node.js 22+
 * without bundling workspace SDKs or requiring `esbuild` at runtime.
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PKG_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(PKG_ROOT, '..', '..');
const BUILD_TSC = join(REPO_ROOT, 'scripts/build-workspace-tsc.mjs');

const res = spawnSync(
  process.execPath,
  [BUILD_TSC, '--tsconfig', 'tsconfig.build.json', '--clean-dist'],
  { cwd: PKG_ROOT, stdio: 'inherit' },
);
if (res.error) throw res.error;
if ((res.status ?? 1) !== 0) process.exit(res.status ?? 1);

writeFileSync(
  join(PKG_ROOT, 'dist/cli.mjs'),
  "export { runCli, CLI_USAGE } from './bin.js';\n",
  'utf8',
);
