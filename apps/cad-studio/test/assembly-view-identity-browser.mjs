import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createFlow, sha256 } from './flow-helper.mjs';
import { gridFixture } from './block-grid-fixture.mjs';

const output = process.argv[2];
const f = await createFlow({ name: 'assembly-view-identity', envFrozen: 'ASSEMBLY_VIEW_FROZEN', output,
  studioOriginOnly: true, qualification: 'Verify occurrence visibility, exploded and section views, native Save and fresh Open on the fixed grid.',
  initialFiles: ['apps/cad-studio/test/assembly-view-identity-browser.mjs', 'apps/cad-studio/test/block-grid-fixture.mjs'] });
const grid = gridFixture();
const bytes = Buffer.from(JSON.stringify(grid));
assert.equal(sha256(bytes), 'df5ee4f9c39eeff3055346a481a3050101464ed40b12be3044ce418b72890c92');
const button = name => f.page.getByRole('button', { name, exact: true });
const capture = name => f.page.screenshot({ path: join(output, name + '.png') });
const bounds = () => f.page.evaluate(() => window.__studioInstanceBounds());
const open = file => f.page.getByLabel('Model file', { exact: true }).setInputFiles(file);
const meshPair = hidden => {
  const meshes = window.__studioViewer.meshList.filter(m => m.visible && m.geometry.topology === 'triangles');
  const ids = new Set(meshes.map(m => m.name));
  return ids.has('inst:p0') === !hidden && ids.has('inst:p1') && meshes.filter(m => m.name?.startsWith('inst:')).length === (hidden ? 1023 : 1024);
};
async function response(label, control, predicate, argument) {
  f.phase = label;
  await control.evaluate(el => el.addEventListener('click', () => { window.actionStart = performance.now(); }, { capture: true, once: true }));
  await control.click();
  await f.page.waitForFunction(predicate, argument);
  const ms = await f.page.evaluate(() => new Promise(done => requestAnimationFrame(() => done(performance.now() - window.actionStart))));
  f.report.observations.push({ label, ms });
  assert.ok(ms <= 3000, label + ' exceeded 3000 ms: ' + ms);
}
await f.run(async () => {
  await f.newPage();
  await open({ name: 'grid.bcad', mimeType: 'application/json', buffer: bytes });
  await f.page.waitForFunction(meshPair, false);
  await f.page.locator('.views').getByRole('button', { name: 'Top', exact: true }).click();
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  const original = await f.doc();
  const initialBounds = await bounds();
  assert.deepEqual(original.instances, grid.instances);
  const row = f.page.locator('[data-browser-instance-path="p0"]');
  await row.click();
  assert.match(await row.getAttribute('class'), /\bsel\b/);
  await capture('01-visible');
  await response('Hide p0', button('Hide Block 1'), meshPair, true);
  const hidden = structuredClone(original);
  hidden.instances[0].hidden = true;
  assert.deepEqual(await f.doc(), hidden);
  await capture('02-hidden');
  const hiddenSave = await f.save('hidden');
  await response('Show p0', button('Show Block 1'), meshPair, false);
  const shown = structuredClone(original);
  shown.instances[0].hidden = false;
  assert.deepEqual(await f.doc(), shown);
  assert.deepEqual(await bounds(), initialBounds);
  await response('Explode', button('Explode'), () => window.__studioInstanceBounds().find(i => i.id === 'p0')?.min[0] < -156);
  const exploded = await bounds();
  for (const id of ['p0', 'p1']) {
    const moved = exploded.find(i => i.id === id);
    assert.ok(moved.min[0] < grid.instances.find(i => i.id === id).position[0]);
    f.report.observations.push({ id, explodedMin: moved.min });
  }
  const probeIds = ['p495', 'p496'];
  const probes = probeIds.map(id => {
    const { min, max } = exploded.find(i => i.id === id);
    return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2]];
  });
  const hits = () => f.page.evaluate(points => points.map(world => window.__studioInstanceAt(world)?.id ?? null), probes);
  assert.deepEqual(await hits(), probeIds);
  await capture('03-exploded');
  await response('Enable section', button('Section view'), () => window.__studioSection()?.mode === 'plane');
  await button('Section across X').click();
  await f.page.waitForFunction(() => window.__studioSection()?.planes[0]?.axis === 'x');
  const clipped = await hits();
  assert.deepEqual(clipped, [null, 'p496']);
  f.report.observations.push({ probes, before: probeIds, sectionHits: clipped });
  assert.deepEqual(await f.doc(), shown);
  await capture('04-section');
  const saved = await f.save('shown-with-views');
  assert.deepEqual(saved.doc, shown);
  f.phase = 'Open hidden version in same Studio';
  await open(hiddenSave.file);
  await f.page.waitForFunction(meshPair, true);
  assert.deepEqual(await f.doc(), hidden);
  assert.equal(await f.page.evaluate(() => window.__studioSection().mode), null);
  assert.equal((await button('Explode').innerText()).includes('×'), false);
  await capture('05-same-studio-open');
  await response('Restore after Open', button('Show Block 1'), meshPair, false);
  assert.deepEqual(await bounds(), initialBounds);
  await f.newPage();
  await open(saved.file);
  await f.page.waitForFunction(meshPair, false);
  assert.deepEqual(await f.doc(), shown);
  assert.deepEqual(await bounds(), initialBounds);
  assert.equal(await f.page.evaluate(() => window.__studioSection().mode), null);
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  await capture('06-fresh-open');
});
