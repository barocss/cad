import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2), example = ['robot', 'mixed', 'robot-mixed', 'robot-reducer', 'operations', 'booleans', 'chains', 'mixed-chain', 'features', 'generators', 'body-operations', 'hardware', 'step-file'].includes(args[0]) ? args.shift() : 'plate';
const temp = mkdtempSync(join(tmpdir(), 'cad-projection-example-'));
try {
  const file = join(temp, `${example}.mjs`);
  await build({ entryPoints: [join(root, `examples/${example}.${example === 'step-file' ? 'mjs' : 'ts'}`)], outfile: file, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning' });
  const result = spawnSync(process.execPath, [file, ...args], { cwd: root, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally { rmSync(temp, { recursive: true, force: true }); }
