import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';

const f = await createFlow({
  name: 'model-tree-virtualization', output: process.argv[2], envFrozen: 'MODEL_TREE_FROZEN',
  initialFiles: ['apps/cad-studio/test/model-tree-virtualization-browser.mjs'],
  requiredFrozen: ['apps/cad-studio/src/ui/modelTree/ModelTree.tsx'],
  studioOriginOnly: true,
  qualification: 'Virtualized Studio model tree navigation, reveal, inline rename and nested occurrences.',
  inspectorSource: `
    import { emptyDoc, rectanglePart, withNode } from '@barocss/cad-model/doc';
    let doc = emptyDoc();
    for (let i = 0; i < 100; i++) {
      const x = (i % 10) * 8, y = Math.floor(i / 10) * 8, sketch = doc.nodes.length;
      doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [x,y], max: [x+3,y+3] });
      doc = withNode(doc, { kind: 'extrude', sketch, height: 2 });
    }
    const part = (id, document) => ({ id, name: id, doc: document, position: [0,0,0], rotation: [0,0,0] });
    const sub = { ...emptyDoc(), instances: [part('leaf', rectanglePart(3,3,3))] };
    console.log(JSON.stringify({ ...doc, instances: [part('sub', sub)] }));
  `,
});

await f.run(async () => {
  const seed = await f.inspect('fixture', {});
  await f.newPage();
  await f.page.locator('input[aria-label="Model file"]').setInputFiles({
    name: 'tree-virtual.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(seed)),
  });
  await f.same(seed);
  const open = f.page.getByRole('button', { name: 'Open Tree', exact: true });
  if (await open.count()) await open.click();
  const tree = f.page.getByRole('tree', { name: 'Model tree', exact: true });
  await tree.waitFor();
  const scroller = f.page.locator('.left-nav-scroll');
  const key = (value) => tree.locator(`[data-tree-key="${value}"]`);
  const waitFocus = value => f.page.waitForFunction(expected =>
    document.activeElement?.closest('[data-tree-key]')?.dataset.treeKey === expected, value);
  const scroll = async bottom => {
    await scroller.evaluate((el, bottom) => { el.scrollTop = bottom ? el.scrollHeight : 0; }, bottom);
  };
  const first = tree.locator('[data-browser-body-key]').first();
  await first.click();
  const firstKey = 'body:' + await first.getAttribute('data-browser-body-key');
  const count = Number(await tree.getAttribute('data-virtual-total'));
  assert.ok(count >= 105);
  const selection = await f.page.evaluate(() => window.__studioSelection);
  const bounded = async () => {
    const mounted = await tree.getByRole('treeitem').count();
    assert.ok(mounted > 0 && mounted < 70, `mounted ${mounted} of ${count}`);
    return mounted;
  };
  const topMounted = await bounded();
  await first.press('End');
  await waitFocus('head:canvases');
  assert.equal(await key(firstKey).count(), 0);
  const endMounted = await bounded();
  await f.page.keyboard.press('Home');
  await waitFocus('head:bodies');
  await f.page.keyboard.press('ArrowRight');
  await waitFocus(firstKey);
  assert.deepEqual(await f.page.evaluate(() => window.__studioSelection), selection);

  // Resolve the actual selected body after it has left the DOM.
  await scroll(true);
  await key(firstKey).waitFor({ state: 'detached' });
  await f.page.getByRole('button', { name: 'Show selection in Tree', exact: true }).click();
  await waitFocus(firstKey);
  await f.snapshot('revealed-first-body');

  // A scroll must preserve both the rename draft and the actual input element.
  await key(firstKey).locator('[data-browser-body-key]').dblclick();
  const editor = tree.getByRole('textbox', { name: 'Body name', exact: true });
  await editor.fill('temporary draft');
  await scroll(true);
  await key('instance:sub').waitFor();
  assert.equal(await editor.inputValue(), 'temporary draft');
  assert.equal(await editor.evaluate(el => document.activeElement === el), true);
  await editor.press('Escape');
  await editor.waitFor({ state: 'detached' });
  assert.deepEqual(await f.doc(), seed);

  await scroll(true);
  const sub = key('instance:sub').locator('[data-browser-instance-path]');
  await sub.focus();
  await sub.press('ArrowRight');
  await key('instance:sub/leaf').waitFor();
  await sub.press('ArrowRight');
  await waitFocus('instance:sub/leaf');
  await key('instance:sub/leaf').locator('[data-browser-instance-path]').click();
  await f.page.keyboard.press('ArrowLeft');
  await waitFocus('instance:sub');
  await f.page.keyboard.press('ArrowLeft');
  await key('instance:sub/leaf').waitFor({ state: 'detached' });
  await scroll(false);
  await key('instance:sub').waitFor({ state: 'detached' });
  await f.page.getByRole('button', { name: 'Show selection in Tree', exact: true }).click();
  await waitFocus('instance:sub/leaf');
  assert.equal(await key('instance:sub').getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await f.doc(), seed);
  assert.deepEqual(f.report.downloads, []);
  f.report.observations.push({ count, topMounted, endMounted });
  await f.snapshot('revealed-nested-occurrence');
});
