import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('Assemble ribbon compacts spacing and allows command strip scroll without clipping right-side tools', () => {
  const css = readFileSync(resolve('src/ui/workspace-ia.css'), 'utf8');
  assert.match(
    css,
    /\[data-rail-workspace="Assemble"\]\s+\.model-commands\s*\{[^}]*min-width:\s*0;[^}]*overflow-x:\s*auto;/s,
  );
  assert.match(
    css,
    /\[data-rail-workspace="Assemble"\]\s+\.model-command-groups\s*\{[^}]*flex:\s*none;/s,
  );
  const tsx = readFileSync(resolve('src/ui/ModelTools.tsx'), 'utf8');
  assert.doesNotMatch(tsx, /ribbon-variants-btn px-2/);
  assert.doesNotMatch(tsx, /className="model-command justify-start px-2"/);
});
