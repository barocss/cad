import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { parseParallelArgs, runParallelTasks } from './ci-parallel.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

test('#2984 parseParallelArgs parses concurrency and labeled tasks', () => {
  const parsed = parseParallelArgs(['--concurrency=3', 'a::echo a', 'b::echo b']);
  assert.equal(parsed.concurrency, 2); // capped at task count
  assert.deepEqual(parsed.tasks, [
    { label: 'a', command: 'echo a' },
    { label: 'b', command: 'echo b' },
  ]);
});

test('parseParallelArgs supports --only filtering and rejects unknown task labels', () => {
  const filtered = parseParallelArgs(['--concurrency=4', '--only=a,c', 'a::echo a', 'b::echo b', 'c::echo c']);
  assert.equal(filtered.concurrency, 2);
  assert.deepEqual(filtered.tasks, [
    { label: 'a', command: 'echo a' },
    { label: 'c', command: 'echo c' },
  ]);

  const all = parseParallelArgs(['--concurrency=4', '--only=all', 'a::echo a', 'b::echo b']);
  assert.equal(all.tasks.length, 2);

  assert.throws(
    () => parseParallelArgs(['--only=missing', 'a::echo a']),
    /unknown task label "missing"/,
  );
});

test('#2984 runParallelTasks runs tasks concurrently and captures failures', async () => {
  const results = await runParallelTasks(
    [
      { label: 'ok', command: `${process.execPath} -e "process.exit(0)"` },
      { label: 'fail', command: `${process.execPath} -e "console.error('boom'); process.exit(2)"` },
    ],
    2,
  );
  assert.equal(results[0].code, 0);
  assert.equal(results[1].code, 2);
  assert.match(results[1].output, /boom/);
});

test('#2984 cad-projection --exclude-group=heavy and --group=heavy partition 100% of projection tests with zero overlap', () => {
  const projScript = resolve(REPO_ROOT, 'packages/barocss-cad-projection/scripts/test.mjs');
  const list = args => {
    const res = spawnSync(process.execPath, [projScript, '--list', ...args], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim().split('\n').filter(Boolean);
  };

  const all = list([]);
  const light = list(['--exclude-group=heavy']);
  const heavy = list(['--group=heavy']);

  assert.ok(all.length > 100, `expected > 100 projection tests, got ${all.length}`);
  assert.equal(heavy.length, 8, `expected 8 heavy assembly tests, got ${heavy.length}`);
  assert.equal(light.length + heavy.length, all.length, 'light + heavy must equal total test count');

  const lightSet = new Set(light);
  for (const h of heavy) {
    assert.ok(!lightSet.has(h), `heavy test ${h} must not appear in --exclude-group=heavy`);
  }
  assert.deepEqual([...light, ...heavy].sort(), [...all].sort());

  // Verify sharding also partitions 100% of light tests cleanly
  const shard1 = list(['--exclude-group=heavy', '--shard=1/2']);
  const shard2 = list(['--exclude-group=heavy', '--shard=2/2']);
  assert.deepEqual([...shard1, ...shard2].sort(), [...light].sort());
});
