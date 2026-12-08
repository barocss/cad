import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { Dock } from '../src/layout/Dock.tsx';

test('#1988 StudioTopBar inspector toggle stays neutral (no permanent yellow accent) when dock is open', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/ui/StudioTopBar.tsx'), 'utf8');
  const idx = src.indexOf('className="inspector-nav-btn"');
  assert.ok(idx >= 0, 'inspector-nav-btn must exist in StudioTopBar.tsx');
  const snippet = src.slice(idx, idx + 320);
  assert.match(snippet, /state="idle"/, 'inspector toggle must use neutral idle state instead of permanent yellow accent');
  assert.match(snippet, /aria-pressed=\{inspector\.open\}/, 'inspector toggle keeps aria-pressed state');
  assert.match(snippet, /aria-label=\{inspector\.open \? 'Close the dock' : 'Open the dock'\}/);
});

test('#1849 Dock with hideStrip eliminates the wasted 44px .dock-strip column and anchors sheet flush to chat edge', () => {
  const closedHtml = renderToStaticMarkup(
    createElement(
      Dock,
      { width: 300, docked: false, sheet: false, sheetRightOffset: 360, hideStrip: true, onSheet: () => {} },
      createElement('div', null, 'Inspector content'),
    ),
  );
  assert.equal(closedHtml, '', 'closed sheet with hideStrip=true must render zero DOM (no 44px .dock-strip)');

  const openHtml = renderToStaticMarkup(
    createElement(
      Dock,
      { width: 300, docked: false, sheet: true, sheetRightOffset: 360, hideStrip: true, onSheet: () => {} },
      createElement('div', null, 'Inspector content'),
    ),
  );
  assert.doesNotMatch(openHtml, /dock-strip/, 'must not render .dock-strip when hideStrip=true');
  assert.match(openHtml, /class="dock sheet"/);
  assert.match(openHtml, /right:360px/, 'sheet must sit flush at right:360px (not 360+44=404px)');

  const collapsedDockedHtml = renderToStaticMarkup(
    createElement(
      Dock,
      { width: 300, docked: true, collapsed: true, sheet: false, hideStrip: true, onSheet: () => {} },
      createElement('div', null, 'Inspector content'),
    ),
  );
  assert.equal(collapsedDockedHtml, '', 'collapsed docked inspector must reclaim the full 300px column');
});
