/**
 * Regression tests for `@barocss/cad-react` (#3795, #3796):
 * - #3795: `useCadSelection` keeps `setSelection` updaters pure and fires `onChange` once post-commit
 *   (React.StrictMode-safe, skips initial mount, zero render-phase cross-component setState warnings).
 * - #3796: `triggerCadExportDownload` removes the temporary `<a>` immediately and defers
 *   `URL.revokeObjectURL` asynchronously so browsers begin reading Blob URLs reliably.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadSource } from './compile.mjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;

function mount(t) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  t.after(async () => {
    await React.act(async () => root.unmount());
    container.remove();
  });
  return {
    container,
    render: el => React.act(async () => root.render(el)),
  };
}

test('useCadSelection fires onChange exactly once per change post-commit in React.StrictMode (#3795)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const { useCadSelection } = sdk;

  const consoleErrors = [];
  const origError = console.error;
  console.error = (...args) => {
    consoleErrors.push(args.map(String).join(' '));
  };
  t.after(() => { console.error = origError; });

  const onChangeCalls = [];
  let selApi = null;
  let parentObservedCount = 0;

  function Child({ onChange }) {
    selApi = useCadSelection({
      mode: 'single',
      initial: [{ kind: 'body', id: 'b0' }],
      onChange,
    });
    return h('div', null, `sel:${selApi.selection.length}`);
  }

  function Parent() {
    const [count, setCount] = React.useState(0);
    parentObservedCount = count;
    const handleChange = React.useCallback(next => {
      onChangeCalls.push(next.map(i => `${i.kind}:${i.id}`));
      // Updating parent state inside onChange must NEVER trigger React's render-phase warning!
      setCount(c => c + 1);
    }, []);
    return h(Child, { onChange: handleChange });
  }

  const host = mount(t);
  await host.render(h(React.StrictMode, null, h(Parent)));

  // Initial mount under StrictMode (double-invoked effect) must NOT fire onChange
  assert.equal(onChangeCalls.length, 0, 'initial mount must not fire onChange even under StrictMode');
  assert.equal(parentObservedCount, 0);

  // Select a face -> fires exactly ONCE (not twice under StrictMode!)
  await React.act(async () => {
    selApi.select({ kind: 'face', id: 'f1', bodyId: 'b0' });
  });
  assert.equal(onChangeCalls.length, 1);
  assert.deepEqual(onChangeCalls[0], ['face:f1']);
  assert.equal(parentObservedCount, 1);

  // Selecting the exact same face again is a no-op -> 0 additional calls
  await React.act(async () => {
    selApi.select({ kind: 'face', id: 'f1', bodyId: 'b0' });
  });
  assert.equal(onChangeCalls.length, 1);

  // Toggle deselects -> fires exactly ONCE
  await React.act(async () => {
    selApi.toggle({ kind: 'face', id: 'f1', bodyId: 'b0' });
  });
  assert.equal(onChangeCalls.length, 2);
  assert.deepEqual(onChangeCalls[1], []);

  // Replace -> fires exactly ONCE
  await React.act(async () => {
    selApi.replace([{ kind: 'edge', id: 'e1' }, { kind: 'edge', id: 'e2' }]);
  });
  assert.equal(onChangeCalls.length, 3);
  assert.deepEqual(onChangeCalls[2], ['edge:e1', 'edge:e2']);

  // Deselect one edge -> fires exactly ONCE
  await React.act(async () => {
    selApi.deselect('edge', 'e1');
  });
  assert.equal(onChangeCalls.length, 4);
  assert.deepEqual(onChangeCalls[3], ['edge:e2']);

  // Clear -> fires exactly ONCE
  await React.act(async () => {
    selApi.clear();
  });
  assert.equal(onChangeCalls.length, 5);
  assert.deepEqual(onChangeCalls[4], []);

  // Zero React render-phase state update warnings
  const renderWarnings = consoleErrors.filter(msg => /Cannot update a component|while rendering/i.test(msg));
  assert.deepEqual(renderWarnings, [], `unexpected React warnings: ${renderWarnings.join(' | ')}`);
});

test('triggerCadExportDownload removes anchor synchronously and defers URL.revokeObjectURL asynchronously (#3796)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const { triggerCadExportDownload } = sdk;

  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const origSetTimeout = globalThis.setTimeout;

  const created = [];
  const revoked = [];
  const scheduledTimers = [];

  URL.createObjectURL = blob => {
    const href = `blob:mock-${created.length}`;
    created.push({ href, size: blob.size, type: blob.type });
    return href;
  };
  URL.revokeObjectURL = href => {
    revoked.push(href);
  };
  globalThis.setTimeout = (fn, delay) => {
    scheduledTimers.push({ fn, delay });
    return { unref() {} };
  };
  t.after(() => {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    globalThis.setTimeout = origSetTimeout;
  });

  const artifact = {
    format: 'step',
    filename: 'bracket.step',
    mimeType: 'application/step',
    data: 'ISO-10303-21;END-ISO-10303-21;',
    byteLength: 30,
    generatedAt: Date.now(),
  };

  const beforeAnchors = document.body.querySelectorAll('a').length;
  const ok = triggerCadExportDownload(artifact);
  assert.equal(ok, true);
  assert.equal(created.length, 1);

  // Temporary <a> element must be removed immediately from the DOM
  assert.equal(document.body.querySelectorAll('a').length, beforeAnchors);

  // URL.revokeObjectURL must NOT have fired synchronously before the browser starts reading the Blob!
  assert.equal(revoked.length, 0, 'revokeObjectURL must not run synchronously on the same turn as anchor.click()');
  const revokeTimers = scheduledTimers.filter(entry => entry.delay >= 1000);
  assert.equal(revokeTimers.length, 1, `expected 1 deferred revoke timer (>= 1000ms), got ${revokeTimers.length}`);

  // When the deferred timer fires, URL.revokeObjectURL releases the exact href
  revokeTimers[0].fn();
  assert.deepEqual(revoked, [created[0].href]);

  // Error path: if anchor.click() throws, anchor is still removed and URL is revoked immediately (zero leak)
  const origCreateEl = document.createElement.bind(document);
  document.createElement = tag => {
    const el = origCreateEl(tag);
    if (tag === 'a') {
      el.click = () => { throw new Error('click blocked'); };
    }
    return el;
  };
  t.after(() => { document.createElement = origCreateEl; });

  assert.throws(() => triggerCadExportDownload(artifact), /click blocked/);
  assert.equal(document.body.querySelectorAll('a').length, beforeAnchors, 'anchor must still be removed on click error');
  assert.equal(revoked.length, 2, 'URL must be revoked immediately when click throws');
  assert.equal(revoked[1], created[1].href);
});
