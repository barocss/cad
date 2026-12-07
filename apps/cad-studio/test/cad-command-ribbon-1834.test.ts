import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { ChatColumn } from '../src/layout/ChatColumn.tsx';

test('#1834 ChatColumn hides collapsed 44px strip when hideCollapsedStrip=true and renders full split pane when open', () => {
  const closedHidden = renderToStaticMarkup(createElement(ChatColumn, {
    side: 'right',
    hideCollapsedStrip: true,
    open: false,
    width: 360,
    onOpen() {},
    onWidth() {},
    openProposals: 0,
    decided: 0,
    decidedShown: false,
    onShowDecided() {},
    proposals: null,
    content: createElement('div', null, 'AI Chat Body'),
  }));
  assert.equal(closedHidden, '', 'Closed ChatColumn with hideCollapsedStrip must not occupy a 44px right strip');

  const opened = renderToStaticMarkup(createElement(ChatColumn, {
    side: 'right',
    hideCollapsedStrip: true,
    open: true,
    width: 360,
    onOpen() {},
    onWidth() {},
    openProposals: 0,
    decided: 0,
    decidedShown: false,
    onShowDecided() {},
    proposals: null,
    content: createElement('div', null, 'AI Chat Body'),
  }));
  assert.match(opened, /chat-col chat-col-right open/);
  assert.match(opened, /AI Chat Body/);

  // Legacy default preserves collapsed Open chat strip when hideCollapsedStrip is omitted
  const legacyClosed = renderToStaticMarkup(createElement(ChatColumn, {
    side: 'left',
    open: false,
    width: 360,
    onOpen() {},
    onWidth() {},
    openProposals: 0,
    decided: 0,
    decidedShown: false,
    onShowDecided() {},
    proposals: null,
    content: createElement('div', null, 'AI Chat Body'),
  }));
  assert.match(legacyClosed, /aria-label="Open chat"/);
});
