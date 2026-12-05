import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, placedBase, placedDoc, withNode, type PartInstance } from '@barocss/cad-model/engine/doc';
import { evaluatePlaced, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { placementOf } from '@barocss/cad-model/engine/placement';
import { passesPlacedBore } from '../src/viewport/placedBorePick';

function plate(depth?: number, rotation: PartInstance['rotation'] = [0, 0, 0]): BodyResult {
  const sketch = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 12] });
  const stock = withNode(sketch, { kind: 'extrude', sketch: 0, height: 6 });
  const doc = withNode(stock, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [6, 6], radius: 2, depth });
  const inst: PartInstance = { id: 'placed', name: 'placed', doc, position: [200, 100, 20], rotation };
  const result = evaluatePlaced(placedDoc(inst), placedBase(inst), placementOf(inst), 1);
  assert.ok(result.ok);
  assert.equal(result.bodies.length, 1);
  return result.bodies[0];
}

function topOf(body: BodyResult) {
  const face = body.mesh.faces.find(f => f.exact?.kind === 'plane' && f.exact.n[2] > .99 && f.exact.o[2] === 26);
  assert.ok(face);
  return face.index;
}

test('admitted translated bore rejects false top and wall hits only strictly inside both rims', () => {
  const body = plate(), top = topOf(body);
  const wall = body.mesh.faces.find(f => f.nativeBoreDiameter === 4);
  assert.ok(wall);
  assert.equal(passesPlacedBore(body, top, [207.997, 106, 32], [0, 0, -1]), true);
  assert.equal(passesPlacedBore(body, wall.index, [204.003, 106, 12], [0, 0, 1]), true);
  assert.equal(passesPlacedBore(body, top, [208, 106, 32], [0, 0, -1]), false);
  assert.equal(passesPlacedBore(body, top, [208.01, 106, 32], [0, 0, -1]), false);
  assert.equal(passesPlacedBore(body, top, [207.8, 106, 28], [.05, 0, -1]), false, 'enters upper rim but meets the native wall before the lower rim');
  assert.equal(passesPlacedBore(body, top, [206, 106, 28], [.05, 0, -1]), true, 'oblique ray inside both rims');
});

test('blind bores and incomplete native rim evidence retain the display hit', () => {
  const blind = plate(3);
  assert.equal(passesPlacedBore(blind,topOf(blind),[206,106,32],[0,0,-1]),false);
  const unbound = structuredClone(plate());
  const wall = unbound.mesh.faces.find(f=>f.nativeBoreDiameter===4);
  assert.ok(wall);
  unbound.mesh.edges = unbound.mesh.edges.filter(e=>e.nativeCircle?.centre[2]!==20);
  assert.equal(passesPlacedBore(unbound,wall.index,[206,106,32],[0,0,-1]),false);
});

test('a tilted occurrence proves the void in its original exact frame, leaving its world bounds unchanged', () => {
  const body = plate(undefined, [30, 0, 0]);
  assert.equal(body.boundsBasis, 'display mesh');
  assert.equal(body.nativeBounds, undefined);
  const c = Math.sqrt(3) / 2, s = .5;
  type V = [number, number, number];
  const worldVector = ([x, y, z]: V): V => [x, c*y-s*z, s*y+c*z];
  const worldPoint = (v: V): V => {
    const [x, y, z] = worldVector(v);
    return [x+200, y+100, z+20];
  };
  const top = body.mesh.faces.find(f => f.exact?.kind === 'plane' && Math.abs(f.exact.n[2] - c) < 1e-12);
  const wall = body.mesh.faces.find(f => f.nativeBoreDiameter === 4);
  assert.ok(top && wall);
  const o = worldPoint([7.997,6,12]), down = worldVector([0,0,-1]);
  assert.equal(passesPlacedBore(body, top.index, o, down), true);
  assert.equal(passesPlacedBore(body, wall.index, o, down), true);
  assert.equal(passesPlacedBore(body, top.index, worldPoint([7.7,6,8]), worldVector([.08,0,-1])), false, 'hits the exit wall');
  assert.equal(passesPlacedBore(body, top.index, worldPoint([8.007,6,12]), down), false);
  const frame = body.nativeSourceFrame;
  assert.ok(frame);
  assert.equal(passesPlacedBore({ ...body, nativeSourceFrame: undefined }, top.index, o, down), false);
  assert.equal(passesPlacedBore({ ...body, nativeSourceFrame: { ...frame, m: frame.m.map((v, i) => i < 3 ? -v : v) } }, top.index, o, down), false);
  assert.equal(passesPlacedBore({ ...body, nativeSourceFrame: { ...frame, m: frame.m.map(v => v * 2) } }, top.index, o, down), false);
  assert.equal(passesPlacedBore({ ...body, nativeSourceFrame: { ...frame, t: [201,100,20] } }, top.index, o, down), false);
});
