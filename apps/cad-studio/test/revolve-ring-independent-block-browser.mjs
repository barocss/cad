import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow, readSavedStudioFile, sha256 } from './flow-helper.mjs';

const fileName = 'ring-and-block.bcad';
const f = await createFlow({
  name: 'revolve-ring-independent-block', envFrozen: 'RING_BLOCK_FROZEN',
  output: process.argv[2], headless: false, studioOriginOnly: true,
  initialFiles: ['apps/cad-studio/test/revolve-ring-independent-block-browser.mjs'],
  qualification: '#810 History angle edits on the existing drawing-body Revolve and independent Extrude fixture.',
  limits: ['One circular profile on Y and one independent rectangular block. Desktop browser project Save and fresh-context Open.'],
  inspectorSource: `
    import { readFileSync } from 'node:fs';
    import { evaluateCadPart, checkBrep, brepMassProperties } from '@barocss/cad';
    import { toPartDocument } from '@barocss/cad-model/engine/part';
    const doc = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(evaluateCadPart(toPartDocument(doc)).outputs.map(({id, brep}) => ({
      id, valid: checkBrep(brep, {strict: true}).valid, volume: brepMassProperties(brep, 1).volume,
      topology: [brep.faces.length, brep.edges.length, brep.vertices.length],
      solids: brep.bodies.map(body => body.kind),
      radii: brep.faces.filter(face => face.analytic?.kind === 'torus')
        .map(({analytic}) => [analytic.majorRadius, analytic.minorRadius]),
      vertices: brep.vertices.map(v => v.point)
    }))));`,
});

// Same geometry and node order as drawing-body-revolve-lifecycle-browser.mjs.
const seed = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {},
  nodes: [
    { id: 'n0', kind: 'sketch', profile: 'circle', center: [20, 0], radius: 5 },
    { id: 'n1', kind: 'revolve', sketch: 0, axis: 'y', angle: 360 },
    { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [40, -4], max: [60, 4] },
    { id: 'n3', kind: 'extrude', sketch: 2, height: 12 },
  ],
  outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' } }, nextId: 4,
};
const button = (name, scope = f.page) => scope.getByRole('button', {name, exact: true});
const angleField = () => f.editor().getByLabel('Angle', {exact: true});
function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} vs ${expected}`);
}

async function verify(label, angle) {
  const doc = await f.doc(), expected = structuredClone(seed);
  expected.nodes[1].angle = angle;
  assert.deepEqual(doc, expected);
  const history = await f.page.locator('.history .hs').evaluateAll(rows => rows.map(row => row.getAttribute('aria-label')));
  assert.deepEqual(history, [`Revolve ${angle}°`, 'Extrude 12']);
  const rows = await f.inspect(label, doc);
  assert.deepEqual(rows.map(r => r.id).sort(), ['n1', 'n3']);
  const ring = rows.find(r => r.id === 'n1'), block = rows.find(r => r.id === 'n3');
  const live = (await f.bodies()).bodies;
  assert.deepEqual(live.map(b => b.key).sort(), ['b1', 'b3']);
  const volume = Math.PI * 5 ** 2 * (2 * Math.PI * 20) * angle / 360;
  for (const [key, row, target] of [['b1', ring, volume], ['b3', block, 20 * 8 * 12]]) {
    assert.ok(row.valid);
    assert.deepEqual(row.solids, ['solid']);
    near(row.volume, target);
    near(live.find(b => b.key === key).volume, target);
  }
  assert.deepEqual(ring.topology, angle === 360 ? [4, 8, 4] : [4, 6, 4]);
  assert.equal(ring.radii.length, angle === 360 ? 4 : 2);
  for (const radii of ring.radii) assert.deepEqual(radii, [20, 5]);
  assert.deepEqual(block.topology, [6, 12, 8]);
  for (const [axis, pair] of [[40, 60], [-4, 4], [0, 12]].entries()) {
    assert.deepEqual([...new Set(block.vertices.map(p => p[axis]))].sort((a,b) => a-b), pair);
  }
  f.report.observations.push({label, angle, expectedRingVolume: volume, live, rows});
  return doc;
}

async function edit(from, to, label) {
  const before = await f.doc();
  await f.openFeatureEditor(1);
  assert.equal(Number(await angleField().inputValue()), from);
  await angleField().fill(String(to));
  await f.applyEditor(before, label);
  return verify(label + '-native', to);
}

async function saveProject(doc) {
  const panel = f.page.getByRole('complementary', {name: 'Versions panel'});
  if (!(await panel.isVisible())) await button('Project and versions').click();
  const project = 'Ring block qualification';
  await panel.getByLabel('Browser project name').fill(project);
  await button('Project in this browser', panel).click();
  await panel.getByLabel('Project', {exact: true}).waitFor();
  await button('Save').click();
  await panel.getByRole('list', {name: 'Project documents'}).getByText(fileName, {exact: true}).waitFor();
  await f.page.getByLabel('Unsaved changes', {exact: true}).waitFor({state: 'hidden'});
  const bytes = Buffer.from(await f.page.evaluate(async ([project, fileName]) => {
    const projects = await (await navigator.storage.getDirectory()).getDirectoryHandle('projects');
    const folder = await projects.getDirectoryHandle(project);
    const file = await (await folder.getFileHandle(fileName)).getFile();
    return [...new Uint8Array(await file.arrayBuffer())];
  }, [project, fileName]));
  assert.deepEqual((await readSavedStudioFile(bytes)).doc, doc);
  const path = join(f.output, fileName);
  await writeFile(path, bytes);
  f.report.files.push({fileName, sha256: sha256(bytes), bytes: bytes.length});
  return path;
}

await f.run(async () => {
  await f.newPage();
  await f.openFile({name: fileName, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(seed))}, 4);
  const original = await verify('full-ring', 360);
  await button('Iso').click();
  await f.page.getByTitle('Frame all (F)', {exact: true}).click();
  await f.snapshot('01-full-ring');
  const half = await edit(360, 180, '02-half-ring');
  await f.openFeatureEditor(1);
  await angleField().fill('361');
  await button('Apply', f.editor()).click();
  await f.editor().locator('.hud-error').first().waitFor();
  assert.match(await f.editor().textContent(), /angle must be in \(0, 360\]/);
  await verify('invalid-retains-half', 180);
  await f.snapshot('03-refused');
  await f.closeEditor();
  await f.undo();
  await f.same(original);
  await verify('undo-full', 360);
  await f.redo();
  await f.same(half);
  await verify('redo-half', 180);
  const saved = await saveProject(half);
  await f.freshOpen(saved, half, '04-reopened');
  await verify('reopened-half', 180);
  await edit(180, 90, '05-reopened-quarter');
  await f.undo();
  await f.same(half);
  await verify('reopened-undo', 180);
  assert.deepEqual(f.report.downloads, []);
});
