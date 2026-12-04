import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';
import { offsetPerpendicularCylinders } from '../../../packages/barocss-cad/scripts/rb/oracle-cylinder-pair.mjs';

const offset = Number(process.argv[3] ?? '0');
assert.ok([0, 1, -1].includes(offset));
const body = node => ({ node, side: 'solid' });
const stock = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nextId: 6, nodes: [
  { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
  { id: 'n1', kind: 'extrude', sketch: 0, from: -15, height: 30 },
  { id: 'n2', kind: 'sketch', profile: 'circle', center: [offset, 0], radius: 3 },
  { id: 'n3', kind: 'extrude', sketch: 2, from: -30, height: 60 },
  { id: 'n4', kind: 'rotate', parent: body(3), axis: 'x', angle: 90, pivot: [0, 0, 0] },
  { id: 'n5', kind: 'difference', parent: body(1), tool: body(4) },
], outputs: { b5: body(5) } };
const stockVolume = 30 * Math.PI * 12 ** 2 - offsetPerpendicularCylinders(12, 3, offset);
const volume = t => stockVolume - (27 * Math.PI * (12 - t) ** 2 - offsetPerpendicularCylinders(12 - t, 4, offset));
const f = await createFlow({
  name: 'shell-cross-bore', envFrozen: 'SHELL_CROSS_FROZEN', output: process.argv[2], headless: false,
  studioOriginOnly: true, qualification: 'Shell a cross-drilled cylinder and retain the transverse passage after editing.',
  initialFiles: ['apps/cad-studio/test/shell-cross-bore-browser.mjs'],
  extraFrozen: ['packages/barocss-cad/src/blend/cross-bore-shell.ts', 'packages/barocss-cad/src/blend/per-face-shell.ts',
    'packages/barocss-cad/scripts/rb/oracle-cylinder-pair.mjs'],
});
const button = name => f.page.getByRole('button', { name, exact: true }).first();
const frame = () => f.page.getByTitle('Frame all (F)', { exact: true }).click();
async function measure(label, expected) {
  await f.ready();
  const { bodies } = await f.bodies();
  assert.equal(bodies.length, 1);
  assert.ok(Math.abs(bodies[0].volume - expected) < 1e-6, label + ': ' + bodies[0].volume);
  f.report.observations.push({ label, expected, volume: bodies[0].volume });
}
async function startShell() {
  await button('Top').click();
  await frame();
  await f.worldClick([5, 4, 15]);
  await f.page.waitForFunction(() => window.__studioSelection?.selection?.faces.length === 1);
  await button('Iso').click();
  await f.page.evaluate(() => document.activeElement?.blur());
  await f.command('Shell');
  const hud = f.page.getByRole('dialog', { name: 'Shell', exact: true });
  await hud.getByLabel('Wall thickness', { exact: true }).selectOption('per-face');
  for (const [name, t] of [['bottom', 3], ['n1.side0', 2], ['n3.side0', 1]]) {
    const field = hud.getByLabel(name + ' wall', { exact: true });
    await field.fill(String(t));
    await field.blur();
  }
  await hud.locator('.status').getByText('preview', { exact: true }).waitFor();
  return hud;
}
function verify(doc, t) {
  assert.deepEqual(doc.nodes.slice(0, 6), stock.nodes);
  const node = doc.nodes[6];
  assert.equal(node.kind, 'shell-walls');
  assert.deepEqual(node.parent, body(5));
  assert.deepEqual(node.open, ['n1.top']);
  assert.deepEqual(node.walls, { 'n1.side0': t, 'n1.bottom': 3, 'n3.side0': 1 });
  assert.deepEqual(Object.keys(node.sigs).sort(), ['n1.bottom', 'n1.side0', 'n1.top', 'n3.side0']);
}
await f.run(async () => {
  await f.newPage();
  await f.openFile({ name: 'cross-drilled.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(stock)) }, 6);
  await measure('stock', stockVolume);
  await button('Iso').click();
  await frame();
  await f.snapshot('00-stock');
  const filter = button('Selection filter');
  for (let i = 0; i < 6 && !(await filter.innerText()).includes('Faces'); i++) await filter.click();
  const preview = await startShell();
  await f.snapshot('01-preview');
  await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
  await f.same(stock);
  await measure('cancel', stockVolume);
  await button('Top').click();
  await frame();
  await f.page.keyboard.press('Escape');
  const hud = await startShell();
  await hud.getByRole('button', { name: 'Apply', exact: true }).click();
  await f.changed(stock);
  const applied = await f.doc();
  verify(applied, 2);
  await measure('apply', volume(2));
  await f.openFeatureEditor(6);
  const wall = f.editor().getByLabel('n1.side0 wall', { exact: true });
  await wall.fill(String(8 - Math.abs(offset)));
  await f.editor().getByRole('button', { name: 'Apply', exact: true }).click();
  const error = f.editor().locator('.hud-error');
  await error.waitFor();
  await error.getByText('Kernel detail', { exact: true }).click();
  assert.match(await error.innerText(), /n3\.side0/);
  await f.same(applied);
  await measure('contact refused', volume(2));
  await f.snapshot('02-contact');
  await wall.fill('3');
  await f.applyEditor(applied, '03-edited');
  const edited = await f.doc();
  verify(edited, 3);
  await measure('edit', volume(3));
  await f.undo(); await f.same(applied); await measure('undo', volume(2));
  await f.redo(); await f.same(edited); await measure('redo', volume(3));
  const saved = await f.save('cross-bore');
  await f.freshOpen(saved.file, edited, '04-open');
  verify(await f.doc(), 3);
  await measure('fresh open', volume(3));
  await button('Iso').click(); await frame();
  await f.page.evaluate(() => window.__studioSetSection({ mode: 'plane', planes: [{ normal: [0, 1, 0], offset: 0 }] }));
  await f.page.waitForFunction(() => window.__studioSection?.()?.mode === 'plane');
  await f.openFeatureEditor(6);
  await f.snapshot('05-reopened-section');
});
