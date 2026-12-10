import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '../../..');
const require = createRequire(import.meta.url);

async function loadHarness(t) {
  const temp = await mkdtemp(join(tmpdir(), 'cad-viewer-error-boundary-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outfile = join(temp, 'boundary.cjs');
  await build({
    stdin: {
      contents: `
        export { default as React } from 'react';
        export { renderToStaticMarkup } from 'react-dom/server';
        export { ViewerErrorBoundary } from './apps/cad-viewer/src/ViewerErrorBoundary.tsx';
      `,
      resolveDir: root,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    outfile,
  });
  return require(outfile);
}

test('ViewerErrorBoundary renders children normally and captures thrown errors cleanly (#2874)', async t => {
  const { React, renderToStaticMarkup, ViewerErrorBoundary } = await loadHarness(t);

  const okHtml = renderToStaticMarkup(
    React.createElement(ViewerErrorBoundary, null, React.createElement('div', null, 'Viewer Ready')),
  );
  assert.match(okHtml, /Viewer Ready/);

  const errState = ViewerErrorBoundary.getDerivedStateFromError(new Error('Malformed STEP header'));
  assert.equal(errState.error?.message, 'Malformed STEP header');

  let caughtMessage = null;
  let resetCalls = 0;
  const boundary = new ViewerErrorBoundary({
    children: React.createElement('div', null, 'Recovered Viewer'),
    onError: err => { caughtMessage = err.message; },
    onReset: () => { resetCalls += 1; },
  });
  boundary.componentDidCatch(errState.error, { componentStack: '' });
  assert.equal(caughtMessage, 'Malformed STEP header');

  boundary.state = errState;
  const fallbackEl = boundary.render();
  const fallbackHtml = renderToStaticMarkup(fallbackEl);
  assert.match(fallbackHtml, /role="alert"/);
  assert.match(fallbackHtml, /Malformed STEP header/);
  assert.match(fallbackHtml, /Reload viewer/);

  let nextState = null;
  boundary.setState = s => { nextState = s; };
  const buttons = fallbackEl.props.children[2].props.children;
  buttons[0].props.onClick();
  assert.equal(resetCalls, 1);
  assert.equal(nextState?.error, null);
});
