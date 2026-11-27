import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(import.meta.dirname, '..');
const temp = mkdtempSync(join(tmpdir(), 'cad-projection-example-'));
try {
  const file = join(temp, 'plate.mjs');
  await build({ entryPoints: [join(root, 'examples/plate.ts')], outfile: file, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning' });
  const result = spawnSync(process.execPath, [file, ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally { rmSync(temp, { recursive: true, force: true }); }
