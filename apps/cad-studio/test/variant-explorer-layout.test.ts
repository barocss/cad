import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('Variants Explorer scrubber clears Design ribbon chrome and uses accent-ink contrast', () => {
  const css = readFileSync(resolve('src/ui/variantExplorer.css'), 'utf8');
  assert.match(css, /\.variant-scrubber\s*\{[^}]*top:\s*calc\(var\(--chrome-top,\s*80px\)\s*\+\s*12px\)/s);
  assert.match(css, /\.variant-card-top\s*\{[^}]*flex-wrap:\s*wrap/s);
  assert.doesNotMatch(css, /\.variant-btn-primary\s*\{[^}]*color:\s*#fff/s);
  assert.doesNotMatch(css, /\.variant-thumb-badge\s*\{[^}]*color:\s*#fff/s);
  const tsx = readFileSync(resolve('src/ui/VariantExplorerOverlay.tsx'), 'utf8');
  assert.match(tsx, /Δ \{formatVolumeDelta\(candidate\.volumeDeltaMm3\)\}/);
});
