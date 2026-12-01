import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const testFiles = (await readdir('test')).filter(name => name.endsWith('.test.ts')).sort();
const scratch = await mkdtemp(join(tmpdir(), 'barocss-cad-worker-test-'));
try {
  await build({
    entryPoints: testFiles.map(name => join('test', name)),
    outdir: scratch,
    bundle: true,
    splitting: true,
    platform: 'node',
    format: 'esm',
    outExtension: { '.js': '.mjs' },
  });
  const built = testFiles.map(name => join(scratch, name.replace(/\.ts$/, '.mjs')));
  const run = spawnSync(process.execPath, ['--test', ...built], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
} finally {
  await rm(scratch, { recursive: true, force: true });
}
