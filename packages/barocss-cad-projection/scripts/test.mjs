import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(import.meta.dirname, '..'), out = mkdtempSync(join(tmpdir(), 'cad-projection-test-'));
try {
  await build({ entryPoints: [join(root, 'test/projection.test.ts')], outfile: join(out, 'test.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning' });
  const result = spawnSync(process.execPath, ['--test', join(out, 'test.mjs')], { cwd: root, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally { rmSync(out, { recursive: true, force: true }); }
