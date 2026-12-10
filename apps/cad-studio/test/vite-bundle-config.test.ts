import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

test('apps/cad-studio vite.config.ts preserves vendor/gpu codeSplitting groups and lean HTML modulePreload (#2892)', () => {
  const src = readFileSync(resolve(import.meta.dirname, '..', 'vite.config.ts'), 'utf8');
  for (const group of ['vendor-react', 'vendor-radix', 'vendor-ai', 'vendor-icons', 'vendor-zod', 'cad-gpu']) {
    assert.ok(src.includes(`name: '${group}'`), `expected Rolldown codeSplitting group ${group}`);
  }
  assert.match(src, /modulePreload:\s*\{/);
  assert.match(src, /resolveDependencies:/);
  assert.match(src, /MODULE_LEVEL_DIRECTIVE/);
});
