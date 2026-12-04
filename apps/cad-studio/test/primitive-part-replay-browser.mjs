import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';
const presetKey = 'barocss:cad:box-presets:v1';
const f = await createFlow({
  name: 'primitive-part-replay', envFrozen: 'PRIMITIVE_REPLAY_FROZEN', output: process.argv[2], headless: false,
  studioOriginOnly: true,
  initialFiles: ['apps/cad-studio/test/primitive-part-replay-browser.mjs', 'packages/barocss-cad-model/src/app/editCommand.ts'],
  qualification: 'Closed Box preview and exact Torus replay beside an independent authored body.',
  limits: ['Native Studio only: one Box, one schema-3 Torus, exact volume, identity and re-edit after a cold Open.'],
  inspectorSource: `
    import { readFileSync } from 'node:fs';
    import { evaluateCadPart, checkBrep, brepMassProperties } from '@barocss/cad';
    import { toPartDocument } from '@barocss/cad-model/engine/part';
    const doc = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(evaluateCadPart(toPartDocument(doc)).outputs.map(({id, brep}) => ({
      id, valid: checkBrep(brep,{strict:true}).valid, volume: brepMassProperties(brep, 1).volume,
      topology: [brep.faces.length, brep.edges.length, brep.vertices.length],
      closed: brep.shells.map(s=>s.closed), vertices: brep.vertices.map(v=>v.point)
    }))));`,

});
const original = {
  nextId: 2, outputs: { b1: { side: 'solid', node: 1 } },
  nodes: [
    { id: 'n0', plane: { xAxis: [1, 0, 0], normal: [0, -1, 0], origin: [0, 0, 2] },
      radius: 5, center: [20, 5], profile: 'circle', kind: 'sketch' },
    { made: { values: { z: 2, y: 0, x: 0, r: 5, R: 20 }, command: 'torus' },
      id: 'n1', angle: 360, axis: 'y', sketch: 0, kind: 'revolve' },
  ],
  parameters: {}, units: 'mm', schema: 3, format: 'barocss-cad-model',
};
const handles = () => f.page.locator('g.gizmo-handle').evaluateAll(g => g.map(x => x.getAttribute('data-handle')));
const radiusHandle = () => f.page.locator('g.gizmo-handle[data-handle="r"]');
const hud = () => f.page.getByRole('dialog', { name: 'Edit Torus', exact: true });
const status = value => f.page.waitForFunction(value => document.querySelector('.hud .status')?.textContent?.trim() === value, value);
let box;
async function verify(label, radius, width = 20) {
  const doc = await f.doc(), { bodies } = await f.bodies();
  assert.equal(doc.nodes[1].made.values.r, radius);
  assert.equal(doc.nodes[0].radius, radius);
  assert.equal(doc.nodes[1].angle, 360);
  assert.deepEqual(bodies.map(b => b.key).sort(), ['b1', 'b3']);
  if (width === 20) assert.deepEqual(doc.nodes.slice(2), box.nodes.slice(2));
  assert.deepEqual(doc.outputs, box.outputs);
  const rows = await f.inspect(label, doc);
  assert.deepEqual(rows.map(r => r.id).sort(), ['n1', 'n3']);
  for (const row of rows) {
    assert.ok(row.valid);
    assert.deepEqual(row.closed, [true]);
  }
  const stock = rows.find(r => r.id === 'n3');
  assert.deepEqual(stock.topology, [6, 12, 8]);
  assert.equal(Math.round(stock.volume * 1e6) / 1e6, width * 12 * 8);
  for (const [axis, span] of [[40, 40 + width], [-4, 8], [0, 8]].entries())
    assert.deepEqual([...new Set(stock.vertices.map(p => p[axis]))].sort((a,b) => a-b), span);
  const ring = rows.find(r => r.id === 'n1');
  assert.ok(Math.abs(ring.volume - 2 * Math.PI ** 2 * 20 * radius ** 2) < 1e-6);
  assert.ok(Math.abs(bodies.find(b => b.key === 'b1').volume - 2 * Math.PI ** 2 * 20 * radius ** 2) < 1e-6);
  f.report.observations.push({ radius, volume: bodies.find(b => b.key === 'b1').volume, handles: await handles() });
}
async function editHandle() {
  const { head, direction } = await radiusHandle().evaluate(g => {
    const p = g.querySelector('polygon').getBoundingClientRect(), c = g.querySelector('circle').getBoundingClientRect();
    const head = [p.x + p.width / 2, p.y + p.height / 2];
    const dx = head[0] - c.x - c.width / 2, dy = head[1] - c.y - c.height / 2, n = Math.hypot(dx, dy);
    return { head, direction: [dx / n, dy / n] };
  });
  await f.page.mouse.move(...head);
  await f.page.mouse.down();
  for (let s = 1; s <= 8; s++) await f.page.mouse.move(head[0] + s * direction[0], head[1] + s * direction[1]);
  await f.page.mouse.up();
  await hud().waitFor();
}

await f.run(async () => {
  await f.newPage();
  await f.openFile({ name: 'reordered-torus.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(original)) }, 2);
  const loaded = await f.doc();
  assert.deepEqual(loaded, original);
  await f.command('Box');
  const create = f.page.getByRole('dialog', { name: 'Box', exact: true });
  const field = name => create.getByLabel(name, {exact:true});
  const action = name => create.getByRole('button', {name,exact:true});
  const openPresets = () => create.getByText('Box presets', {exact:true}).click();
  const fillBox = async (w,d,h,x,y,z) => {
    for (const [label, value] of [['Width X',w], ['Depth Y',d], ['Height Z',h], ['At X',x], ['At Y',y], ['At Z',z]])
      await field(label).fill(String(value));
  };
  await fillBox(20,12,8,85,25,2);
  await openPresets();
  const name = field('Box preset name');
  await name.fill('Stock 20 × 12 × 8');
  await name.press('Enter');
  await f.same(loaded);
  await action('Save preset').click();
  const stored = () => f.page.evaluate(key => JSON.parse(localStorage.getItem(key)), presetKey);
  const serialized = {version:1,presets:[{name:'Stock 20 × 12 × 8',dimensions:{w:20,d:12,h:8}}]};
  assert.deepEqual(await stored(), serialized);
  await name.fill('stock 20 × 12 × 8');
  await action('Save preset').click();
  await create.getByText('A box preset already uses this name.', {exact:true}).waitFor();
  await f.same(loaded);
  assert.deepEqual(await stored(), serialized);
  await action('Cancel').click();
  await f.same(loaded);

  await f.command('Box');
  await fillBox(13,11,9,40,-4,0);
  await openPresets();
  await field('Box preset').selectOption('Stock 20 × 12 × 8');
  await action('Use preset').click();
  await status('preview');
  assert.deepEqual(await Promise.all(['Width X','Depth Y','Height Z','At X','At Y','At Z'].map(key => field(key).inputValue())),
    ['20','12','8','40','-4','0']);
  await f.same(loaded);
  await f.snapshot('00-stock-preview');
  await action('Cancel').click();
  await f.same(loaded);

  await f.command('Box');
  await fillBox(13,11,9,40,-4,0);
  await openPresets();
  await field('Box preset').selectOption('Stock 20 × 12 × 8');
  await action('Use preset').click();
  await status('preview');
  await f.snapshot('00b-stock-preset-ready');
  await create.getByRole('button',{name:'Apply',exact:true}).click();
  await f.changed(loaded);
  box = await f.doc();
  const start = box;
  await f.page.getByRole('button', { name: 'Iso', exact: true }).click();
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  await f.openFeatureEditor(1);
  await radiusHandle().waitFor();
  await verify('initial', 5);
  await f.snapshot('01-source-torus-handles');
  await editHandle();
  const radius = hud().getByLabel('Tube radius', { exact: true });
  const apply = hud().getByRole('button', { name: 'Apply', exact: true });
  await radius.fill('20');
  await status('refused');
  assert.match(await hud().textContent(), /tube radius must be smaller/);
  assert.ok(await apply.isDisabled());
  await f.same(start);
  await verify('refused', 5);
  await f.snapshot('02-invalid-retains-original');
  await radius.fill('6');
  await status('preview');
  await f.snapshot('03-tube-radius-preview');
  await apply.click();
  await f.changed(start);
  const edited = await f.doc();
  await verify('applied', 6);
  await f.closeEditor();
  await f.undo(); await f.same(start); await verify('undo', 5);
  await f.redo(); await f.same(edited); await verify('redo', 6);
  const file = await f.save('reordered-torus-edited');
  await f.newPage();
  await f.openFile(file.file, edited.nodes.length);
  assert.deepEqual(await f.doc(), edited);
  await f.snapshot('04-fresh-open');
  await f.openFeatureEditor(1);
  await radiusHandle().waitFor();
  await verify('reopened', 6);
  await f.snapshot('05-reopened-tube-radius-handle');
  await editHandle();
  await hud().getByLabel('Tube radius', {exact:true}).fill('7');
  await status('preview');
  await hud().getByRole('button', {name:'Apply',exact:true}).click();
  await f.changed(edited);
  await verify('reopened-reedit', 7);
  await f.snapshot('06-reopened-reedit');

  const both = await f.doc();
  await f.closeEditor();
  await f.openFeatureEditor(3);
  await f.editor().getByLabel('Width', {exact:true}).fill('24');
  await f.applyEditor(both, '07-stock-width-edit');
  const resized = await f.doc();
  assert.deepEqual(resized.nodes.slice(0,2), both.nodes.slice(0,2));
  await verify('stock-resized', 7, 24);
  const secondSave = await f.save('resized-stock');
  await f.newPage();
  await f.openFile(secondSave.file, resized.nodes.length);
  assert.deepEqual(await f.doc(), resized);
  await verify('stock-resized-cold', 7, 24);
  await f.snapshot('08-stock-cold-open');
});
