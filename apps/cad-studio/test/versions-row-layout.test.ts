import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('VersionsPanel renders each version row in two lines so names do not truncate behind action buttons', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/storage/VersionsPanel.tsx'), 'utf8');
  assert.match(src, /aria-label="Versions"[\s\S]*flex-col gap-1/);
  assert.match(src, /break-words font-medium/);
});
