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
  assert.match(tsx, /<WorkspaceCommandScrollStrip label="Assemble commands">/);
  assert.match(css, /\.ribbon-command-viewport\.workspace-ribbon-viewport\s*\{[^}]*height:\s*100%;/s);
  assert.match(css, /\.workspace-ribbon-viewport\[data-overflow-right="1"\]/);

  const topbar = readFileSync(resolve('src/ui/StudioTopBar.tsx'), 'utf8');
  assert.match(topbar, /Finish <Kbd className="bg-white\/20! border-white\/35! text-white!">⏎<\/Kbd>/);

  const printPanel = readFileSync(resolve('src/viewport/PrintPanel.tsx'), 'utf8');
  assert.match(printPanel, /<span className="whitespace-nowrap">\{d\.summary\.supportVolume\.toFixed\(3\)\} mm³<\/span>/);
});
