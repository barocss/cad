// Runs @barocss/cad tests (test/*.test.mjs) with optional filename filters, forwarded flags, and TEST_CONCURRENCY=n.
// Builds dist via scripts/tool.mjs build:fast automatically when dist/index.js is missing or BUILD_FAST=1.
//   pnpm --filter @barocss/cad test [name ...]
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..'), dir = join(root, 'test');
const rawArgs = process.argv.slice(2);
const flags = rawArgs.filter(arg => arg.startsWith('-'));
const only = rawArgs.filter(arg => !arg.startsWith('-'));
const tests = readdirSync(dir)
  .filter(name => name.endsWith('.test.mjs') && (!only.length || only.some(filter => name.includes(filter))))
  .sort();
if (!tests.length) {
  process.stderr.write(`no test file matches ${only.join(', ')}\n`);
  process.exit(1);
}
if (process.env.BUILD_FAST === '1' || !existsSync(join(root, 'dist/index.js'))) {
  execFileSync(process.execPath, [join(root, 'scripts/tool.mjs'), 'build:fast'], { stdio: 'inherit', cwd: root });
}
const args = [
  '--test',
  ...(process.env.TEST_CONCURRENCY && !flags.some(flag => flag.startsWith('--test-concurrency')) ? [`--test-concurrency=${process.env.TEST_CONCURRENCY}`] : []),
  ...flags,
  ...tests.map(name => join(dir, name)),
];
const result = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: root });
process.exit(result.status ?? 1);
