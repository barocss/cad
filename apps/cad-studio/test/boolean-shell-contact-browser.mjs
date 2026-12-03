import assert from 'node:assert/strict';
import { createFlow, readSavedStudioFile } from './flow-helper.mjs';

// Seed 20261023:85, Difference n9. The tool touches the outside of a closed shell.
const files = [
  'apps/cad-studio/test/boolean-shell-contact-browser.mjs',
  'packages/barocss-cad/src/brep/analytic-boolean.ts',
  'packages/barocss-cad/src/mesh/facet-boolean.ts',
];
const f = await createFlow({
  name: 'boolean-shell-contact', output: process.argv[2], envFrozen: 'BOOLEAN_CONTACT_FROZEN',
  qualification: 'Contact refusal and material volume of analytic and mixed Subtract through desktop Studio.',
  initialFiles: files, requiredFrozen: files, studioOriginOnly: true,
  inspectorSource: `
    import { readFileSync } from 'node:fs';
    import { createHash } from 'node:crypto';
    import { partSnapshot } from '@barocss/cad-model/engine/part';
    import { checkBrep, massPropertiesOf } from '@barocss/cad';
    const doc = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(partSnapshot(doc).outputs.map(body => ({
      digest: createHash('sha256').update(JSON.stringify(body.brep)).digest('hex'),
      check: checkBrep(body.brep, { strict: true }), volume: massPropertiesOf(body).volume, representation: body.representation,
    }))));
  `,
});
const ref = node => ({ node, side: 'solid' });
function stock(radius) {
  return { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [6, 8] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 4 },
    { id: 'n2', kind: 'shell', parent: ref(1), thickness: 0.5, open: [] },
    { id: 'n3', kind: 'rotate', parent: ref(2), axis: 'x', angle: 90, pivot: [0, 0, 0] },
    { id: 'n4', kind: 'translate', parent: ref(3), offset: [-1, 1, 3] },
    { id: 'n5', kind: 'sketch', profile: 'circle', center: [2, 0], radius },
    { id: 'n6', kind: 'extrude', sketch: 5, height: 4 },
    { id: 'n7', kind: 'translate', parent: ref(6), offset: [0, 0, 2] },
  ], outputs: { b4: ref(4), b7: ref(7) }, nextId: 8 };
}
const button = (name, owner = f.page) => owner.getByRole('button', { name, exact: true });
async function subtract(doc, name) {
  await f.newPage();
  await f.openFile({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) }, doc.nodes.length);
  await f.same(doc);
  const bodies = f.page.locator('button[data-browser-body-key]');
  assert.equal(await bodies.count(), 2);
  await bodies.nth(0).click();
  await bodies.nth(1).click({ modifiers: ['Shift'] });
  await button('Boolean').click();
  await button('Subtract', f.page.getByRole('group', { name: 'Boolean operations' })).click();
}
async function saveAndReopen(label) {
  // Give the native Save command a real writable file handle in this test origin.
  await f.page.evaluate(() => {
    window.showSaveFilePicker = async () => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('control.bcad', { create: true });
      return { createWritable: async () => {
        const stream = await handle.createWritable();
        return {
          write: data => stream.write(data),
          abort: () => stream.abort(),
          close: async () => {
            await stream.close();
            const file = await handle.getFile();
            window.__contactSaved = Array.from(new Uint8Array(await file.arrayBuffer()));
          },
        };
      } };
    };
  });
  await button('Save').click();
  await f.page.waitForFunction(() => window.__contactSaved?.length > 0);
  const bytes = Buffer.from(await f.page.evaluate(() => window.__contactSaved));
  assert.ok(bytes[0] === 0x7b || bytes.subarray(0, 8).toString() === 'BCADPACK',
    'Unexpected Studio save header ' + bytes.subarray(0, 24).toString('hex'));
  const decoded = await readSavedStudioFile(bytes);
  const file = { name: 'control.bcad', mimeType: 'application/octet-stream', buffer: bytes };
  await f.freshOpen(file, decoded.doc, label + '-fresh-open');
  return f.doc();
}
await f.run(async () => {
  const tangent = stock(1);
  await subtract(tangent, 'shell-contact.bcad');
  await f.waitToast(/boundary touches itself at \(2, 1, 4\.5\)/i);
  await f.same(tangent);
  const inputs = await f.inspect('refused-inputs', tangent);
  assert.equal(inputs.length, 2);
  assert.ok(inputs.every(b => b.check.valid));
  assert.ok(Math.abs(inputs[0].volume - 87) < 1e-8);
  assert.ok(Math.abs(inputs[1].volume - 4 * Math.PI) < 1e-8);
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  await f.snapshot('tangent-refused');

  const r = 0.99, control = stock(r);
  await subtract(control, 'shell-control.bcad');
  await f.changed(control);
  const result = await f.doc();
  assert.equal(result.nodes.at(-1).kind, 'difference');
  // A full disk through the 0.5 mm floor and a circular segment through 2.5 mm of wall.
  const segment = r * r * Math.acos(0.5 / r) - 0.5 * Math.sqrt(r * r - 0.25);
  const expected = 87 - 0.5 * Math.PI * r * r - 2.5 * segment;
  const native = await f.inspect('control-native', result);
  assert.equal(native.length, 1);
  assert.ok(native[0].check.valid);
  assert.ok(Math.abs(native[0].volume - expected) < 1e-8);
  await f.undo(); await f.same(control);
  await f.redo(); await f.same(result);

  const reopened = await saveAndReopen('shell');
  assert.deepEqual(reopened, result);
  assert.deepEqual(await f.inspect('reopened-native', reopened), native);
  await button('Iso').click();
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  await f.snapshot('control-reopened');
  f.report.observations.push({ radius: r, expected, volume: native[0].volume });

  const mesh = { id: 'n0', kind: 'mesh', unit: 'mm', name: 'Faceted stock', representation: 'facets',
    positions: [0,0,0, 20,0,0, 20,20,0, 0,20,0, 0,0,20, 20,0,20, 20,20,20, 0,20,20],
    indices: [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 3,7,6, 3,6,2, 0,4,7, 0,7,3, 1,2,6, 1,6,5],
  };
  const mixed = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [
    mesh, { id: 'n1', kind: 'sketch', profile: 'circle', center: [8, 11], radius: 3 },
    { id: 'n2', kind: 'extrude', sketch: 1, height: 10 },
    { id: 'n3', kind: 'translate', parent: ref(2), offset: [0, 0, 3] },
  ], outputs: { b0: ref(0), b3: ref(3) }, nextId: 4 };
  await subtract(mixed, 'buried-cylinder.bcad');
  await f.changed(mixed);
  const cut = await f.doc();
  assert.equal(cut.nodes.at(-1).kind, 'difference');
  const [body] = await f.inspect('mixed-cut', cut);
  assert.equal(body.representation, 'faceted');
  assert.ok(body.check.valid);
  assert.equal(body.check.counts.bodies, 1);
  assert.equal(body.check.counts.shells, 2);
  const material = 8000 - 90 * Math.PI;
  assert.ok(Math.abs(body.volume - material) < 1e-7);
  await f.undo(); await f.same(mixed);
  await f.redo(); await f.same(cut);
  const reopenedCut = await saveAndReopen('mixed');
  assert.deepEqual(await f.inspect('mixed-reopened-native', reopenedCut), [body]);
  const shown = (await f.bodies()).bodies;
  assert.equal(shown.length, 1);
  assert.ok(Math.abs(shown[0].volume - material) < 1e-7);
  await button('Iso').click();
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  await button('Section view').click();
  await button('Section across Z').click();
  await f.page.waitForFunction(() => window.__studioSection()?.planes?.[0]?.axis === 'z');
  const plane = await f.page.evaluate(() => window.__studioSection().planes[0]);
  if (plane.normal[2] > 0) await button('Flip the section').click();
  await f.page.mouse.move(40, 100);
  await f.page.waitForFunction(() => {
    const section = window.__studioSection();
    return section.exact && section.planes[0].normal[2] < 0;
  });
  await f.snapshot('reopened-cavity-section');
  assert.deepEqual(f.report.downloads, []);
  f.report.observations.push({ expected: material, volume: body.volume });
});
