import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('TooltipLayer suppresses tooltips on expanded dropdown triggers and variant-mass stays single-line', () => {
  const tsx = readFileSync(resolve('src/ui/Tooltip.tsx'), 'utf8');
  assert.match(tsx, /aria-expanded['"]\)\s*===\s*['"]true['"]/);
  assert.match(tsx, /addEventListener\(['"]pointerdown['"],\s*hide,\s*true\)/);
  const css = readFileSync(resolve('src/ui/variantExplorer.css'), 'utf8');
  assert.match(css, /\.variant-mass\s*\{[^}]*white-space:\s*nowrap;/s);
});
