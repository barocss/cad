import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { StudioErrorBoundary } from '../src/StudioErrorBoundary';

test('StudioErrorBoundary renders children normally and captures thrown errors cleanly (#2877)', () => {
  const okHtml = renderToStaticMarkup(
    React.createElement(StudioErrorBoundary, null, React.createElement('div', null, 'Studio Ready')),
  );
  assert.match(okHtml, /Studio Ready/);

  const errState = StudioErrorBoundary.getDerivedStateFromError(new Error('Unexpected Inspector state'));
  assert.equal(errState.error?.message, 'Unexpected Inspector state');

  let caughtMessage: string | null = null;
  let resetCalls = 0;
  const boundary = new StudioErrorBoundary({
    children: React.createElement('div', null, 'Recovered Studio'),
    onError: err => { caughtMessage = err.message; },
    onReset: () => { resetCalls += 1; },
  });
  boundary.componentDidCatch(errState.error!, { componentStack: '' });
  assert.equal(caughtMessage, 'Unexpected Inspector state');

  boundary.state = errState;
  const fallbackEl = boundary.render() as React.ReactElement<{ children: React.ReactElement[] }>;
  const fallbackHtml = renderToStaticMarkup(fallbackEl);
  assert.match(fallbackHtml, /role="alert"/);
  assert.match(fallbackHtml, /Unexpected Inspector state/);
  assert.match(fallbackHtml, /autosave recovery snapshot/);
  assert.match(fallbackHtml, /Retry workspace/);

  let nextState: { error: Error | null } | null = null;
  boundary.setState = (s => { nextState = s as { error: Error | null }; }) as typeof boundary.setState;
  const actionsRow = fallbackEl.props.children[3] as React.ReactElement<{ children: React.ReactElement<{ onClick: () => void }>[] }>;
  actionsRow.props.children[0].props.onClick();
  assert.equal(resetCalls, 1);
  assert.equal(nextState?.error, null);
});
