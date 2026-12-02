import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';

test('flow-helper Save decoder unit and integration suite passes for JSON and BCADPACK', () => {
  const result = spawnSync(
    process.execPath,
    ['--test', join(import.meta.dirname, 'flow-save.test.mjs')],
    { encoding: 'utf8', cwd: join(import.meta.dirname, '..') },
  );
  assert.equal(result.status, 0, `${result.stdout ?? ''}\n${result.stderr ?? ''}`);
});
