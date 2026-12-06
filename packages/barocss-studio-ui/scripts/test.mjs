import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const require = createRequire(resolve(import.meta.dirname, '../../..', 'package.json'));
const { build } = require('esbuild');

const testFiles = (await readdir('test')).filter(name => /\.test\.tsx?$/.test(name)).sort();
const scratch = await mkdtemp(join(tmpdir(), 'barocss-studio-ui-test-'));
try {
  await build({
    entryPoints: testFiles.map(name => join('test', name)),
    outdir: scratch,
    bundle: true,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    outExtension: { '.js': '.mjs' },
  });
  const built = testFiles.map(name => join(scratch, name.replace(/\.tsx?$/, '.mjs')));
  const run = spawnSync(process.execPath, ['--test', ...built], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
} finally {
  await rm(scratch, { recursive: true, force: true });
}
