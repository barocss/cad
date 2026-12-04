import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const output = process.argv[2];
const f = await createFlow({
  name: 'three-mf-mixed-bed', output, envFrozen: 'THREE_MF_MIXED_BED_FROZEN',
  initialFiles: ['apps/cad-studio/test/three-mf-mixed-bed-browser.mjs'],
  extraFrozen: ['packages/barocss-cad-model/src/print/export3mf.ts'],
  qualification: 'Studio refuses overlapping mixed-Print-Face centering and exports a valid shared-direction control.',
  limits: ['Desktop Studio and emitted archive, not external slicer or print.'],
  studioOriginOnly: true,
  oracleSource: String.raw`import json,sys,zipfile,xml.etree.ElementTree as E
d=json.load(sys.stdin)
with zipfile.ZipFile(d['file']) as z:
 assert z.testzip() is None
 root=E.fromstring(z.read('3D/3dmodel.model'))
n={'m':'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'}
assert root.get('unit')=='millimeter'
objs={o.get('id'):o for o in root.findall('m:resources/m:object',n)}
boxes=[]
for it in root.findall('m:build/m:item',n):
 t=list(map(float,it.get('transform').split()))
 vertices=[[float(v.get(a)) for a in ('x','y','z')] for v in objs[it.get('objectid')].findall('m:mesh/m:vertices/m:vertex',n)]
 assert len(vertices)==8
 p=[[sum(v[j]*t[j*3+i] for j in range(3))+t[9+i] for i in range(3)] for v in vertices]
 boxes.append([[min(v[i] for v in p),max(v[i] for v in p)] for i in range(3)])
assert boxes==[[[98,118],[123,133],[0,4]],[[138,158],[123,133],[0,4]]],boxes
print(json.dumps({'status':'PASS','boxes':boxes,'productImports':0}))
`,
});

const empty = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [], outputs: {}, nextId: 0 };
const caseFile = async (label, sign) => {
  const file = join(output, label + '.bcad');
  await writeFile(file, JSON.stringify({
    ...empty, printer: 'fdm-256', process: 'fdm', nextId: 4,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 4 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [60, 10] },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 4 },
    ],
    outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' } },
    bodies: {
      b1: { name: 'Print A', printFace: { face: 'n1.bottom', normal: [0, 0, -1] } },
      b3: { name: 'Print B', printFace: { face: sign > 0 ? 'n3.top' : 'n3.bottom', normal: [0, 0, sign] } },
    },
  }));
  return file;
};
const open = async file => {
  await f.newPage();
  await f.openFile(file, 4);
  await f.page.waitForFunction(() => window.__studioBodies?.().bodies.length === 2);
  return f.doc();
};

const exportThreeMf = async () => {
  await f.page.getByRole('button', { name: 'Export', exact: true }).click();
  await f.page.getByRole('menuitem', { name: /^Export 3MF/ }).click();
};

await f.run(async () => {
  f.phase = 'mixed Print Faces refuse download';
  const mixed = await open(await caseFile('mixed', 1));
  await exportThreeMf();
  await f.waitToast(/3MF print bed layout could not be verified/);
  assert.match(await f.page.locator('.toast').textContent(), /PRINT_BED_LAYOUT_UNVERIFIED.*Print A.*Print B/);
  assert.equal(f.report.downloads.length, 0);
  await f.same(mixed);
  await f.snapshot('01-refused-mixed-bed');

  f.phase = 'shared orientation downloads valid separate items';
  const safe = await open(await caseFile('shared', -1));
  const [download] = await Promise.all([
    f.page.waitForEvent('download'),
    exportThreeMf(),
  ]);
  const file = join(output, 'shared.3mf');
  await download.saveAs(file);
  await f.runOracle({ file }, 'shared-layout');
  await f.same(safe);
  await f.snapshot('02-shared-orientation-export');
});
