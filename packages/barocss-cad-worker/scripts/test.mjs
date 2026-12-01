import { mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const scratch = await mkdtemp(join(tmpdir(), 'barocss-cad-worker-test-'));
try {
  const outFile = join(scratch, 'cad-worker.test.mjs');
  await build({
    entryPoints: ['test/cad-worker.test.ts'],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
  });
  const run = spawnSync(process.execPath, ['--test', outFile], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
} finally {
  await rm(scratch, { recursive: true, force: true });
}
