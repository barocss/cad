// Arguments: output directory, optional original #853 fixture. The default reconstructs the same file.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow, readSavedStudioFile, sha256 } from './flow-helper.mjs';

const [, , output, suppliedFixture] = process.argv;
const fixture = suppliedFixture ?? join(output, '1024-blocks.bcad');
function gridFixture() {
  const blank = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [], outputs: {}, nextId: 0 };
  const part = { ...blank, nodes: [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 8] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 4 },
  ], nextId: 2, outputs: { b1: { node: 1, side: 'solid' } } };
  return { ...blank, instances: Array.from({ length: 1024 }, (_, i) => ({
    id: 'p' + i, name: 'Block ' + (i + 1), doc: part,
    position: [10 * (i % 32) - 156, 10 * Math.floor(i / 32) - 156, 0], rotation: [0, 0, 0],
  })) };
}
const bytes = suppliedFixture ? await readFile(fixture) : Buffer.from(JSON.stringify(gridFixture()));
const input = JSON.parse(bytes);
assert.equal(input.instances.length, 1024);
const first = input.instances[0];
const f = await createFlow({
  name: 'progressive-open', envFrozen: 'PROGRESSIVE_OPEN_FROZEN', output, studioOriginOnly: true,
  qualification: 'Open a native 1,024-block assembly and interact with the first batch in desktop Studio.',
  initialFiles: ['apps/cad-studio/test/progressive-open-browser.mjs'],
});
await f.run(async () => {
  if (!suppliedFixture) await writeFile(fixture, bytes);
  await f.newPage();
  const p = f.page;
  const files = p.getByLabel('Model file', { exact: true });
  const bounds = () => p.evaluate(() => window.__studioInstanceBounds());
  const camera = () => p.evaluate(() => window.__studioCamera());
  const count = () => p.evaluate(() => window.__studioInstanceBounds().length);
  f.phase = 'Pick and orbit during Open';
  await p.evaluate(() => {
    const file = document.querySelector('input[aria-label="Model file"]');
    file.addEventListener('change', () => {
      const start = performance.now(), trace = window.openTrace = { stages: [] };
      const sample = () => {
        const items = window.__studioInstanceBounds(), count = items.length;
        const ms = Math.round(performance.now() - start);
        if (trace.stages.at(-1)?.count !== count) trace.stages.push({ count, ms });
        if (count && trace.selectableMs === undefined) {
          for (const { id, min, max } of items) {
            const world = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2]];
            const point = window.__studioScreenOf(world);
            if (point && document.elementFromPoint(...point)?.matches('canvas.vp-canvas') && window.__studioInstanceAt(world)?.id === id) {
              Object.assign(trace, { selectableMs: ms, point, world, id });
              break;
            }
          }
        }
        if (count < 1024) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    }, { once: true, capture: true });
  });
  await files.setInputFiles(fixture);
  await p.waitForFunction(() => !!window.openTrace?.point);
  const { point, world, id: pickedId } = await p.evaluate(() => window.openTrace);
  await p.mouse.click(...point);
  const selected = p.locator('[data-browser-instance-path].sel').first();
  await selected.waitFor();
  assert.equal(await selected.getAttribute('data-browser-instance-path'), pickedId);
  const selectedAt = await count();
  assert.ok(selectedAt > 0 && selectedAt < 1024, 'Actual click selected a partial-scene occurrence');
  const before = await camera();
  await p.mouse.move(...point);
  await p.mouse.down({ button: 'right' });
  await p.mouse.move(point[0] + 35, point[1] + 15, { steps: 3 });
  await p.mouse.up({ button: 'right' });
  const orbited = await camera(), orbitAt = await count();
  assert.notEqual(orbited.yaw, before.yaw);
  assert.ok(orbitAt < 1024);
  await p.screenshot({ path: join(output, 'partial.png') });
  await p.waitForFunction(() => window.openTrace.stages.at(-1)?.count === 1024);
  assert.deepEqual(await camera(), orbited);
  assert.equal(await selected.getAttribute('data-browser-instance-path'), pickedId);
  const final = await bounds();
  const byId = new Map(final.map(item => [item.id, item]));
  assert.equal(byId.size, input.instances.length);
  const rendered = await p.evaluate(() => window.__studioViewer.meshList
    .filter(mesh => mesh.name?.startsWith('inst:') && mesh.visible && mesh.geometry.topology === 'triangles')
    .map(mesh => ({ id: mesh.name.slice(5), min: Array.from(mesh.bounds.min), max: Array.from(mesh.bounds.max) })));
  assert.equal(rendered.length, input.instances.length);
  const drawn = new Map(rendered.map(mesh => [mesh.id, mesh]));
  assert.deepEqual((await f.doc()).instances.map(({ id, position, rotation }) => ({ id, position, rotation })),
    input.instances.map(({ id, position, rotation }) => ({ id, position, rotation })));
  for (const { id, position, rotation } of input.instances) {
    assert.deepEqual(rotation, [0, 0, 0]);
    const box = byId.get(id);
    assert.deepEqual(drawn.get(id), box);
    assert.deepEqual(box.min, position);
    assert.deepEqual(box.max, position.map((v, i) => v + [8, 8, 4][i]));
  }
  assert.equal(await p.evaluate(pt => window.__studioInstanceAt(pt)?.id, world), pickedId);
  await p.keyboard.press('f');
  await p.screenshot({ path: join(output, 'complete.png') });
  const trace = await p.evaluate(() => window.openTrace);
  assert.ok(trace.stages.every((stage, i) => i === 0 || stage.count > trace.stages[i - 1].count));
  f.report.observations.push({ fixtureSHA256: sha256(bytes), ...trace, selectedId: pickedId, selectedAt, orbitAt, orbited });

  f.phase = 'Save during partial display';
  await files.setInputFiles(fixture);
  await p.waitForFunction(() => { const n = window.__studioInstanceBounds().length; return n > 0 && n < 1024; });
  await p.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      createWritable: async () => ({
        write: async bytes => { window.savedBytes = new Uint8Array(await new Blob([bytes]).arrayBuffer()); },
        close: async () => { window.savedComplete = true; },
      }),
    });
    const save = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Save' || b.textContent.trim() === 'Save');
    save.addEventListener('click', () => { window.savedAtCount = window.__studioInstanceBounds().length; }, { capture: true, once: true });
  });
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await p.waitForFunction(() => window.savedComplete);
  const savedAt = await p.evaluate(() => window.savedAtCount);
  assert.ok(savedAt > 0 && savedAt < 1024);
  const saved = Buffer.from(await p.evaluate(() => window.savedBytes.toBase64()), 'base64');
  const { doc: savedDoc } = await readSavedStudioFile(saved);
  assert.deepEqual(savedDoc, await f.doc());
  assert.deepEqual(savedDoc.instances.map(i => i.id), input.instances.map(i => i.id));
  f.report.observations.push({ savedAt, savedOccurrences: savedDoc.instances.length });

  f.phase = 'Supersede an active batch with overlapping IDs';
  const replacement = { ...input, instances: [{ ...first, position: [800, 10, 5] }] };
  const other = join(output, 'replacement.bcad');
  await writeFile(other, JSON.stringify(replacement));
  await files.setInputFiles(fixture);
  await p.waitForFunction(() => { const n = window.__studioInstanceBounds().length; return n > 0 && n < 1024; });
  await files.setInputFiles(other);
  await p.waitForFunction(() => window.__studioInstanceBounds()?.[0]?.min?.[0] === 800);
  const expected = [{ id: first.id, min: [800, 10, 5], max: [808, 18, 9] }];
  assert.deepEqual(await bounds(), expected);

  f.phase = 'Cancel picker and refuse invalid Open';
  const accepted = await f.doc();
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('button', { name: 'Open', exact: true }).click()]);
  await chooser.setFiles([]);
  await files.setInputFiles({ name: 'invalid.bcad', mimeType: 'application/octet-stream', buffer: Buffer.from('{') });
  await f.waitToast(/could not open this file/i);
  assert.deepEqual(await f.doc(), accepted);
  assert.deepEqual(await bounds(), expected);
  await p.screenshot({ path: join(output, 'preserved.png') });
});
