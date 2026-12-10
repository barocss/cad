import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
  absWorkingDir: new URL('..', import.meta.url).pathname,
  stdin: { contents: "export { readExchangePreview } from './src/exchangePreview.ts'; export { exportStep, evaluateCadPart } from '@barocss/cad';", resolveDir: new URL('..', import.meta.url).pathname },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { readExchangePreview, exportStep, evaluateCadPart } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const part = evaluateCadPart({ format:'barocss-cad-part',version:1,units:'mm',parameters:{},features:[
  { id:'plate',kind:'sketch',profile:'rectangle',min:[0,0],max:[10,8] },
  { id:'extrude',kind:'extrude',sketch:'plate',height:3 },
] }).outputs[0];
const step = exportStep(part, {name:'test plate', timestamp:'2026-12-05T00:00:00'});
const stl = 'solid panel\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 8 0\nendloop\nendfacet\nendsolid panel\n';
const open = (name, contents) => readExchangePreview(new File([contents],name), 1);

test('reads a writer-compatible STEP solid and preserves preview dimensions', async () => {
  const x=await open('test.StP',step);
  assert.equal(x.format,'STEP'); assert.equal(x.units,'mm declared in file');
  assert.deepEqual(x.extent,[10,8,3]);
  assert.equal(x.meshes.bodies.length,1);
  assert.equal(x.meshes.sourceFrame,'right-handed-z-up');
  assert.ok(x.triangles > 0);
});
test('reads ASCII and binary STL, labels assumed units and refuses degenerate geometry', async () => {
  const x=await open('probe.stl',stl);
  assert.deepEqual(x.extent,[10,8,0]); assert.equal(x.triangles,1);
  assert.match(x.units,/assumed/);
  const binary = Buffer.alloc(134);
  binary.writeUInt32LE(1,80); binary.writeFloatLE(1,92);
  binary.writeFloatLE(10,108); binary.writeFloatLE(8,124);
  assert.deepEqual((await open('probe.stl',binary)).extent,[10,8,0]);
  await assert.rejects(open('degenerate.stl',stl.replace('vertex 0 8 0','vertex 1 0 0')),/degenerate/);
});
test('refuses malformed, oversized, ambiguous unit, and assembly input', async () => {
  await assert.rejects(open('empty.step','not a STEP'),/complete STEP/);
  await assert.rejects(open('oversize.STL',Buffer.alloc(262145)),/256 KiB/);
  await assert.rejects(open('centimetres.step',step.replace('.MILLI.,.METRE.','.CENTI.,.METRE.')),/millimetre/);
  await assert.rejects(open('assembly.step',step.replace('ENDSEC;\nEND-ISO-10303-21;', '#9876=MAPPED_ITEM($,$);\nENDSEC;\nEND-ISO-10303-21;')),/assemblies/);
});
test('production budget accepts STL files >256 KiB and >1365 triangles while bounded default refuses them', async () => {
  const triCount = 5500; // 84 + 5500 * 50 = 275,084 bytes (> 256 KiB) and 16,500 vertices (> 4,096 bounded limit)
  const binary = Buffer.alloc(84 + triCount * 50);
  binary.writeUInt32LE(triCount, 80);
  for (let i = 0; i < triCount; i++) {
    const off = 84 + i * 50;
    binary.writeFloatLE(0, off + 12); binary.writeFloatLE(0, off + 16); binary.writeFloatLE(0, off + 20);
    binary.writeFloatLE(10, off + 24); binary.writeFloatLE(0, off + 28); binary.writeFloatLE(0, off + 32);
    binary.writeFloatLE(0, off + 36); binary.writeFloatLE(8, off + 40); binary.writeFloatLE(0, off + 44);
  }
  await assert.rejects(readExchangePreview(new File([binary], 'large.stl'), 1), /256 KiB/);
  const prod = await readExchangePreview(new File([binary], 'large.stl'), 2, { budget: 'production' });
  assert.equal(prod.format, 'STL');
  assert.equal(prod.triangles, triCount);
  assert.equal(prod.meshes.budget, 'production');
  assert.deepEqual(prod.extent, [10, 8, 0]);
});

