// Run from apps/cad-studio with PW_DIR, CHROME and APPEARANCE_WINDOW_FROZEN=1.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';
import { appearanceAssembly } from './fixtures/appearance-assembly.mjs';

const f = await createFlow({ name: 'appearance-window', envFrozen: 'APPEARANCE_WINDOW_FROZEN',
  output: process.argv[2], qualification: 'APPEARANCE_WINDOW', studioOriginOnly: true });
await f.run(async () => {
  const fixture = join(f.output, 'contacts.bcad');
  await writeFile(fixture, JSON.stringify(appearanceAssembly()));
  await f.newPage();
  await f.openFile(fixture, 2);
  const p = f.page;
  await p.waitForFunction(() => window.__studioInstanceBounds?.().length === 3);
  const appearance = p.getByRole('group', { name: 'Appearance (this occurrence)', exact: true });
  const rows = appearance.locator('[aria-label^="Look of "]');
  const toggle = appearance.getByRole('button', { name: 'Details', exact: true });
  const pick = id => p.locator(`[data-browser-instance-path="${id}"]`).click();

  await pick('small');
  await rows.nth(2).waitFor();
  assert.equal(await rows.count(), 3);
  assert.equal(await rows.locator('button.swatch').count(), 30);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await pick('large');
  const first = appearance.locator('[data-body-key="b1"]').first();
  await first.waitFor();
  const list = first.locator('..');
  const toEnd = el => { el.scrollTop = el.scrollHeight; };
  const toStart = el => { el.scrollTop = 0; };
  await toggle.focus();
  await p.keyboard.press('Shift+Tab');
  assert.equal(await p.evaluate(() => document.activeElement.closest('[data-body-key]')?.dataset.bodyKey), 'b255');
  await list.evaluate(toStart);
  const firstMaterial = first.locator('select');
  await firstMaterial.focus();
  const targetRow = appearance.locator('[data-body-key="b253"]').first();
  await targetRow.waitFor({ state: 'detached' });
  await list.evaluate(toEnd);
  await targetRow.waitFor();
  assert.ok(await rows.count() < 20);
  assert.equal(await firstMaterial.evaluate(el => el === document.activeElement), true);
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement.closest('[data-body-key]')?.dataset.bodyKey), 'b3');
  await list.evaluate(toEnd);
  await targetRow.waitFor();

  // Chrome keeps the desktop viewport. The dock switches to its narrower desktop width at 1280 px.
  const width = await list.evaluate(el => el.clientWidth);
  await p.setViewportSize({ width: 1200, height: 1000 });
  await p.waitForFunction(w => document.querySelector('[data-body-key]')?.parentElement.clientWidth < w, width);
  await list.evaluate(toEnd);
  await targetRow.scrollIntoViewIfNeeded();
  const layout = await list.evaluate(el => ({
    width: el.clientWidth, content: el.scrollWidth,
    swatchLines: new Set([...el.querySelector('[role="group"] .swatches').children].map(b => b.offsetTop)).size,
    heights: [...new Set([...el.querySelectorAll(':scope > [data-body-key]')].map(row => row.offsetHeight))],
  }));
  assert.ok(layout.content <= layout.width + 1);
  assert.ok(layout.swatchLines > 1, 'colour buttons wrap');
  assert.ok(layout.heights.length > 1, 'mounted rows have different heights');

  const original = await f.doc();
  let previous = original;
  const same = async expected => {
    await f.changed(previous);
    previous = await f.doc();
    assert.deepEqual(previous, expected);
  };
  const expected = structuredClone(original);
  const target = expected.instances.find(i => i.id === 'large');
  assert.equal(target.doc.bodies.b255.name, target.doc.bodies.b253.name);
  await targetRow.getByRole('button', { name: /Colour #4a90d9$/ }).click();
  target.looks = { b253: { color: '#4a90d9' } };
  await same(expected);
  await targetRow.locator('select').selectOption('steel');
  target.looks.b253.material = 'steel';
  await same(expected);
  const both = structuredClone(expected);
  await targetRow.getByRole('button', { name: /Reset .*colour to the definition/ }).click();
  delete target.looks.b253.color;
  await same(expected);
  await targetRow.getByRole('button', { name: /Reset .*material to the definition/ }).click();
  await same(original);
  await f.undo();
  await same(expected);
  await f.undo();
  await same(both);

  await toggle.click();
  const details = appearance.locator('[aria-label^="Details of "]');
  const detailList = details.first().locator('../..');
  await detailList.evaluate(toEnd);
  const detail = detailList.locator('[data-body-key="b253"]');
  await detail.waitFor();
  assert.ok(await details.count() < 20);
  await detail.getByRole('checkbox', { name: /Ghost$/ }).check();
  target.looks.b253 = { ...both.instances.find(i => i.id === 'large').looks.b253, ghost: true };
  await same(expected);
  await f.undo();
  await same(both);
  await toggle.click();
  assert.equal(await details.count(), 0);
  await list.evaluate(toStart);
  await first.waitFor();
  await list.evaluate(toEnd);
  await targetRow.waitFor();
  assert.equal(await targetRow.locator('select').inputValue(), 'steel');
  await targetRow.scrollIntoViewIfNeeded();
  await p.screenshot({ path: join(f.output, 'scrolled-edit.png') });
  f.report.observations.push({ target: 'large/b253', layout });
});
