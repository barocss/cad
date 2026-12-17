import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const defaultTests = [
  'kicad-pcb.test.mjs',
  'kicad-pcb-import.test.mjs',
  'associative-drawing-1557.test.mjs',
  'drawing-titleblock-4363.test.mjs',
  'exploded-drawing-balloons-4416.test.mjs',
  'hybrid-reverse-engineering.test.mjs',
  'three-r3f-bridge.test.mjs',
];
const cliTests = process.argv.slice(2).map(arg => arg.replace(/^test\//, '')).filter(Boolean);
const tests = cliTests.length > 0 ? cliTests : defaultTests;

const out = mkdtempSync(join(tmpdir(), 'cad-interop-io-test-'));
try {
  await build({
    entryPoints: tests.map(name => join(root, 'test', name)),
    outdir: out,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'warning',
  });
  const result = spawnSync(
    process.execPath,
    ['--test', '--test-concurrency=4', ...tests.map(name => join(out, name))],
    { cwd: root, stdio: 'inherit' },
  );
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
