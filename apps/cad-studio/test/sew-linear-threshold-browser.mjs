import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';

const baseline = process.argv.includes('--baseline');
const f = await createFlow({
  name: 'sew-linear-threshold',
  output: process.argv[2],
  envFrozen: 'SEW_LINEAR_THRESHOLD_FROZEN',
  initialFiles: ['apps/cad-studio/test/sew-linear-threshold-browser.mjs', 'packages/barocss-cad/src/brep/sew-solid.ts'],
  qualification: 'A dyadic 3-4-5 gap at the Sew threshold must refuse without replacing the source.',
  headless: false,
  studioOriginOnly: true,
  inspectorSource: `
import { readFileSync } from 'node:fs';
import { checkBrep } from '@barocss/cad';
import { partBreps } from '@barocss/cad-model/engine/evaluate';
const from = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const [{ brep }] = partBreps(from);
const result = checkBrep(brep, { strict: true });
console.log(JSON.stringify({ valid: result.valid, issues: result.issues, edges: brep.edges.length, faces: brep.faces.length }));
`,
});
const raw = [
  ['bottom', [[[0,0,0],[10,0,0]],[[0,10,0],[10,10,0]]]],
  ['roof', [[[0,0,10],[10,0,10]],[[0,10,10],[10,10,10]]]],
  ['near', [[[0,0,0],[0,0,10]],[[10,0,0],[10,0,10]]]],
  ['far', [[[0,10,0],[0,10,10]],[[10,10,0],[10,10,10]]]],
  ['left', [[[0,0,0],[0,0,10]],[[0,10,0],[0,10,10]]]],
  ['right', [[[10,0,0],[10,0,10]],[[10,10,0],[10,10,10]]]],
];
const expected = 5 / 1024;
assert.equal(Math.hypot(3 / 1024, 4 / 1024), expected);
const shape = raw.map(([name, points]) => [name, name === 'roof' ? points.map(row => row.map(([x,y,z]) => [x + 3 / 1024,y,z + 4 / 1024])) : points]);
const contents = '@model threshold { version:0; length-unit:mm;\n' + shape.map(([name, points]) =>
  `@surface #${name} { type:nurbs; degree-u:1; degree-v:1; knots-u:[-2,-2,6,6]; knots-v:[1,1,7,7]; control-points:${JSON.stringify(points)}; weights:[[1,1],[1,1]]; }`).join('\n') + '\n}';
const source = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [], outputs: {}, nextId: 2,
  direct: { sources: { src_1: contents }, objects: shape.map(([name], index) => ({
    id: `obj_${index + 1}`, name: name.charAt(0).toUpperCase() + name.slice(1), source: 'src_1', geometry: name,
  })) },
};
await f.run(async () => {
  await f.newPage();
  await f.page.getByLabel('Model file', { exact: true }).setInputFiles({name:'sew-threshold.bcad', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(source))});
  await f.same(source);
  const direct = f.page.getByRole('complementary', { name: 'Direct geometry', exact: true });
  for (const [i, object] of source.direct.objects.entries()) {
    const row = f.page.locator('.ol.direct').filter({ hasText: object.name });
    await row.click({ modifiers: i ? ['Shift'] : [] });
  }
  await direct.getByRole('button', { name: 'Sew into a body', exact: true }).click();
  const hud = f.page.getByRole('dialog', { name: 'Sew', exact: true });
  const tolerance = hud.getByLabel('Tolerance (0: automatic)', { exact: true });
  const apply = hud.getByRole('button', { name: 'Apply', exact: true });
  await tolerance.fill(String(expected));
  await hud.locator('.status.error').waitFor();
  const detail = await hud.locator('.hud-error details code').textContent();
  f.report.observations.push({ label: 'threshold', exactGapMM: expected, detail, applyEnabled: await apply.isEnabled() });
  assert.match(detail, baseline ? /do not close: [48] edges/ : /indeterminate|cannot determine/i);
  if (!baseline) {
    await hud.getByText('Sew cannot resolve a corner at this tolerance', { exact: true }).waitFor();
    assert.match(await hud.locator('.hud-error').innerText(), /Weld tolerance:/);
    assert.equal(await hud.getByText(/Safe max:/).count(), 0);
    assert.equal(await f.page.locator('[data-action="apply-safe-limit"]').count(), 0);
  }
  assert.equal(await apply.isEnabled(), false);
  await f.same(source);
  await f.snapshot('01-threshold-refused');
  await tolerance.fill(String(expected + 0.00001));
  await hud.locator('.status.ok').waitFor();
  await f.same(source);
  await apply.click();
  await f.changed(source);
  const accepted = await f.doc();
  assert.equal(accepted.nodes[0]?.kind, 'sew');
  assert.equal(accepted.nodes[0].tolerance, expected + 0.00001);
  assert.deepEqual(accepted.direct.sources, source.direct.sources);
  assert.deepEqual(accepted.nodes[0].surfaces[1].controlPoints, shape[1][1]);
  const native = await f.inspect('02-native', accepted);
  assert.deepEqual(native, {valid:true, issues:[], edges:12, faces:6});
  await f.snapshot('02-tolerance-recovered');
  await f.undo();
  await f.same(source);
  await f.redo();
  await f.same(accepted);
  const saved = await f.save('sew-threshold-recovered');
  await f.freshOpen(saved.file, accepted, '03-recovered-fresh-open');
  assert.deepEqual(await f.inspect('03-native-reopened', await f.doc()), native);
});
