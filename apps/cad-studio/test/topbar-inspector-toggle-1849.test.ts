import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { Dock } from '../src/layout/Dock.tsx';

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
