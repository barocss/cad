import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';

const f = await createFlow({
  name: 'linear-fillet-sections', output: process.argv[2], envFrozen: 'LINEAR_FILLET_FROZEN',
  qualification: 'Author, edit and reopen a two-end fillet on one straight edge between perpendicular planes.',
  initialFiles: ['apps/cad-studio/test/linear-fillet-sections-browser.mjs'],
  studioOriginOnly: true,
  inspectorSource: `
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { checkBrep, massPropertiesOf } from '@barocss/cad';
import { partSnapshot } from '@barocss/cad-model/engine/part';
const { outputs: [out] } = partSnapshot(JSON.parse(readFileSync(process.argv[2], 'utf8')));
const { brep } = out;
console.log(JSON.stringify({ check: checkBrep(brep, { strict: true }), volume: massPropertiesOf(out).volume,
  vertices: brep.vertices.map(v => v.point), digest: createHash('sha256').update(JSON.stringify(brep)).digest('hex'),
  targets: out.filletTargets, rolled: out.fillet.flatMap(chain => chain.edges) }));
`,
});

const stock = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [
  { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
  { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
], outputs: { b1: { node: 1, side: 'solid' } }, nextId: 2 };
const edge = 'n1.side0|n1.top';
const button = name => f.page.getByRole('button', { name, exact: true });
const field = (scope, label) => scope.getByLabel(label, { exact: true });

// Unit-radius missing areas on square supports. The rho=1/2 parabola has
// coordinates ((1-t)^2, t^2). The tension=1/2 quartic has poles
// (1,0), (1/2,0), (0,0), (0,1/2), (0,1). Green's formula gives 1/6 and 1/10.
const sections = [
  { kind: 'circular', area: 1 - Math.PI / 4 },
  { kind: 'conic', section: { kind: 'conic', rho: 0.5 }, area: 1 / 6 },
  { kind: 'g2', section: { kind: 'g2', tension: 0.5 }, area: 1 / 10 },
];

async function author(profile) {
  await f.newPage();
  await field(f.page, 'Model file').setInputFiles({ name: 'stock.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(stock)) });
  await f.same(stock);
  await button('View cube directions').click();
  await f.page.getByRole('menuitem', { name: 'Top front right', exact: true }).click();
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  const filter = button('Selection filter');
  for (let i = 0; i < 4 && !(await filter.innerText()).includes('Edges'); i++) await filter.click();
  assert.match(await filter.innerText(), /Edges/);
  // Wait for the frame animation before picking the edge through the actual canvas.
  const pixel = await f.page.evaluate(async () => {
    let last, settled = 0;
    for (let i = 0; i < 240; i++) {
      await new Promise(requestAnimationFrame);
      const p = window.__studioScreenOf([20, 0, 10]);
      const visible = p && document.elementFromPoint(...p)?.matches('canvas.vp-canvas');
      settled = visible && last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.01 ? settled + 1 : 0;
      if (settled >= 5) return p;
      last = p;
    }
    throw Error('The front-top edge did not settle on the canvas.');
  });
  await f.page.mouse.click(...pixel);
  await f.page.waitForFunction(() => window.__studioSelection.selection.edges.length === 1);
  await f.command('Fillet');
  const hud = f.page.getByRole('dialog', { name: 'Fillet', exact: true });
  await field(hud, 'Fillet radius mode').selectOption('varying');
  await field(hud, 'Start radius').fill('1');
  await field(hud, 'End radius (0: same)').fill('3');
  await field(hud, 'Section').selectOption(profile.kind);
  if (profile.section) await field(hud, profile.kind === 'conic' ? 'Rho' : 'Tension').fill('0.5');
  await hud.locator('.status').filter({ hasText: /^preview$/ }).waitFor();
  await hud.getByRole('button', { name: 'Apply', exact: true }).click();
  await f.changed(stock);
  const doc = await f.doc();
  const node = doc.nodes[2];
  assert.deepEqual(doc.nodes.slice(0, 2), stock.nodes);
  assert.deepEqual(node.parent, stock.outputs.b1);
  assert.deepEqual(node.edges, [edge]);
  assert.deepEqual(node.sigs[edge].p, [20, 0, 10]);
  assert.equal(node.sigs[edge].k, 'line');
  assert.equal(node.sigs[edge].s, 40);
  assert.deepEqual(node.radii.map(s => s.radius), [1, 3]);
  assert.ok(node.radii.every(s => s.atEnd === true));
  assert.deepEqual(node.radii.map(s => s.at).sort((a, b) => a[0] - b[0]), [[0, 0, 10], [40, 0, 10]]);
  assert.deepEqual(node.section, profile.section);
  return doc;
}

async function measure(label, doc, profile) {
  const native = await f.inspect(label, doc);
  assert.ok(native.check.valid, JSON.stringify(native.check.issues));
  assert.equal(native.check.counts.bodies, 1);
  assert.equal(native.check.counts.shells, 1);
  assert.deepEqual(native.rolled, [edge]);
  if (profile.kind === 'circular') assert.deepEqual(native.targets, [edge]);
  const stations = doc.nodes[2].radii;
  for (const { at: [x], radius } of stations) {
    for (const point of [[x, radius, 10], [x, 0, 10 - radius]]) {
      assert.ok(native.vertices.some(v => Math.hypot(...v.map((q, i) => q - point[i])) < 1e-6), 'Missing contact at ' + point);
    }
  }
  const [a, b] = stations.map(s => s.radius);
  const expected = profile.area * 40 * (a * a + a * b + b * b) / 3;
  const removed = 12000 - native.volume;
  assert.ok(Math.abs(removed / expected - 1) < 1e-9, label + ': ' + removed + ' vs ' + expected);
  const { bodies } = await f.bodies();
  assert.equal(bodies.length, 1);
  assert.ok(Math.abs(bodies[0].volume - native.volume) < 1e-6);
  f.report.observations.push({ label, expected, removed, digest: native.digest });
  return native.digest;
}

await f.run(async () => {
  for (const profile of sections) {
    const { kind } = profile;
    const authored = await author(profile);
    const original = await measure(kind + '-applied', authored, profile);
    await f.openFeatureEditor(2);
    await field(f.editor(), 'End radius').fill('4');
    const { doc: edited } = await f.applyEditor(authored, kind + '-edited');
    const expected = structuredClone(authored);
    expected.nodes[2].radii[1].radius = 4;
    assert.deepEqual(edited, expected);
    const changed = await measure(kind + '-edit', edited, profile);
    assert.notEqual(changed, original);
    await f.undo();
    await f.same(authored);
    assert.equal(await measure(kind + '-undo', authored, profile), original);
    await f.redo();
    await f.same(edited);
    assert.equal(await measure(kind + '-redo', edited, profile), changed);
    const saved = await f.save(kind);
    await f.freshOpen(saved.file, edited, kind + '-fresh-open');
    assert.equal(await measure(kind + '-open', await f.doc(), profile), changed);
    await f.openFeatureEditor(2);
    assert.equal(Number(await field(f.editor(), 'Start radius').inputValue()), 1);
    assert.equal(Number(await field(f.editor(), 'End radius').inputValue()), 4);
    await f.snapshot(kind + '-reopened-editor');
  }
});
