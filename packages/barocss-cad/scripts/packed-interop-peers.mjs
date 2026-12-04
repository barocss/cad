import assert from 'node:assert/strict';
import { encodeCadPreviewGlb } from '@barocss/cad-interop';
import { parseBaroCadUniformCurveSource } from '@barocss/cad-interop/native-uniform-curve';

assert.match(import.meta.resolve('@barocss/cad'), /\/node_modules\/@barocss\/cad\/dist\/index\.js$/);
assert.match(import.meta.resolve('@barocss/cad-interop'), /\/node_modules\/@barocss\/cad-interop\/dist\/index\.js$/);
const absent = ['@babylonjs/core', 'pixi.js', 'pixi3d'];
for (const peer of absent) {
  assert.throws(() => import.meta.resolve(peer), { code: 'ERR_MODULE_NOT_FOUND' });
}
const packet = {
  version: 0, surfaceId: 'plate', revision: 0, lengthUnit: 'mm', coordinateSystem: 'right-handed-z-up', winding: 'ccw',
  positions: [0, 0, 0, 10, 0, 0, 10, 20, 0, 0, 20, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2, 0, 2, 3], parameters: [0, 0, 1, 0, 1, 1, 0, 1],
  bounds: { min: [0, 0, 0], max: [10, 20, 0] },
};
assert.equal(new DataView(encodeCadPreviewGlb(packet)).getUint32(0, true), 0x46546c67);

const source = '@model packed_peer { version:0; length-unit:mm; @curve #weighted { type:nurbs; degree:2; '
  + 'knots:[2,2,2,6,6,6]; control-points:[[10,3,5],[12,9,5],[17,-2,5]]; weights:[1,0.5,1]; } }';
const options = { sourceVersion: 0, unitsPerMillimeter: 0.125, uniformCurveDisplay: { version: 1, count: 9 } };
const positions = [];
const native = parseBaroCadUniformCurveSource(source, options);
assert.deepEqual(native.domain, [2, 6]);
assert.equal(native.curveId, 'weighted');
for (let sample = 0; sample < 9; sample++) {
  const s = sample / 8, a = (1 - s) ** 2, b = s * (1 - s), c = s ** 2;
  const point = [(10 * a + 12 * b + 17 * c) / (a + b + c), (3 * a + 9 * b - 2 * c) / (a + b + c), 5];
  assert.equal(native.parameters[sample], 2 + 4 * s);
  assert.ok(Math.hypot(...point.map((value, axis) => value - native.pointsMM[sample][axis])) < 1e-12);
  positions.push(...point.map(value => Math.fround(value * options.unitsPerMillimeter)));
}
assert.deepEqual(Array.from(native.positions), positions);
assert.throws(() => parseBaroCadUniformCurveSource(source, { ...options, unitsPerMillimeter: 1e-50 }), { code: 'POSITIONS' });

const renderer = '@barocss/cad-interop/three-uniform-curve';
assert.match(import.meta.resolve(renderer), /\/node_modules\/@barocss\/cad-interop\/dist\/three-uniform-curve\.js$/);
switch (process.argv[2]) {
case 'neutral':
  assert.throws(() => import.meta.resolve('three'), { code: 'ERR_MODULE_NOT_FOUND' });
  await assert.rejects(import(renderer), { code: 'ERR_MODULE_NOT_FOUND', message: /Cannot find package 'three'/ });
  process.stdout.write('Packed neutral renderer-free root: GLB and weighted native curve passed; Three adapter required only its missing peer\n');
  break;
case 'three': {
  const { BufferGeometry, Group, Line, LineBasicMaterial, Scene } = await import('three');
  const { BaroCADUniformCurveLoader } = await import(renderer);
  const scene = new Scene(), unrelated = new Group();
  scene.add(unrelated);
  const loader = new BaroCADUniformCurveLoader(options);
  for (let cycle = 0; cycle < 32; cycle++) {
    const displayed = loader.parse(source);
    const { group, line } = displayed;
    assert.ok(line instanceof Line);
    assert.deepEqual(displayed.parameters, native.parameters);
    assert.deepEqual(line.userData.barocss.nativeParameters, native.parameters);
    assert.deepEqual(Array.from(line.geometry.getAttribute('position').array), positions);
    const replacementGeometry = new BufferGeometry(), replacementMaterial = new LineBasicMaterial();
    let owned = 0, replacement = 0;
    line.geometry.addEventListener('dispose', () => owned++);
    line.material.addEventListener('dispose', () => owned++);
    replacementGeometry.addEventListener('dispose', () => replacement++);
    replacementMaterial.addEventListener('dispose', () => replacement++);
    line.geometry = replacementGeometry;
    line.material = replacementMaterial;
    scene.add(group);
    displayed.dispose();
    displayed.dispose();
    assert.equal(owned, 2);
    assert.equal(replacement, 0);
    assert.deepEqual(scene.children, [unrelated]);
    assert.equal(line.parent, null);
    assert.deepEqual(displayed.pointsMM, native.pointsMM);
    replacementGeometry.dispose();
    replacementMaterial.dispose();
  }
  process.stdout.write('Packed Three consumer: independent curve positions, single Float32 scale and 32 idempotent owned disposals passed\n');
  break;
}
default:
  throw new Error('Choose neutral or three consumer mode');
}
